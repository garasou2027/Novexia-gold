package io.novexia.miner

import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

data class MinerTelemetryPayload(
    val engineState: String, // "RUNNING" | "PAUSED" | "ENGINE OFFLINE" | "STOPPED_SAFETY"
    val stratumState: String,
    val poolUrl: String,
    val workerName: String,
    val hashrateHps: Double,
    val hashesDone: Long,
    val sharesSubmitted: Long,
    val sharesAccepted: Long,
    val sharesRejected: Long,
    val batteryTempC: Double?,
    val batteryPct: Int?,
    val thermalStatus: String,
    val cpuLoadPct: Double?,
    val threads: Int,
    val dutyCyclePct: Int,
    val sessionSeconds: Long,
    val stopReason: String?,
)

/**
 * Authenticated HTTPS telemetry reporter to NOVEXIA backend.
 * Uses a revocable pairing token ONLY (never private keys, never user passwords).
 */
class NovexiaTelemetryClient(
    private val serverBaseUrl: String,
    private val pairingToken: String,
) {
    fun send(payload: MinerTelemetryPayload): Boolean {
        if (!serverBaseUrl.startsWith("https://")) return false
        val endpoint = "${serverBaseUrl.trimEnd('/')}/api/btc-mining/mobile-miner/telemetry"
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 5000
                readTimeout = 5000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("X-Novexia-Miner-Token", pairingToken)
            }
            val body = JSONObject()
                .put("engineState", payload.engineState)
                .put("stratumState", payload.stratumState)
                .put("poolUrl", payload.poolUrl)
                .put("workerName", payload.workerName)
                .put("hashrateHps", payload.hashrateHps)
                .put("hashesDone", payload.hashesDone)
                .put("sharesSubmitted", payload.sharesSubmitted)
                .put("sharesAccepted", payload.sharesAccepted)
                .put("sharesRejected", payload.sharesRejected)
                .put("batteryTempC", payload.batteryTempC ?: JSONObject.NULL)
                .put("batteryPct", payload.batteryPct ?: JSONObject.NULL)
                .put("thermalStatus", payload.thermalStatus)
                .put("cpuLoadPct", payload.cpuLoadPct ?: JSONObject.NULL)
                .put("threads", payload.threads)
                .put("dutyCyclePct", payload.dutyCyclePct)
                .put("sessionSeconds", payload.sessionSeconds)
                .put("stopReason", payload.stopReason ?: JSONObject.NULL)
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use {
                it.write(body.toString())
            }
            conn.responseCode in 200..299
        } catch (_: Exception) {
            false
        } finally {
            conn?.disconnect()
        }
    }
}
