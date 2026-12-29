// SPDX-License-Identifier: AGPL-3.0-only
#include "packet.h"

#include <ChaChaPoly.h>
#include <string.h>

namespace peoples {

static const char ALPHABET[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static int sextet(char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

static void to_carrier(const uint8_t* packet, size_t length, char* out) {
  uint32_t bits = 0;
  int held = 0;
  for (size_t i = 0; i < length; i++) {
    bits = (bits << 8) | packet[i];
    held += 8;
    while (held >= 6) {
      held -= 6;
      *out++ = ALPHABET[(bits >> held) & 63];
    }
  }
  if (held > 0) *out++ = ALPHABET[(bits << (6 - held)) & 63];
  *out = 0;
}

size_t from_carrier(const char* carrier, uint8_t* packet) {
  size_t chars = strlen(carrier);
  if (chars > MAX_CARRIER_CHARS || chars % 4 == 1) return 0;
  uint32_t bits = 0;
  int held = 0;
  size_t length = 0;
  for (size_t i = 0; i < chars; i++) {
    int value = sextet(carrier[i]);
    if (value < 0) return 0;
    bits = (bits << 6) | (uint32_t)value;
    held += 6;
    if (held >= 8) {
      held -= 8;
      packet[length++] = (uint8_t)(bits >> held);
    }
  }
  // Leftover bits must be zero, as the app's decoder asks, so that a packet has one spelling.
  if (bits & ((1u << held) - 1)) return 0;
  return length;
}

static void start(ChaChaPoly& cipher, const uint8_t* key, uint64_t counter, const uint8_t* header) {
  uint8_t nonce[12] = {0};
  for (int i = 0; i < 8; i++) nonce[4 + i] = (uint8_t)(counter >> (56 - 8 * i));
  cipher.setKey(key, KEY_BYTES);
  cipher.setIV(nonce, sizeof(nonce));
  cipher.addAuthData(header, HEADER_BYTES);
}

bool seal_text(const uint8_t key[KEY_BYTES], uint64_t key_number, uint64_t counter, uint32_t sent_at, const char* text,
               char* carrier) {
  size_t length = strlen(text);
  if (length == 0 || length > MAX_TEXT_BYTES) return false;
  uint8_t packet[MAX_PACKET_BYTES];
  packet[0] = KIND_TEXT;  // version 0 in the high bits
  packet[1] = (uint8_t)key_number;
  packet[2] = (uint8_t)(counter >> 8);
  packet[3] = (uint8_t)counter;
  for (int i = 0; i < 4; i++) packet[4 + i] = (uint8_t)(sent_at >> (24 - 8 * i));
  ChaChaPoly cipher;
  start(cipher, key, counter, packet);
  cipher.encrypt(packet + HEADER_BYTES, (const uint8_t*)text, length);
  cipher.computeTag(packet + HEADER_BYTES + length, TAG_BYTES);
  to_carrier(packet, OVERHEAD_BYTES + length, carrier);
  return true;
}

bool parse_header(const uint8_t* packet, size_t length, Header& header) {
  if (length < OVERHEAD_BYTES || packet[0] >> 4 != 0) return false;
  header.kind = packet[0] & 0x0F;
  header.key_hint = packet[1];
  header.counter_low = (uint16_t)(packet[2] << 8 | packet[3]);
  header.sent_at = (uint32_t)packet[4] << 24 | (uint32_t)packet[5] << 16 | (uint32_t)packet[6] << 8 | packet[7];
  return true;
}

bool open_text(const uint8_t key[KEY_BYTES], uint64_t counter, const uint8_t* packet, size_t length, char* text) {
  Header header;
  if (!parse_header(packet, length, header) || header.kind != KIND_TEXT || length > MAX_PACKET_BYTES) return false;
  if (header.counter_low != (uint16_t)counter) return false;
  size_t text_length = length - OVERHEAD_BYTES;
  ChaChaPoly cipher;
  start(cipher, key, counter, packet);
  cipher.decrypt((uint8_t*)text, packet + HEADER_BYTES, text_length);
  if (!cipher.checkTag(packet + HEADER_BYTES + text_length, TAG_BYTES)) {
    memset(text, 0, text_length);
    return false;
  }
  text[text_length] = 0;
  return true;
}

uint64_t full_counter(uint64_t expected, uint16_t low) {
  const uint64_t span = 1 << 16;
  uint64_t candidate = (expected & ~(span - 1)) | low;
  if (candidate > expected && candidate - expected > span / 2) return candidate >= span ? candidate - span : candidate;
  if (expected > candidate && expected - candidate > span / 2) return candidate + span;
  return candidate;
}

void spell_for_display(const char* text, char* out, size_t size) {
  static const struct {
    uint8_t second;  // after 0xC3
    char spelled[3];
  } LETTERS[] = {{0x86, "AE"}, {0x98, "OE"}, {0x85, "AA"}, {0xA6, "ae"}, {0xB8, "oe"}, {0xA5, "aa"}, {0x84, "A"},
                 {0x96, "O"},  {0x9C, "U"},  {0xA4, "a"},  {0xB6, "o"},  {0xBC, "u"},  {0xA9, "e"},  {0xA8, "e"},
                 {0x89, "E"}};
  size_t used = 0;
  while (*text && used + 1 < size) {
    const char* spelled = nullptr;
    if ((uint8_t)text[0] == 0xC3) {
      for (const auto& letter : LETTERS) {
        if (letter.second == (uint8_t)text[1]) spelled = letter.spelled;
      }
    }
    if (!spelled) {
      out[used++] = *text++;
      continue;
    }
    while (*spelled && used + 1 < size) out[used++] = *spelled++;
    text += 2;
  }
  out[used] = 0;
}

}  // namespace peoples
