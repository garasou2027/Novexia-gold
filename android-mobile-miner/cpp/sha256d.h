#ifndef NOVEXIA_SHA256D_H
#define NOVEXIA_SHA256D_H

#include <cstddef>
#include <cstdint>
#include <string>

namespace novexia {

struct Sha256Digest {
  uint8_t bytes[32];
};

// Standard FIPS 180-4 SHA-256
void sha256(const uint8_t* data, size_t len, uint8_t out[32]);

// Bitcoin Double SHA-256 (SHA-256(SHA-256(data)))
void sha256d(const uint8_t* data, size_t len, uint8_t out[32]);

// Bitcoin 80-byte block header double SHA-256
void sha256d_header80(const uint8_t header[80], uint8_t out[32]);

// Convert bytes to lowercase hex string
std::string bytes_to_hex(const uint8_t* data, size_t len);

// Convert bytes in reversed order (Bitcoin display hash order) to lowercase hex
std::string bytes_to_hex_reversed(const uint8_t* data, size_t len);

// Parse hex string into byte vector; returns false on invalid length/chars
bool hex_to_bytes(const std::string& hex, uint8_t* out, size_t expected_len);

// Compute 256-bit share target (big-endian bytes[32]) from Stratum difficulty (> 0)
// diff1 = 0x00000000FFFF0000000000000000000000000000000000000000000000000000
bool difficulty_to_target(double difficulty, uint8_t target_be[32]);

// Compare internal little-endian SHA-256d hash against big-endian target
// Returns true iff hash <= target (strict Bitcoin consensus ordering)
bool hash_meets_target(const uint8_t hash_le[32], const uint8_t target_be[32]);

struct ChunkMineResult {
  bool found;
  uint32_t winning_nonce;
  uint64_t hashes_done;
  uint8_t hash_le[32];
};

// Mine a bounded nonce range [start_nonce, start_nonce + max_count) on an 80-byte header.
// Copies header locally, sets bytes 76..79 (little-endian nonce), checks stop_flag periodically.
ChunkMineResult mine_header_chunk(
    const uint8_t header80_template[80],
    uint32_t start_nonce,
    uint32_t max_count,
    const uint8_t target_be[32],
    volatile bool* stop_flag);

}  // namespace novexia

#endif  // NOVEXIA_SHA256D_H
