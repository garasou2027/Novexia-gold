package io.novexia.miner

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

data class StratumJob(
    val jobId: String,
    val prevHashHex: String,
    val coinb1Hex: String,
    val coinb2Hex: String,
    val merkleBranches: List<String>,
    val versionHex: String,
    val nBitsHex: String,
    val nTimeHex: String,
    val cleanJobs: Boolean,
    val difficulty: Double,
)

/**
 * Official Stratum V1 over TLS client exclusively for Public Pool SOLO:
 *   stratum+tls://public-pool.io:4333
 *   Username: <PUBLIC_BTC_ADDRESS>.<WORKER>
 *   Password: x
 *
 * Strictly validates TLS certificates via system CA trust store and never marks
 * a share accepted until the pool explicitly returns {"id":N,"result":true,"error":null}.
 */
class StratumTlsClient(
    private val host: String = "public-pool.io",
    private val port: Int = 4333,
    private val publicBtcAddress: String,
    private val workerName: String,
    private val onJob: (StratumJob) -> Unit,
    private val onShareAck: (accepted: Boolean, reason: String?) -> Unit,
    private val onState: (state: String, detail: String?) -> Unit,
) {
    private val msgId = AtomicInteger(1)
    private val pendingSubmits = ConcurrentHashMap<Int, String>()

    @Volatile private var running = false
    @Volatile private var socket: SSLSocket? = null
    @Volatile private var writer: BufferedWriter? = null
    @Volatile var extranonce1Hex: String = ""
        private set
    @Volatile var extranonce2Size: Int = 4
        private set
    @Volatile var currentDifficulty: Double = 1.0
        private set

    fun startLoop() {
        running = true
        var backoffMs = 2000L
        var failures = 0
        while (running) {
            try {
                onState("CONNECTING_TLS", "$host:$port")
                connectAndRead()
                if (!running) break
                failures += 1
            } catch (err: Exception) {
                if (!running) break
                failures += 1
                onState("CONNECTION_ERROR", err.message ?: "Erreur TLS Stratum")
            } finally {
                closeSocket()
            }
            if (failures >= 5) {
                onState("UNSTABLE_STOP", "Trop de déconnexions consécutives (arrêt sécurité).")
                running = false
                break
            }
            try {
                Thread.sleep(backoffMs)
            } catch (_: InterruptedException) {
                break
            }
            backoffMs = (backoffMs * 2).coerceAtMost(30_000L)
        }
    }

    fun stop() {
        running = false
        closeSocket()
        onState("DISCONNECTED", null)
    }

    private fun connectAndRead() {
        val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
        val ssl = factory.createSocket(host, port) as SSLSocket
        ssl.soTimeout = 60_000
        ssl.startHandshake()
        socket = ssl

        val br = BufferedReader(InputStreamReader(ssl.inputStream, Charsets.UTF_8))
        val bw = BufferedWriter(OutputStreamWriter(ssl.outputStream, Charsets.UTF_8))
        writer = bw

        val subId = msgId.getAndIncrement()
        sendJson(
            JSONObject()
                .put("id", subId)
                .put("method", "mining.subscribe")
                .put("params", JSONArray().put("novexia-android-miner/1.0")),
        )

        var authorized = false
        while (running) {
            val line = br.readLine() ?: break
            val trimmed = line.trim()
            if (trimmed.isEmpty()) continue
            val obj = try {
                JSONObject(trimmed)
            } catch (_: Exception) {
                continue
            }

            if (obj.has("method") && !obj.isNull("method")) {
                handleNotification(obj)
                continue
            }

            val id = obj.optInt("id", -1)
            val err = if (obj.isNull("error")) null else obj.opt("error")?.toString()

            if (id == subId) {
                val result = obj.optJSONArray("result")
                if (err != null || result == null || result.length() < 3) {
                    throw IllegalStateException("Réponse mining.subscribe invalide: $trimmed")
                }
                extranonce1Hex = result.getString(1)
                extranonce2Size = result.getInt(2).coerceIn(4, 16)
                onState("SUBSCRIBED", "extranonce2=$extranonce2Size")

                val authId = msgId.getAndIncrement()
                val username = "$publicBtcAddress.$workerName"
                sendJson(
                    JSONObject()
                        .put("id", authId)
                        .put("method", "mining.authorize")
                        .put("params", JSONArray().put(username).put("x")),
                )
            } else if (pendingSubmits.containsKey(id)) {
                pendingSubmits.remove(id)
                val ok = err == null && obj.optBoolean("result", false)
                onShareAck(ok, err)
            } else if (!authorized && obj.has("result")) {
                authorized = err == null && obj.optBoolean("result", false)
                if (!authorized) {
                    throw IllegalStateException("Autorisation refusée par le pool: ${err ?: "result=false"}")
                }
                onState("STRATUM_AUTHORIZED", "$host:$port (TLSv1.3)")
            }
        }
    }

    private fun handleNotification(obj: JSONObject) {
        val method = obj.optString("method")
        val params = obj.optJSONArray("params") ?: return
        when (method) {
            "mining.set_difficulty" -> {
                val diff = params.optDouble(0, 1.0)
                if (diff.isFinite() && diff > 0.0) {
                    currentDifficulty = diff
                }
            }
            "mining.notify" -> {
                if (params.length() < 9) return
                val branches = mutableListOf<String>()
                val arr = params.optJSONArray(4) ?: JSONArray()
                for (i in 0 until arr.length()) branches.add(arr.getString(i))
                onJob(
                    StratumJob(
                        jobId = params.getString(0),
                        prevHashHex = params.getString(1),
                        coinb1Hex = params.getString(2),
                        coinb2Hex = params.getString(3),
                        merkleBranches = branches,
                        versionHex = params.getString(5),
                        nBitsHex = params.getString(6),
                        nTimeHex = params.getString(7),
                        cleanJobs = params.optBoolean(8, false),
                        difficulty = currentDifficulty,
                    ),
                )
            }
        }
    }

    @Synchronized
    fun submitShare(jobId: String, extranonce2Hex: String, nTimeHex: String, nonceHex: String) {
        val id = msgId.getAndIncrement()
        pendingSubmits[id] = jobId
        val username = "$publicBtcAddress.$workerName"
        sendJson(
            JSONObject()
                .put("id", id)
                .put("method", "mining.submit")
                .put("params", JSONArray().put(username).put(jobId).put(extranonce2Hex).put(nTimeHex).put(nonceHex)),
        )
    }

    @Synchronized
    private fun sendJson(obj: JSONObject) {
        val bw = writer ?: throw IllegalStateException("Socket Stratum fermé")
        bw.write(obj.toString())
        bw.write("\n")
        bw.flush()
    }

    private fun closeSocket() {
        try { socket?.close() } catch (_: Exception) {}
        socket = null
        writer = null
    }

    companion object {
        fun buildHeader80(job: StratumJob, extranonce1Hex: String, extranonce2Hex: String): ByteArray {
            val coinbase = hexToBytes(job.coinb1Hex + extranonce1Hex + extranonce2Hex + job.coinb2Hex)
            var merkleRoot = doubleSha256(coinbase)
            for (branch in job.merkleBranches) {
                merkleRoot = doubleSha256(merkleRoot + hexToBytes(branch))
            }

            val header = ByteArray(80)
            // version (4 bytes LE)
            val version = reverseBytes(hexToBytes(job.versionHex))
            System.arraycopy(version, 0, header, 0, 4)
            // prevhash (8x 4-byte word-swapped for Stratum V1)
            val prev = hexToBytes(job.prevHashHex)
            for (w in 0 until 8) {
                val base = w * 4
                header[4 + base] = prev[base + 3]
                header[4 + base + 1] = prev[base + 2]
                header[4 + base + 2] = prev[base + 1]
                header[4 + base + 3] = prev[base]
            }
            // merkle root (internal byte order)
            System.arraycopy(merkleRoot, 0, header, 36, 32)
            // nTime (4 bytes LE)
            System.arraycopy(reverseBytes(hexToBytes(job.nTimeHex)), 0, header, 68, 4)
            // nBits (4 bytes LE)
            System.arraycopy(reverseBytes(hexToBytes(job.nBitsHex)), 0, header, 72, 4)
            // nonce placeholder (bytes 76..79) set inside C++ engine
            return header
        }

        private fun doubleSha256(input: ByteArray): ByteArray {
            val md = MessageDigest.getInstance("SHA-256")
            return md.digest(md.digest(input))
        }

        private fun reverseBytes(b: ByteArray): ByteArray {
            val out = ByteArray(b.size)
            for (i in b.indices) out[i] = b[b.size - 1 - i]
            return out
        }

        private fun hexToBytes(hex: String): ByteArray {
            require(hex.length % 2 == 0) { "Hex length must be even" }
            val out = ByteArray(hex.length / 2)
            for (i in out.indices) {
                out[i] = hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
            }
            return out
        }
    }
}
