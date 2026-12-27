package io.novexia.miner

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

data class DeviceHealthSnapshot(
    val batteryTempC: Double?,
    val batteryPct: Int?,
    val isCharging: Boolean,
    val thermalStatusCode: Int,
    val thermalStatusLabel: String,
    val shouldStopReason: String?,
)

/**
 * Monitors real Android battery temperature, battery level, and PowerManager thermal state.
 * Never disables or bypasses Android's hardware/OS thermal throttling protections.
 */
class ThermalBatteryGuard(
    private val context: Context,
    private val maxBatteryTempC: Double = 40.0,
    private val minBatteryPct: Int = 25,
    private val onCriticalStop: (String) -> Unit,
) {
    private val batteryTempDeciC = AtomicInteger(Int.MIN_VALUE)
    private val batteryPct = AtomicInteger(-1)
    private val isCharging = AtomicReference(false)
    private val thermalCode = AtomicInteger(0)
    private var registered = false

    private val batteryReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            if (intent == null) return
            val temp = intent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE)
            if (temp != Int.MIN_VALUE) batteryTempDeciC.set(temp)

            val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
            if (level >= 0 && scale > 0) {
                batteryPct.set((level * 100) / scale)
            }

            val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
            val charging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                status == BatteryManager.BATTERY_STATUS_FULL
            isCharging.set(charging)

            val reason = evaluateStopReason()
            if (reason != null) onCriticalStop(reason)
        }
    }

    private val thermalListener = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        PowerManager.OnThermalStatusChangedListener { status ->
            thermalCode.set(status)
            if (status >= PowerManager.THERMAL_STATUS_SEVERE) {
                onCriticalStop("THERMAL_SEVERE: Android a signalé un état thermique sévère ($status).")
            }
        }
    } else null

    fun start() {
        if (registered) return
        val filter = IntentFilter(Intent.ACTION_BATTERY_CHANGED)
        val sticky = context.registerReceiver(batteryReceiver, filter)
        if (sticky != null) batteryReceiver.onReceive(context, sticky)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && thermalListener != null) {
            val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
            thermalCode.set(pm.currentThermalStatus)
            pm.addThermalStatusListener(thermalListener)
        }
        registered = true
    }

    fun stop() {
        if (!registered) return
        try {
            context.unregisterReceiver(batteryReceiver)
        } catch (_: IllegalArgumentException) {
            // Already unregistered
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && thermalListener != null) {
            val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
            pm.removeThermalStatusListener(thermalListener)
        }
        registered = false
    }

    fun snapshot(): DeviceHealthSnapshot {
        val rawTemp = batteryTempDeciC.get()
        val tempC = if (rawTemp != Int.MIN_VALUE) rawTemp / 10.0 else null
        val pct = batteryPct.get().takeIf { it >= 0 }
        val code = thermalCode.get()
        return DeviceHealthSnapshot(
            batteryTempC = tempC,
            batteryPct = pct,
            isCharging = isCharging.get(),
            thermalStatusCode = code,
            thermalStatusLabel = thermalLabel(code),
            shouldStopReason = evaluateStopReason(),
        )
    }

    private fun evaluateStopReason(): String? {
        val rawTemp = batteryTempDeciC.get()
        if (rawTemp != Int.MIN_VALUE && rawTemp / 10.0 >= maxBatteryTempC) {
            return "OVERHEAT_BATTERY: température batterie ${rawTemp / 10.0}°C ≥ seuil ${maxBatteryTempC}°C."
        }
        val pct = batteryPct.get()
        if (pct in 0 until minBatteryPct && !isCharging.get()) {
            return "LOW_BATTERY: batterie ${pct}% < seuil ${minBatteryPct}% (non branché)."
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            thermalCode.get() >= PowerManager.THERMAL_STATUS_SEVERE
        ) {
            return "THERMAL_SEVERE: arrêt imposé par le système Android."
        }
        return null
    }

    private fun thermalLabel(code: Int): String = when (code) {
        0 -> "NONE"
        1 -> "LIGHT"
        2 -> "MODERATE"
        3 -> "SEVERE"
        4 -> "CRITICAL"
        5 -> "EMERGENCY"
        6 -> "SHUTDOWN"
        else -> "UNKNOWN($code)"
    }
}
