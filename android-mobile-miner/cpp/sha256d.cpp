#include "sha256d.h"

#include <cmath>
#include <cstring>

namespace novexia {

namespace {

constexpr uint32_t K[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
};

constexpr uint32_t INIT_H[8] = {
    0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
    0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u,
};

inline uint32_t rotr(uint32_t x, uint32_t n) {
  return (x >> n) | (x << (32u - n));
}

inline uint32_t load_be32(const uint8_t* p) {
  return (static_cast<uint32_t>(p[0]) << 24) |
         (static_cast<uint32_t>(p[1]) << 16) |
         (static_cast<uint32_t>(p[2]) << 8) |
         static_cast<uint32_t>(p[3]);
}

inline void store_be32(uint8_t* p, uint32_t v) {
  p[0] = static_cast<uint8_t>((v >> 24) & 0xffu);
  p[1] = static_cast<uint8_t>((v >> 16) & 0xffu);
  p[2] = static_cast<uint8_t>((v >> 8) & 0xffu);
  p[3] = static_cast<uint8_t>(v & 0xffu);
}

inline void sha256_compress(uint32_t state[8], const uint8_t block[64]) {
  uint32_t w[64];
  for (int i = 0; i < 16; ++i) {
    w[i] = load_be32(block + i * 4);
  }
  for (int i = 16; i < 64; ++i) {
    const uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
    const uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }

  uint32_t a = state[0];
  uint32_t b = state[1];
  uint32_t c = state[2];
  uint32_t d = state[3];
  uint32_t e = state[4];
  uint32_t f = state[5];
  uint32_t g = state[6];
  uint32_t h = state[7];

  for (int i = 0; i < 64; ++i) {
    const uint32_t S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const uint32_t ch = (e & f) ^ ((~e) & g);
    const uint32_t temp1 = h + S1 + ch + K[i] + w[i];
    const uint32_t S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    const uint32_t temp2 = S0 + maj;

    h = g;
    g = f;
    f = e;
    e = d + temp1;
    d = c;
    c = b;
    b = a;
    a = temp1 + temp2;
  }

  state[0] += a;
  state[1] += b;
  state[2] += c;
  state[3] += d;
  state[4] += e;
  state[5] += f;
  state[6] += g;
  state[7] += h;
}

inline int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

}  // namespace

void sha256(const uint8_t* data, size_t len, uint8_t out[32]) {
  uint32_t state[8];
  std::memcpy(state, INIT_H, sizeof(state));

  size_t offset = 0;
  while (len - offset >= 64) {
    sha256_compress(state, data + offset);
    offset += 64;
  }

  uint8_t tail[128];
  std::memset(tail, 0, sizeof(tail));
  const size_t rem = len - offset;
  if (rem > 0) {
    std::memcpy(tail, data + offset, rem);
  }
  tail[rem] = 0x80u;

  const size_t total_len = (rem < 56) ? 64 : 128;
  const uint64_t bit_len = static_cast<uint64_t>(len) * 8u;
  for (int i = 0; i < 8; ++i) {
    tail[total_len - 1 - i] = static_cast<uint8_t>((bit_len >> (i * 8)) & 0xffu);
  }

  sha256_compress(state, tail);
  if (total_len == 128) {
    sha256_compress(state, tail + 64);
  }

  for (int i = 0; i < 8; ++i) {
    store_be32(out + i * 4, state[i]);
  }
}

void sha256d(const uint8_t* data, size_t len, uint8_t out[32]) {
  uint8_t first[32];
  sha256(data, len, first);
  sha256(first, 32, out);
}

void sha256d_header80(const uint8_t header[80], uint8_t out[32]) {
  // Optimized midstate reuse for the first 64 bytes of the 80-byte block header
  uint32_t midstate[8];
  std::memcpy(midstate, INIT_H, sizeof(midstate));
  sha256_compress(midstate, header);

  uint8_t tail1[64];
  std::memset(tail1, 0, sizeof(tail1));
  std::memcpy(tail1, header + 64, 16);
  tail1[16] = 0x80u;
  // 80 bytes * 8 = 640 bits = 0x0280
  tail1[62] = 0x02u;
  tail1[63] = 0x80u;
  sha256_compress(midstate, tail1);

  uint8_t pass2[64];
  std::memset(pass2, 0, sizeof(pass2));
  for (int i = 0; i < 8; ++i) {
    store_be32(pass2 + i * 4, midstate[i]);
  }
  pass2[32] = 0x80u;
  // 32 bytes * 8 = 256 bits = 0x0100
  pass2[62] = 0x01u;
  pass2[63] = 0x00u;

  uint32_t final_state[8];
  std::memcpy(final_state, INIT_H, sizeof(final_state));
  sha256_compress(final_state, pass2);

  for (int i = 0; i < 8; ++i) {
    store_be32(out + i * 4, final_state[i]);
  }
}

std::string bytes_to_hex(const uint8_t* data, size_t len) {
  static constexpr char HEX[] = "0123456789abcdef";
  std::string out;
  out.resize(len * 2);
  for (size_t i = 0; i < len; ++i) {
    out[i * 2] = HEX[(data[i] >> 4) & 0x0fu];
    out[i * 2 + 1] = HEX[data[i] & 0x0fu];
  }
  return out;
}

std::string bytes_to_hex_reversed(const uint8_t* data, size_t len) {
  static constexpr char HEX[] = "0123456789abcdef";
  std::string out;
  out.resize(len * 2);
  for (size_t i = 0; i < len; ++i) {
    const uint8_t b = data[len - 1 - i];
    out[i * 2] = HEX[(b >> 4) & 0x0fu];
    out[i * 2 + 1] = HEX[b & 0x0fu];
  }
  return out;
}

bool hex_to_bytes(const std::string& hex, uint8_t* out, size_t expected_len) {
  if (hex.size() != expected_len * 2) return false;
  for (size_t i = 0; i < expected_len; ++i) {
    const int hi = hex_val(hex[i * 2]);
    const int lo = hex_val(hex[i * 2 + 1]);
    if (hi < 0 || lo < 0) return false;
    out[i] = static_cast<uint8_t>((hi << 4) | lo);
  }
  return true;
}

bool difficulty_to_target(double difficulty, uint8_t target_be[32]) {
  if (!std::isfinite(difficulty) || difficulty <= 0.0) return false;
  // Bitcoin pool diff1 = 0x00000000FFFF0000... (2^224 * 65535)
  const double max_target = 65535.0 * std::ldexp(1.0, 208);
  double t = max_target / difficulty;
  // Clamp to max 256-bit value if difficulty < 1
  const double max_256 = std::ldexp(1.0, 256) - 1.0;
  if (t > max_256) t = max_256;

  std::memset(target_be, 0, 32);
  // Extract 32 big-endian bytes via repeated division by 256 using frexp/ldexp
  for (int i = 0; i < 32; ++i) {
    const int shift = (31 - i) * 8;
    const double byte_val = std::floor(std::ldexp(t, -shift));
    if (byte_val > 0.0) {
      const double clamped = byte_val > 255.0 ? 255.0 : byte_val;
      target_be[i] = static_cast<uint8_t>(clamped);
      t -= std::ldexp(clamped, shift);
      if (t < 0.0) t = 0.0;
    }
  }
  return true;
}

bool hash_meets_target(const uint8_t hash_le[32], const uint8_t target_be[32]) {
  // Compare from most significant byte (hash_le[31] vs target_be[0])
  for (int i = 0; i < 32; ++i) {
    const uint8_t h = hash_le[31 - i];
    const uint8_t t = target_be[i];
    if (h < t) return true;
    if (h > t) return false;
  }
  return true;
}

ChunkMineResult mine_header_chunk(
    const uint8_t header80_template[80],
    uint32_t start_nonce,
    uint32_t max_count,
    const uint8_t target_be[32],
    volatile bool* stop_flag) {
  ChunkMineResult res{};
  res.found = false;
  res.winning_nonce = 0;
  res.hashes_done = 0;

  // Precompute midstate ONCE for the entire chunk (bytes 0..63 are constant)
  uint32_t midstate[8];
  std::memcpy(midstate, INIT_H, sizeof(midstate));
  sha256_compress(midstate, header80_template);

  uint8_t tail1[64];
  std::memset(tail1, 0, sizeof(tail1));
  std::memcpy(tail1, header80_template + 64, 16);
  tail1[16] = 0x80u;
  tail1[62] = 0x02u;
  tail1[63] = 0x80u;

  uint8_t pass2[64];
  std::memset(pass2, 0, sizeof(pass2));
  pass2[32] = 0x80u;
  pass2[62] = 0x01u;
  pass2[63] = 0x00u;

  uint8_t hash[32];

  for (uint32_t i = 0; i < max_count; ++i) {
    if ((i & 0x3FFu) == 0 && stop_flag != nullptr && *stop_flag) {
      break;
    }
    const uint32_t nonce = start_nonce + i;
    // Little-endian nonce at offset 76..79 (tail1[12..15])
    tail1[12] = static_cast<uint8_t>(nonce & 0xffu);
    tail1[13] = static_cast<uint8_t>((nonce >> 8) & 0xffu);
    tail1[14] = static_cast<uint8_t>((nonce >> 16) & 0xffu);
    tail1[15] = static_cast<uint8_t>((nonce >> 24) & 0xffu);

    uint32_t s1[8];
    std::memcpy(s1, midstate, sizeof(s1));
    sha256_compress(s1, tail1);

    for (int j = 0; j < 8; ++j) {
      store_be32(pass2 + j * 4, s1[j]);
    }

    uint32_t s2[8];
    std::memcpy(s2, INIT_H, sizeof(s2));
    sha256_compress(s2, pass2);

    for (int j = 0; j < 8; ++j) {
      store_be32(hash + j * 4, s2[j]);
    }

    res.hashes_done += 1;
    if (hash_meets_target(hash, target_be)) {
      res.found = true;
      res.winning_nonce = nonce;
      std::memcpy(res.hash_le, hash, 32);
      break;
    }
  }

  return res;
}

}  // namespace novexia
