package io.novexia.miner

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * Explicit, user-initiated experimental SHA-256d foreground mining service.
 *
 * SAFETY DEFAULTS:
 * - 1 CPU thread only
 * - Limited duty cycle (25% active / 75% sleep)
 * - Short max test session (10 minutes)
 * - NO auto-start on boot, NO hidden background operation
 * - Immediate stop on thermal warning, battery limit, unstable pool link, or STOP button
 */
class MiningForegroundService : Service() {
    companion object {
        const val ACTION_START = "io.novexia.miner.ACTION_START"
        const val ACTION_STOP = "io.novexia.miner.ACTION_STOP"
        const val CHANNEL_ID = "novexia_mobile_miner_channel"
        const val NOTIF_ID = 7701

        const val EXTRA_BTC_ADDRESS = "btc_address"
        const val EXTRA_WORKER = "worker"
        const val EXTRA_THREADS = "threads"
        const val EXTRA_DUTY_CYCLE_PCT = "duty_cycle_pct"
        const val EXTRA_MAX_SESSION_SEC = "max_session_sec"
        const val EXTRA_MAX_TEMP_C = "max_temp_c"
        const val EXTRA_MIN_BATTERY_PCT = "min_battery_pct"
        const val EXTRA_SERVER_URL = "server_url"
        const val EXTRA_PAIRING_TOKEN = "pairing_token"
    }

    private val running = AtomicBoolean(false)
    private val totalHashes = AtomicLong(0L)
    private val sharesSubmitted = AtomicLong(0L)
    private val sharesAccepted = AtomicLong(0L)
    private val sharesRejected = AtomicLong(0L)
    private val stratumState = AtomicReference("DISCONNECTED")
    private val stopReason = AtomicReference<String?>(null)
    private val currentJob = AtomicReference<StratumJob?>(null)
    private val workers = mutableListOf<Thread>()

    private var guard: ThermalBatteryGuard? = null
    private var stratum: StratumTlsClient? = null
    private var telemetryThread: Thread? = null
    private var stratumThread: Thread? = null
    private var sessionStartMs = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopMining("USER_STOP: arrêt immédiat demandé par l’utilisateur.")
            return START_NOT_STICKY
        }
        if (intent?.action != ACTION_START) {
            stopSelf()
            return START_NOT_STICKY
        }

        val btcAddress = intent.getStringExtra(EXTRA_BTC_ADDRESS)?.trim().orEmpty()
        if (btcAddress.isEmpty() || !btcAddress.matches(Regex("^(1|3|bc1q|bc1p)[a-zA-Z0-9]{20,90}$"))) {
            stopSelf()
            return START_NOT_STICKY
        }

        val worker = intent.getStringExtra(EXTRA_WORKER)?.trim().takeUnless { it.isNullOrEmpty() } ?: "android01"
        val threads = intent.getIntExtra(EXTRA_THREADS, 1).coerceIn(1, 2)
        val dutyCyclePct = intent.getIntExtra(EXTRA_DUTY_CYCLE_PCT, 25).coerceIn(10, 70)
        val maxSessionSec = intent.getLongExtra(EXTRA_MAX_SESSION_SEC, 600L).coerceIn(30L, 1800L)
        val maxTempC = intent.getDoubleExtra(EXTRA_MAX_TEMP_C, 40.0).coerceIn(34.0, 44.0)
        val minBattPct = intent.getIntExtra(EXTRA_MIN_BATTERY_PCT, 25).coerceIn(15, 80)
        val serverUrl = intent.getStringExtra(EXTRA_SERVER_URL)?.trim().orEmpty()
        val pairingToken = intent.getStringExtra(EXTRA_PAIRING_TOKEN)?.trim().orEmpty()

        startForeground(NOTIF_ID, buildNotification("Initialisation sécurisée…"))
        if (running.getAndSet(true)) return START_NOT_STICKY

        sessionStartMs = System.currentTimeMillis()
        totalHashes.set(0L)
        sharesSubmitted.set(0L)
        sharesAccepted.set(0L)
        sharesRejected.set(0L)
        stopReason.set(null)
        NativeMinerBridge.clearStop()

        guard = ThermalBatteryGuard(
            context = this,
            maxBatteryTempC = maxTempC,
            minBatteryPct = minBattPct,
            onCriticalStop = { reason -> stopMining(reason) },
        ).also { it.start() }

        // Immediate pre-flight check before launching native SHA-256d
        guard?.snapshot()?.shouldStopReason?.let { reason ->
            stopMining(reason)
            return START_NOT_STICKY
        }

        stratum = StratumTlsClient(
            host = "public-pool.io",
            port = 4333,
            publicBtcAddress = btcAddress,
            workerName = worker,
            onJob = { job -> currentJob.set(job) },
            onShareAck = { accepted, _ ->
                if (accepted) sharesAccepted.incrementAndGet() else sharesRejected.incrementAndGet()
            },
            onState = { state, _ ->
                stratumState.set(state)
                if (state == "UNSTABLE_STOP") {
                    stopMining("UNSTABLE_CONNECTION: trop de déconnexions Public Pool TLS.")
                }
            },
        )
        stratumThread = thread(name = "novexia-stratum-tls") { stratum?.startLoop() }

        val activeMs = (dutyCyclePct * 2L).coerceIn(20L, 140L)
        val sleepMs = (200L - activeMs).coerceAtLeast(60L)
        val chunkSize = 8_192

        for (tIdx in 0 until threads) {
            val th = thread(name = "novexia-sha256d-$tIdx") {
                var nonceCursor = tIdx * 0x10000000
                var extraNonce2Counter = tIdx.toLong()
                while (running.get()) {
                    val elapsedSec = (System.currentTimeMillis() - sessionStartMs) / 1000L
                    if (elapsedSec >= maxSessionSec) {
                        stopMining("SESSION_LIMIT: fin de la session de test limitée (${maxSessionSec}s).")
                        break
                    }
                    guard?.snapshot()?.shouldStopReason?.let { reason ->
                        stopMining(reason)
                        return@thread
                    }

                    val job = currentJob.get()
                    val client = stratum
                    if (job != null && client != null && client.extranonce1Hex.isNotEmpty()) {
                        val en2Hex = extraNonce2Counter.toString(16).padStart(client.extranonce2Size * 2, '0')
                        val header80 = StratumTlsClient.buildHeader80(job, client.extranonce1Hex, en2Hex)
                        val res = NativeMinerBridge.mineChunk(header80, nonceCursor, chunkSize, job.difficulty)
                        totalHashes.addAndGet(res[2])
                        nonceCursor += chunkSize
                        if (res[0] == 1L) {
                            val nonceHex = (res[1] and 0xFFFFFFFFL).toString(16).padStart(8, '0')
                            sharesSubmitted.incrementAndGet()
                            try {
                                client.submitShare(job.jobId, en2Hex, job.nTimeHex, nonceHex)
                            } catch (_: Exception) {
                                sharesRejected.incrementAndGet()
                            }
                            extraNonce2Counter += 1L
                        }
                    }

                    try {
                        Thread.sleep(sleepMs)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
            workers.add(th)
        }

        val telemetryClient = if (serverUrl.startsWith("https://") && pairingToken.isNotEmpty()) {
            NovexiaTelemetryClient(serverUrl, pairingToken)
        } else null

        telemetryThread = thread(name = "novexia-telemetry") {
            while (running.get()) {
                val snap = guard?.snapshot()
                val elapsedSec = ((System.currentTimeMillis() - sessionStartMs) / 1000L).coerceAtLeast(1L)
                val hps = totalHashes.get().toDouble() / elapsedSec.toDouble()
                telemetryClient?.send(
                    MinerTelemetryPayload(
                        engineState = "RUNNING",
                        stratumState = stratumState.get(),
                        poolUrl = "stratum+tls://public-pool.io:4333",
                        workerName = worker,
                        hashrateHps = hps,
                        hashesDone = totalHashes.get(),
                        sharesSubmitted = sharesSubmitted.get(),
                        sharesAccepted = sharesAccepted.get(),
                        sharesRejected = sharesRejected.get(),
                        batteryTempC = snap?.batteryTempC,
                        batteryPct = snap?.batteryPct,
                        thermalStatus = snap?.thermalStatusLabel ?: "UNKNOWN",
                        cpuLoadPct = dutyCyclePct.toDouble(),
                        threads = threads,
                        dutyCyclePct = dutyCyclePct,
                        sessionSeconds = elapsedSec,
                        stopReason = null,
                    ),
                )
                try {
                    Thread.sleep(3000L)
                } catch (_: InterruptedException) {
                    break
                }
            }
            // Send final stopped state honestly
            val snap = guard?.snapshot()
            val elapsedSec = ((System.currentTimeMillis() - sessionStartMs) / 1000L).coerceAtLeast(1L)
            telemetryClient?.send(
                MinerTelemetryPayload(
                    engineState = if (stopReason.get()?.startsWith("USER_STOP") == true) "ENGINE OFFLINE" else "STOPPED_SAFETY",
                    stratumState = "DISCONNECTED",
                    poolUrl = "stratum+tls://public-pool.io:4333",
                    workerName = worker,
                    hashrateHps = 0.0,
                    hashesDone = totalHashes.get(),
                    sharesSubmitted = sharesSubmitted.get(),
                    sharesAccepted = sharesAccepted.get(),
                    sharesRejected = sharesRejected.get(),
                    batteryTempC = snap?.batteryTempC,
                    batteryPct = snap?.batteryPct,
                    thermalStatus = snap?.thermalStatusLabel ?: "UNKNOWN",
                    cpuLoadPct = 0.0,
                    threads = threads,
                    dutyCyclePct = 0,
                    sessionSeconds = elapsedSec,
                    stopReason = stopReason.get(),
                ),
            )
        }

        return START_NOT_STICKY
    }

    private fun stopMining(reason: String) {
        if (!running.getAndSet(false)) return
        stopReason.set(reason)
        NativeMinerBridge.requestStop()
        stratum?.stop()
        guard?.stop()
        workers.forEach { it.interrupt() }
        workers.clear()
        stratumThread?.interrupt()
        telemetryThread?.interrupt()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        stopMining(stopReason.get() ?: "SERVICE_DESTROYED")
        super.onDestroy()
    }

    private fun buildNotification(text: String): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "NOVEXIA Mobile Miner", NotificationManager.IMPORTANCE_LOW),
            )
        }
        val stopIntent = Intent(this, MiningForegroundService::class.java).apply { action = ACTION_STOP }
        val stopPending = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("NOVEXIA BTC MOBILE MINER (Expérimental)")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setOngoing(true)
            .addAction(
                Notification.Action.Builder(
                    null,
                    "STOP",
                    stopPending,
                ).build(),
            )
            .build()
    }
}
