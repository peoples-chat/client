// SPDX-License-Identifier: AGPL-3.0-only
#include "chats.h"

#include <string.h>

namespace peoples {

// Change it with the layout of State: a state of another layout is dropped, and the phone lends the chats again.
static const uint32_t MAGIC = 0x50434801;
static const uint64_t REPLAY_WINDOW = 64;

static uint64_t read64(const uint8_t* from) {
  uint64_t value = 0;
  for (int i = 0; i < 8; i++) value = value << 8 | from[i];
  return value;
}

static uint8_t* write_number(uint8_t* to, uint64_t value, int bytes) {
  for (int i = bytes - 1; i >= 0; i--) *to++ = (uint8_t)(value >> (8 * i));
  return to;
}

/// Copies text that is not NUL-terminated. Refuses control characters, which would break the screen's lines.
static bool copy_text(char* to, size_t size, const uint8_t* from, size_t length) {
  if (length == 0 || length >= size) return false;
  for (size_t i = 0; i < length; i++) {
    if (from[i] < 32) return false;
  }
  memcpy(to, from, length);
  memset(to + length, 0, size - length);
  return true;
}

void Chats::reset() {
  memset(&_state, 0, sizeof(_state));
  _state.magic = MAGIC;
  strcpy(_state.presets[0], "OK");
  strcpy(_state.presets[1], "On my way");
  strcpy(_state.presets[2], "Running late");
  strcpy(_state.presets[3], "Please call me");
}

void Chats::begin() {
  if (!_storage.load(&_state, sizeof(_state)) || _state.magic != MAGIC) reset();
}

const Chat* Chats::chat(int slot) const {
  return slot >= 0 && slot < MAX_CHATS && _state.chats[slot].used ? &_state.chats[slot] : nullptr;
}

int Chats::next_chat(int slot, int step) const {
  for (int i = 1; i <= MAX_CHATS; i++) {
    int at = ((slot + step * i) % MAX_CHATS + MAX_CHATS) % MAX_CHATS;
    if (_state.chats[at].used) return at;
  }
  return -1;
}

bool Chats::can_send(int slot) const {
  const Chat* c = chat(slot);
  return c && c->next < c->end;
}

Received Chats::receive(const uint8_t radio[32], const char* carrier, char* text) {
  Chat* from = nullptr;
  for (auto& c : _state.chats) {
    if (c.used && memcmp(c.radio, radio, 32) == 0) from = &c;
  }
  if (!from) return Received::NOT_OURS;
  uint8_t packet[MAX_PACKET_BYTES];
  size_t length = from_carrier(carrier, packet);
  Header header;
  if (!length || !parse_header(packet, length, header)) return Received::NOT_OURS;
  if (header.kind != KIND_TEXT || !from->has_contact_key || header.key_hint != (uint8_t)from->contact_number) {
    return Received::DROPPED;
  }

  uint64_t counter = full_counter(from->expected, header.counter_low);
  bool newer = counter >= from->expected;
  uint64_t behind = newer ? 0 : from->expected - 1 - counter;
  if (!newer && (behind >= REPLAY_WINDOW || (from->seen >> behind & 1))) return Received::DROPPED;
  if (!open_text(from->contact_key, counter, packet, length, text)) return Received::DROPPED;

  if (newer) {
    uint64_t ahead = counter + 1 - from->expected;
    from->seen = (ahead >= REPLAY_WINDOW ? 0 : from->seen << ahead) | 1;
    from->expected = counter + 1;
  } else {
    from->seen |= (uint64_t)1 << behind;
  }
  // Shown also when this fails: the cost is that a replay after a restart could show it again.
  save();
  return Received::TEXT;
}

int Chats::oldest_sent() const {
  int oldest = -1;
  for (int i = 0; i < MAX_SENT; i++) {
    if (_state.sent[i].used && (oldest < 0 || _state.sent[i].order < _state.sent[oldest].order)) oldest = i;
  }
  return oldest;
}

int Chats::seal(int slot, uint32_t sent_at, const char* text, char* carrier) {
  if (!can_send(slot) || !*text || strlen(text) > MAX_TEXT_BYTES) return -1;
  int at = -1;
  for (int i = 0; i < MAX_SENT && at < 0; i++) {
    if (!_state.sent[i].used) at = i;
  }
  // Full: sending matters more out there than the phone's copy of the oldest message. The phone is told how many it lost.
  if (at < 0) {
    at = oldest_sent();
    _state.lost++;
  }
  Chat& c = _state.chats[slot];
  Sent& sent = _state.sent[at];
  memset(&sent, 0, sizeof(sent));
  sent.used = 1;
  sent.slot = (uint8_t)slot;
  sent.sent_at = sent_at;
  sent.number = c.own_number;
  sent.counter = c.next++;
  sent.order = _state.next_order++;
  strcpy(sent.text, text);
  // Two packets with one counter would give both texts away, so a counter that isn't stored as used seals nothing.
  if (!save() || !seal_text(c.own_key, sent.number, sent.counter, sent_at, text, carrier)) {
    sent.used = 0;
    return -1;
  }
  return at;
}

void Chats::confirm(int sent) {
  _state.sent[sent].confirmed = 1;
  save();
}

void Chats::unsend(int sent) {
  _state.sent[sent].used = 0;
  save();
}

Status Chats::change(uint8_t op, const uint8_t* body, size_t length) {
  if (length < 1) return MALFORMED;
  uint8_t slot = body[0];

  if (op == OP_SET_PRESET) {
    if (slot >= MAX_PRESETS) return NOT_FOUND;
    return copy_text(_state.presets[slot], PRESET_BYTES, body + 1, length - 1) ? OK : MALFORMED;
  }
  if (op == OP_FORGET && slot == 0xFF) {
    reset();
    return OK;
  }
  if (slot >= MAX_CHATS) return NOT_FOUND;
  Chat& c = _state.chats[slot];

  if (op == OP_SET_CHAT) {
    char name[NAME_BYTES];
    if (length < 34 || !copy_text(name, sizeof(name), body + 33, length - 33)) return MALFORMED;
    // Another radio may be another person: nothing of the old chat stays.
    if (c.used && memcmp(c.radio, body + 1, 32) != 0) return REFUSED;
    c.used = 1;
    memcpy(c.radio, body + 1, 32);
    memcpy(c.name, name, sizeof(name));
    return OK;
  }
  if (!c.used) return NOT_FOUND;

  switch (op) {
    case OP_LEND_KEY: {
      if (length != 57) return MALFORMED;
      uint64_t number = read64(body + 1), first = read64(body + 9), end = read64(body + 17);
      const uint8_t* key = body + 25;
      if (first >= end) return MALFORMED;
      // A lease never goes back over counters this radio may have used with the key.
      if (c.end && memcmp(c.own_key, key, KEY_BYTES) == 0 && first < c.next) return REFUSED;
      memcpy(c.own_key, key, KEY_BYTES);
      c.own_number = number;
      c.next = first;
      c.end = end;
      return OK;
    }
    case OP_CONTACT_KEY: {
      if (length != 49) return MALFORMED;
      uint64_t number = read64(body + 1), expected = read64(body + 9);
      const uint8_t* key = body + 17;
      bool same = c.has_contact_key && memcmp(c.contact_key, key, KEY_BYTES) == 0;
      if (same && expected <= c.expected) return OK;  // this radio has seen as much: its window stays
      memcpy(c.contact_key, key, KEY_BYTES);
      c.contact_number = number;
      c.expected = expected;
      // The phone tells only the highest counter it saw, so all before it count as seen.
      c.seen = ~(uint64_t)0;
      c.has_contact_key = 1;
      return OK;
    }
    case OP_FORGET:
      memset(&c, 0, sizeof(c));
      for (auto& sent : _state.sent) {
        if (sent.slot == slot) memset(&sent, 0, sizeof(sent));
      }
      return OK;
    case OP_DROP_SENT:
      if (length != 17) return MALFORMED;
      for (auto& sent : _state.sent) {
        if (sent.used && sent.slot == slot && sent.number == read64(body + 1) && sent.counter == read64(body + 9)) {
          memset(&sent, 0, sizeof(sent));
          return OK;
        }
      }
      return NOT_FOUND;
    default:
      return MALFORMED;
  }
}

size_t Chats::command(const uint8_t* frame, size_t length, uint8_t* reply, size_t size) {
  if (length < 2 || size < 3 + 22 + MAX_TEXT_BYTES) return 0;
  uint8_t op = frame[1];
  const uint8_t* body = frame + 2;
  length -= 2;
  reply[0] = FRAME_CODE;
  reply[1] = op;
  uint8_t* end = reply + 3;
  Status status = OK;

  switch (op) {
    case OP_HELLO: {
      int used = 0, waiting = 0;
      for (const auto& c : _state.chats) used += c.used;
      for (const auto& sent : _state.sent) waiting += sent.used;
      *end++ = PROTOCOL_VERSION;
      *end++ = MAX_CHATS;
      *end++ = (uint8_t)used;
      *end++ = (uint8_t)waiting;
      end = write_number(end, _state.lost, 2);
      break;
    }
    case OP_CHAT_STATE: {
      const Chat* c = length == 1 ? chat(body[0]) : nullptr;
      if (!c) {
        status = NOT_FOUND;
        break;
      }
      end = write_number(end, c->next, 8);
      end = write_number(end, c->expected, 8);
      break;
    }
    case OP_OLDEST_SENT: {
      int at = oldest_sent();
      if (at < 0) {
        status = NOT_FOUND;
        break;
      }
      const Sent& sent = _state.sent[at];
      *end++ = sent.slot;
      end = write_number(end, sent.number, 8);
      end = write_number(end, sent.counter, 8);
      end = write_number(end, sent.sent_at, 4);
      *end++ = sent.confirmed;
      size_t text = strlen(sent.text);
      memcpy(end, sent.text, text);
      end += text;
      break;
    }
    default:
      status = change(op, body, length);
      if (status == OK && !save()) status = NOT_STORED;
  }
  reply[2] = status;
  return (size_t)(end - reply);
}

}  // namespace peoples
