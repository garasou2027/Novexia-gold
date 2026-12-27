#include <cassert>
#include <chrono>
#include <cstdint>
#include <iostream>
#include <string>

#include "sha256d.h"

int main() {
  // 1. FIPS 180-4 SHA-256 test vector: "abc"
  const uint8_t abc[] = {'a', 'b', 'c'};
  uint8_t out[32];
  novexia::sha256(abc, 3, out);
  const std::string abc_hex = novexia::bytes_to_hex(out, 32);
  const std::string expected_abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  if (abc_hex != expected_abc) {
    std::cerr << "FAIL FIPS SHA-256(abc): got " << abc_hex << "\n";
    return 1;
  }
  std::cout << "PASS FIPS SHA-256(\"abc\") = " << abc_hex << "\n";

  // 2. Bitcoin Mainnet Genesis Block #0 exact 80-byte header verification
  // Version=1, PrevHash=0, MerkleRoot=4a5e1e..., Time=1231006505, Bits=0x1d00ffff, Nonce=2083236893
  const std::string genesis_hex =
      "01000000"
      "0000000000000000000000000000000000000000000000000000000000000000"
      "3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a"
      "29ab5f49"
      "ffff001d"
      "1dac2b7c";
  uint8_t genesis_header[80];
  assert(novexia::hex_to_bytes(genesis_hex, genesis_header, 80));

  uint8_t genesis_hash[32];
  novexia::sha256d_header80(genesis_header, genesis_hash);
  const std::string display_hash = novexia::bytes_to_hex_reversed(genesis_hash, 32);
  const std::string expected_genesis = "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f";
  if (display_hash != expected_genesis) {
    std::cerr << "FAIL Genesis Block hash: got " << display_hash << "\n";
    return 1;
  }
  std::cout << "PASS Bitcoin Genesis Block #0 = " << display_hash << "\n";

  // 3. Verify mine_header_chunk finds exact Genesis nonce 2083236893 (0x7c2bac1d) at diff 1.0
  uint8_t target_diff1[32];
  assert(novexia::difficulty_to_target(1.0, target_diff1));
  assert(novexia::hash_meets_target(genesis_hash, target_diff1));

  volatile bool stop_flag = false;
  const auto chunk = novexia::mine_header_chunk(
      genesis_header,
      2083236890u,
      10u,
      target_diff1,
      &stop_flag);
  if (!chunk.found || chunk.winning_nonce != 2083236893u) {
    std::cerr << "FAIL mine_header_chunk: found=" << chunk.found << " nonce=" << chunk.winning_nonce << "\n";
    return 1;
  }
  std::cout << "PASS mine_header_chunk found Genesis nonce = " << chunk.winning_nonce
            << " in " << chunk.hashes_done << " hashes\n";

  // 4. Verify immediate stop flag halts mining safely
  stop_flag = true;
  const auto stopped = novexia::mine_header_chunk(genesis_header, 0u, 100000u, target_diff1, &stop_flag);
  if (stopped.hashes_done != 0) {
    std::cerr << "FAIL stop flag did not halt immediately\n";
    return 1;
  }
  std::cout << "PASS stop_flag halted immediately (0 hashes)\n";

  // 5. Real offline SHA-256d single-thread benchmark (2 seconds, x86_64 host CPU reference)
  stop_flag = false;
  uint64_t total_hashes = 0;
  uint8_t bench_header[80];
  std::copy(genesis_header, genesis_header + 80, bench_header);
  const auto t0 = std::chrono::steady_clock::now();
  while (true) {
    bench_header[76] = static_cast<uint8_t>(total_hashes & 0xffu);
    bench_header[77] = static_cast<uint8_t>((total_hashes >> 8) & 0xffu);
    bench_header[78] = static_cast<uint8_t>((total_hashes >> 16) & 0xffu);
    bench_header[79] = static_cast<uint8_t>((total_hashes >> 24) & 0xffu);
    novexia::sha256d_header80(bench_header, genesis_hash);
    total_hashes += 1;
    if ((total_hashes & 0x3FFFu) == 0) {
      const auto ms =
          std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
      if (ms >= 2000) break;
    }
  }
  const double elapsed_s =
      std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
  const double hps = static_cast<double>(total_hashes) / elapsed_s;
  std::cout << "BENCHMARK_RESULT hashes=" << total_hashes
            << " elapsed_s=" << elapsed_s
            << " hashrate_hps=" << static_cast<uint64_t>(hps) << "\n";
  return 0;
}
