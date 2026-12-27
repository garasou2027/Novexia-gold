package io.novexia.miner

object NativeMinerBridge {
    init {
        System.loadLibrary("novexia_miner")
    }

    external fun requestStop()
    external fun clearStop()
    external fun runOfflineBenchmark(durationMs: Int): Double

    /**
     * Mines a bounded nonce range on an 80-byte Bitcoin header template.
     * Returns LongArray(3): [found (0 or 1), winningNonce, hashesDone].
     */
    external fun mineChunk(
        header80: ByteArray,
        startNonce: Int,
        maxCount: Int,
        difficulty: Double,
    ): LongArray

    external fun hashHeaderHex(header80: ByteArray): String
}
