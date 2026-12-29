// SPDX-License-Identifier: AGPL-3.0-only
// What the add-on knows: a few direct chats the phone lent it, what it sent, and the phone's commands. No account key and
// no MLS state ever gets here, so a lost radio exposes these chats' radio messages and not the account.
#pragma once

#include "packet.h"

namespace peoples {

constexpr int MAX_CHATS = 8;
constexpr int MAX_SENT = 16;
constexpr int MAX_PRESETS = 4;
constexpr size_t NAME_BYTES = 32;    // with the NUL
constexpr size_t PRESET_BYTES = 33;  // with the NUL

/// The first byte of the add-on's frames, both ways. MeshCore assigns none to add-ons yet: this is ours for testing. Stock
/// firmware answers it with an error, which is how the app tells that a radio has no add-on.
constexpr uint8_t FRAME_CODE = 0xF5;
constexpr uint8_t PROTOCOL_VERSION = 1;

enum Op : uint8_t {
  OP_HELLO = 1,        // -> protocol, MAX_CHATS, chats in use, sent messages waiting, sent messages lost (2)
  OP_SET_CHAT = 2,     // slot, radio's public key (32), name
  OP_LEND_KEY = 3,     // slot, key number (8), first counter (8), end counter (8), key (32)
  OP_CONTACT_KEY = 4,  // slot, key number (8), next counter expected (8), key (32)
  OP_FORGET = 5,       // slot, or 0xFF for everything
  OP_CHAT_STATE = 6,   // slot -> next counter to send (8), next counter expected (8)
  OP_OLDEST_SENT = 7,  // -> slot, key number (8), counter (8), sent at (4), confirmed, text
  OP_DROP_SENT = 8,    // slot, key number (8), counter (8)
  OP_SET_PRESET = 9,   // index, text
};

enum Status : uint8_t { OK = 0, MALFORMED = 1, REFUSED = 2, NOT_FOUND = 3, NOT_STORED = 4 };

struct Chat {
  uint8_t used;
  char name[NAME_BYTES];
  uint8_t radio[32];  // the contact's MeshCore public key

  // Lent by the phone: this radio may seal with the counters from `next` up to, not including, `end`.
  uint8_t own_key[KEY_BYTES];
  uint64_t own_number;
  uint64_t next;
  uint64_t end;  // 0: no key

  uint8_t contact_key[KEY_BYTES];
  uint64_t contact_number;
  uint64_t expected;  // the counter after the highest seen
  uint64_t seen;      // bit n: counter `expected - 1 - n` was seen
  uint8_t has_contact_key;
};

struct Sent {
  uint8_t used;
  uint8_t slot;
  uint8_t confirmed;
  uint32_t sent_at;
  uint64_t number;
  uint64_t counter;
  uint32_t order;
  char text[MAX_TEXT_BYTES + 1];
};

/// Keeps the state across restarts. `save` returns only once it is stored.
class Storage {
public:
  virtual bool load(void* data, size_t size) = 0;
  virtual bool save(const void* data, size_t size) = 0;
};

enum class Received {
  NOT_OURS,  // an ordinary MeshCore message: show it as the firmware does
  DROPPED,   // a packet of the app's that must not be shown: a replay, another kind, or one no key opens
  TEXT,
};

class Chats {
public:
  explicit Chats(Storage& storage) : _storage(storage) { reset(); }
  void begin();

  const Chat* chat(int slot) const;
  const char* preset(int index) const { return _state.presets[index]; }
  /// The next slot in use after `slot`, going round; -1 when there is none.
  int next_chat(int slot, int step) const;
  bool can_send(int slot) const;

  /// Opens what the radio with this key sent. `text` holds MAX_TEXT_BYTES + 1.
  Received receive(const uint8_t radio[32], const char* carrier, char* text);

  /// Seals `text` for the chat and keeps it for the phone to collect. The used counter is stored first; when that fails,
  /// nothing is sealed. Returns the index for `confirm`, or -1.
  int seal(int slot, uint32_t sent_at, const char* text, char* carrier);
  void confirm(int sent);
  /// Undoes `seal` for a packet the radio didn't take. Its counter stays used.
  void unsend(int sent);

  /// Answers one of the phone's frames into `reply` and returns the length. Never puts a key in a reply.
  size_t command(const uint8_t* frame, size_t length, uint8_t* reply, size_t size);

private:
  struct State {
    uint32_t magic;
    uint32_t next_order;
    uint16_t lost;
    Chat chats[MAX_CHATS];
    Sent sent[MAX_SENT];
    char presets[MAX_PRESETS][PRESET_BYTES];
  } _state;
  Storage& _storage;

  void reset();
  bool save() { return _storage.save(&_state, sizeof(_state)); }
  int oldest_sent() const;
  Status change(uint8_t op, const uint8_t* body, size_t length);
};

}  // namespace peoples
