#include <jni.h>

#include <atomic>
#include <chrono>
#include <cstdint>
#include <string>

#include "sha256d.h"

static volatile bool g_stop_requested = false;

extern "C" {

JNIEXPORT void JNICALL
Java_io_novexia_miner_NativeMinerBridge_requestStop(JNIEnv*, jclass) {
  g_stop_requested = true;
}

JNIEXPORT void JNICALL
Java_io_novexia_miner_NativeMinerBridge_clearStop(JNIEnv*, jclass) {
  g_stop_requested = false;
}

JNIEXPORT jdouble JNICALL
Java_io_novexia_miner_NativeMinerBridge_runOfflineBenchmark(JNIEnv*, jclass, jint durationMs) {
  const int safe_ms = durationMs < 200 ? 200 : (durationMs > 5000 ? 5000 : durationMs);
  uint8_t header[80] = {0};
  uint8_t out[32];
  uint64_t hashes = 0;
  g_stop_requested = false;
  const auto start = std::chrono::steady_clock::now();
  while (!g_stop_requested) {
    header[76] = static_cast<uint8_t>(hashes & 0xffu);
    header[77] = static_cast<uint8_t>((hashes >> 8) & 0xffu);
    header[78] = static_cast<uint8_t>((hashes >> 16) & 0xffu);
    header[79] = static_cast<uint8_t>((hashes >> 24) & 0xffu);
    novexia::sha256d_header80(header, out);
    hashes += 1;
    if ((hashes & 0x3FFu) == 0) {
      const auto elapsed =
          std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count();
      if (elapsed >= safe_ms) break;
    }
  }
  const double sec =
      std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
  return sec > 0.0 ? static_cast<double>(hashes) / sec : 0.0;
}

JNIEXPORT jlongArray JNICALL
Java_io_novexia_miner_NativeMinerBridge_mineChunk(
    JNIEnv* env,
    jclass,
    jbyteArray header80,
    jint startNonce,
    jint maxCount,
    jdouble difficulty) {
  jlong result[3] = {0, 0, 0};  // [found(0/1), winningNonce, hashesDone]
  if (header80 == nullptr || env->GetArrayLength(header80) != 80 || maxCount <= 0) {
    jlongArray arr = env->NewLongArray(3);
    env->SetLongArrayRegion(arr, 0, 3, result);
    return arr;
  }

  uint8_t buf[80];
  env->GetByteArrayRegion(header80, 0, 80, reinterpret_cast<jbyte*>(buf));

  uint8_t target_be[32];
  if (!novexia::difficulty_to_target(difficulty, target_be)) {
    jlongArray arr = env->NewLongArray(3);
    env->SetLongArrayRegion(arr, 0, 3, result);
    return arr;
  }

  const auto mined = novexia::mine_header_chunk(
      buf,
      static_cast<uint32_t>(startNonce),
      static_cast<uint32_t>(maxCount),
      target_be,
      &g_stop_requested);

  result[0] = mined.found ? 1L : 0L;
  result[1] = static_cast<jlong>(mined.winning_nonce);
  result[2] = static_cast<jlong>(mined.hashes_done);

  jlongArray arr = env->NewLongArray(3);
  env->SetLongArrayRegion(arr, 0, 3, result);
  return arr;
}

JNIEXPORT jstring JNICALL
Java_io_novexia_miner_NativeMinerBridge_hashHeaderHex(JNIEnv* env, jclass, jbyteArray header80) {
  if (header80 == nullptr || env->GetArrayLength(header80) != 80) {
    return env->NewStringUTF("");
  }
  uint8_t buf[80];
  uint8_t out[32];
  env->GetByteArrayRegion(header80, 0, 80, reinterpret_cast<jbyte*>(buf));
  novexia::sha256d_header80(buf, out);
  const std::string hex = novexia::bytes_to_hex_reversed(out, 32);
  return env->NewStringUTF(hex.c_str());
}

}  // extern "C"
