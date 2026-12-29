// SPDX-License-Identifier: AGPL-3.0-only
// The radio message format v0 (docs/radio-format-v0.md) for a radio's firmware: the counterpart of
// src-tauri/src/radio/format.rs. Plain C++ with no Arduino or MeshCore in it, so it runs in tests on a computer.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace peoples {

constexpr size_t KEY_BYTES = 32;
constexpr size_t HEADER_BYTES = 8;
constexpr size_t TAG_BYTES = 16;
constexpr size_t OVERHEAD_BYTES = HEADER_BYTES + TAG_BYTES;
constexpr size_t MAX_TEXT_BYTES = 96;
constexpr size_t MAX_PACKET_BYTES = OVERHEAD_BYTES + MAX_TEXT_BYTES;
/// A packet as unpadded base64 in a MeshCore text message.
constexpr size_t MAX_CARRIER_CHARS = MAX_PACKET_BYTES * 4 / 3;

constexpr uint8_t KIND_TEXT = 0;

struct Header {
  uint8_t kind;
  uint8_t key_hint;
  uint16_t counter_low;
  uint32_t sent_at;
};

/// Seals `text` (1 to MAX_TEXT_BYTES) into `carrier` (MAX_CARRIER_CHARS + 1), NUL-terminated. The caller has stored
/// `counter` as used before it calls this.
bool seal_text(const uint8_t key[KEY_BYTES], uint64_t key_number, uint64_t counter, uint32_t sent_at, const char* text,
               char* carrier);

/// The packet in a MeshCore text message, or 0 for anything else. `packet` holds MAX_PACKET_BYTES.
size_t from_carrier(const char* carrier, uint8_t* packet);

/// Any kind of a version 0 packet, also one this firmware can't show.
bool parse_header(const uint8_t* packet, size_t length, Header& header);

/// Opens a text packet into `text` (MAX_TEXT_BYTES + 1), NUL-terminated.
bool open_text(const uint8_t key[KEY_BYTES], uint64_t counter, const uint8_t* packet, size_t length, char* text);

/// The full counter whose low 16 bits are `low`: the one closest to `expected`, the counter after the highest seen.
uint64_t full_counter(uint64_t expected, uint16_t low);

/// Spells Latin letters that the firmware's ASCII fonts lack: "Vi ses på øen" becomes "Vi ses paa oeen". Other
/// characters stay for the display to replace. `out` never needs more room than `text`.
void spell_for_display(const char* text, char* out, size_t size);

}  // namespace peoples
