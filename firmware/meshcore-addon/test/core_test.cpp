// SPDX-License-Identifier: AGPL-3.0-only
// The add-on's core on a computer, against the vectors of docs/radio-format-v0.md that the app's Rust is checked against.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <string>
#include <vector>

#include "../core/chats.h"

using namespace peoples;

static int failures = 0;
#define CHECK(what)                                              \
  do {                                                           \
    if (!(what)) {                                               \
      failures++;                                                \
      printf("FAILED %s:%d  %s\n", __func__, __LINE__, #what);   \
    }                                                            \
  } while (0)

typedef std::vector<uint8_t> Bytes;

static Bytes hex(const char* text) {
  Bytes out;
  for (; *text; text += 2) out.push_back((uint8_t)strtoul(std::string(text, 2).c_str(), nullptr, 16));
  return out;
}

static const Bytes ADA = hex("805f65bf8627f9d3a3849c2e330d9c6f9f5936495b5212c5597526bcda48ead7");
static const Bytes BEA = hex("05e43f1c7156b5f6b36d01742b86cf32a9753e57767d2e1bbc6ee99158d62d5d");
static const Bytes BEAS_RADIO(32, 0xB0);

struct Memory : Storage {
  Bytes data;
  bool broken = false;
  bool load(void* to, size_t size) override {
    if (data.size() != size) return false;
    memcpy(to, data.data(), size);
    return true;
  }
  bool save(const void* from, size_t size) override {
    if (broken) return false;
    data.assign((const uint8_t*)from, (const uint8_t*)from + size);
    return true;
  }
};

static void number(Bytes& to, uint64_t value) {
  for (int i = 7; i >= 0; i--) to.push_back((uint8_t)(value >> (8 * i)));
}

static Bytes ask(Chats& chats, Bytes frame) {
  uint8_t reply[176];
  frame.insert(frame.begin(), FRAME_CODE);
  size_t length = chats.command(frame.data(), frame.size(), reply, sizeof(reply));
  return Bytes(reply, reply + length);
}

static int status(const Bytes& reply) { return reply.size() >= 3 ? reply[2] : -1; }

static int set_chat(Chats& chats, uint8_t slot, const Bytes& radio, const char* name) {
  Bytes frame = {OP_SET_CHAT, slot};
  frame.insert(frame.end(), radio.begin(), radio.end());
  frame.insert(frame.end(), name, name + strlen(name));
  return status(ask(chats, frame));
}

static int lend(Chats& chats, uint8_t slot, const Bytes& key, uint64_t n, uint64_t first, uint64_t end) {
  Bytes frame = {OP_LEND_KEY, slot};
  number(frame, n), number(frame, first), number(frame, end);
  frame.insert(frame.end(), key.begin(), key.end());
  return status(ask(chats, frame));
}

static int contact_key(Chats& chats, uint8_t slot, const Bytes& key, uint64_t n, uint64_t expected) {
  Bytes frame = {OP_CONTACT_KEY, slot};
  number(frame, n), number(frame, expected);
  frame.insert(frame.end(), key.begin(), key.end());
  return status(ask(chats, frame));
}

static void with_bea(Chats& chats) {
  CHECK(set_chat(chats, 2, BEAS_RADIO, "Bea") == OK);
  CHECK(lend(chats, 2, ADA, 7, 100, 200) == OK);
  CHECK(contact_key(chats, 2, BEA, 7, 0) == OK);
}

static std::string from_bea(uint64_t counter, const char* text, uint64_t n = 7) {
  char carrier[MAX_CARRIER_CHARS + 1];
  CHECK(seal_text(BEA.data(), n, counter, 1795300060, text, carrier));
  return carrier;
}

static void seals_and_opens_the_documents_vectors() {
  struct {
    const Bytes& key;
    uint64_t number, counter;
    uint32_t sent_at;
    const char *text, *carrier;
  } vectors[] = {
      {ADA, 7, 0, 1795300000, "Hello Bea", "AAcAAGsCGqCxTvcPc7WjwsTXHGuEbZ76EhDnmDC42VFB"},
      {BEA, 7, 300, 1795300060, "Hej! Ses vi i morgen? \xE2\x98\x94",
       "AAcBLGsCGtwbFC6fMc+ZR3NGXJ5wtLqN/yGCuuxaFuUXTbsOd8IoXoVzXqI/7FHyAg"},
      {ADA, 263, 70000, 1795300120, "Still here.", "AAcRcGsCGxgn5BG/KvzQuWx7QZ9WYHLjsaPAZys4LtJhf7I"},
  };
  for (const auto& v : vectors) {
    char carrier[MAX_CARRIER_CHARS + 1], text[MAX_TEXT_BYTES + 1];
    uint8_t packet[MAX_PACKET_BYTES];
    CHECK(seal_text(v.key.data(), v.number, v.counter, v.sent_at, v.text, carrier));
    CHECK(strcmp(carrier, v.carrier) == 0);
    size_t length = from_carrier(v.carrier, packet);
    CHECK(open_text(v.key.data(), v.counter, packet, length, text) && strcmp(text, v.text) == 0);
    packet[length - 1] ^= 1;
    CHECK(!open_text(v.key.data(), v.counter, packet, length, text));
    packet[length - 1] ^= 1;
    CHECK(!open_text(BEAS_RADIO.data(), v.counter, packet, length, text));
  }
}

static void rebuilds_counters_as_the_document_does() {
  CHECK(full_counter(1, 1) == 1);
  CHECK(full_counter(65531, 3) == 65539);
  CHECK(full_counter(70001, 4464) == 70000);
  CHECK(full_counter(70001, 4000) == 69536);
}

static void keeps_to_the_text_budget() {
  char carrier[MAX_CARRIER_CHARS + 1];
  CHECK(seal_text(ADA.data(), 1, 0, 1, std::string(96, 'a').c_str(), carrier) && strlen(carrier) == 160);
  CHECK(!seal_text(ADA.data(), 1, 0, 1, std::string(97, 'a').c_str(), carrier));
}

static void refuses_what_is_not_a_packet() {
  uint8_t packet[MAX_PACKET_BYTES];
  CHECK(from_carrier("Hello there!", packet) == 0);
  CHECK(from_carrier("AAAAA", packet) == 0);
  CHECK(from_carrier("AB", packet) == 0);  // bits left over
  CHECK(from_carrier(std::string(161, 'A').c_str(), packet) == 0);
}

static void shows_a_contacts_text_once_and_other_messages_as_they_are() {
  Memory memory;
  Chats chats(memory);
  with_bea(chats);
  char text[MAX_TEXT_BYTES + 1];
  CHECK(chats.receive(BEAS_RADIO.data(), from_bea(5, "Hi").c_str(), text) == Received::TEXT && !strcmp(text, "Hi"));
  CHECK(chats.receive(BEAS_RADIO.data(), from_bea(5, "Hi").c_str(), text) == Received::DROPPED);
  CHECK(chats.receive(BEAS_RADIO.data(), from_bea(3, "Late").c_str(), text) == Received::TEXT);
  CHECK(chats.receive(BEAS_RADIO.data(), from_bea(3, "Late").c_str(), text) == Received::DROPPED);
  CHECK(chats.receive(BEAS_RADIO.data(), from_bea(500, "Far").c_str(), text) == Received::TEXT);
  CHECK(chats.receive(BEAS_RADIO.data(), from_bea(437, "Edge").c_str(), text) == Received::TEXT);
  CHECK(chats.receive(BEAS_RADIO.data(), from_bea(436, "Old").c_str(), text) == Received::DROPPED);
  CHECK(chats.receive(BEAS_RADIO.data(), from_bea(501, "Hi", 8).c_str(), text) == Received::DROPPED);
  CHECK(chats.receive(BEAS_RADIO.data(), "Hello from a stock app", text) == Received::NOT_OURS);
  CHECK(chats.receive(ADA.data(), from_bea(502, "Hi").c_str(), text) == Received::NOT_OURS);
  // Another kind, such as the app's connection test, is ours but never shown.
  CHECK(chats.receive(BEAS_RADIO.data(), ("D" + from_bea(503, "Hi").substr(1)).c_str(), text) == Received::DROPPED);
  // A replay stays refused after a restart.
  Chats restarted(memory);
  restarted.begin();
  CHECK(restarted.receive(BEAS_RADIO.data(), from_bea(500, "Far").c_str(), text) == Received::DROPPED);
}

static void never_uses_a_counter_twice() {
  Memory memory;
  Chats chats(memory);
  with_bea(chats);
  char carrier[MAX_CARRIER_CHARS + 1];
  CHECK(chats.seal(2, 1, "One", carrier) >= 0);
  std::string first = carrier;
  Chats restarted(memory);
  restarted.begin();
  CHECK(restarted.seal(2, 1, "One", carrier) >= 0 && first != carrier);  // counter 101
  memory.broken = true;
  CHECK(restarted.seal(2, 1, "One", carrier) < 0);  // takes 102, which is spent
  memory.broken = false;
  CHECK(lend(restarted, 2, ADA, 7, 102, 300) == REFUSED);
  CHECK(lend(restarted, 2, ADA, 7, 103, 104) == OK);
  CHECK(restarted.seal(2, 1, "One", carrier) >= 0);
  CHECK(!restarted.can_send(2) && restarted.seal(2, 1, "One", carrier) < 0);  // the lease is used up
}

static void gives_the_phone_what_was_sent() {
  Memory memory;
  Chats chats(memory);
  with_bea(chats);
  char carrier[MAX_CARRIER_CHARS + 1];
  int first = chats.seal(2, 1795300000, "One", carrier);
  chats.seal(2, 1795300001, "Two", carrier);
  chats.confirm(first);
  Bytes oldest = ask(chats, {OP_OLDEST_SENT});
  CHECK(status(oldest) == OK && oldest[3] == 2 && oldest[24] == 1);
  CHECK(std::string(oldest.begin() + 25, oldest.end()) == "One");
  Bytes drop = {OP_DROP_SENT, 2};
  drop.insert(drop.end(), oldest.begin() + 4, oldest.begin() + 20);
  CHECK(status(ask(chats, drop)) == OK && status(ask(chats, drop)) == NOT_FOUND);
  oldest = ask(chats, {OP_OLDEST_SENT});
  CHECK(std::string(oldest.begin() + 25, oldest.end()) == "Two");

  for (int i = 0; i < MAX_SENT; i++) CHECK(chats.seal(2, 5, "More", carrier) >= 0);
  Bytes hello = ask(chats, {OP_HELLO});
  CHECK(hello[6] == MAX_SENT && hello[8] == 1);  // "Two" gave way, and the phone can tell
}

static void forgets_a_chat_and_everything() {
  Memory memory;
  Chats chats(memory);
  with_bea(chats);
  CHECK(set_chat(chats, 2, ADA, "Someone else") == REFUSED);
  CHECK(status(ask(chats, {OP_FORGET, 2})) == OK && !chats.chat(2) && chats.next_chat(0, 1) == -1);
  with_bea(chats);
  CHECK(status(ask(chats, {OP_FORGET, 0xFF})) == OK && !chats.chat(2));
  std::string stored(memory.data.begin(), memory.data.end());
  CHECK(stored.find(std::string(ADA.begin(), ADA.end())) == std::string::npos);
  CHECK(stored.find(std::string(BEA.begin(), BEA.end())) == std::string::npos);
}

static void survives_any_frame_and_never_tells_a_key() {
  Memory memory;
  Chats chats(memory);
  srand(548);
  const std::string keys[] = {std::string(ADA.begin(), ADA.begin() + 8), std::string(BEA.begin(), BEA.begin() + 8)};
  with_bea(chats);
  for (int i = 0; i < 200000; i++) {
    Bytes frame = {(uint8_t)(rand() % 12), (uint8_t)(rand() % 10)};
    if (frame[0] == OP_FORGET) continue;
    for (int n = rand() % 70; n > 0; n--) frame.push_back((uint8_t)rand());
    Bytes reply = ask(chats, frame);
    std::string told(reply.begin(), reply.end());
    CHECK(reply.size() >= 3 && told.find(keys[0]) == std::string::npos && told.find(keys[1]) == std::string::npos);
    char carrier[MAX_CARRIER_CHARS + 2], text[MAX_TEXT_BYTES + 1];
    int length = rand() % (int)sizeof(carrier);
    for (int n = 0; n < length; n++) carrier[n] = "AB+/z9 "[rand() % (i % 2 ? 6 : 7)];
    carrier[length ? length - 1 : 0] = 0;
    CHECK(chats.receive(BEAS_RADIO.data(), carrier, text) != Received::TEXT);
  }
}

static void spells_danish_for_the_screen() {
  char out[64];
  spell_for_display("Vi ses p\xC3\xA5 \xC3\xB8" "en, \xC3\x86" "ble", out, sizeof(out));
  CHECK(!strcmp(out, "Vi ses paa oeen, AEble"));
  spell_for_display("\xC3\xA5\xC3\xA5", out, 4);
  CHECK(!strcmp(out, "aaa"));
  spell_for_display("\xE2\x98\x94 \xC3", out, sizeof(out));
  CHECK(!strcmp(out, "\xE2\x98\x94 \xC3"));
}

int main() {
  seals_and_opens_the_documents_vectors();
  rebuilds_counters_as_the_document_does();
  keeps_to_the_text_budget();
  refuses_what_is_not_a_packet();
  shows_a_contacts_text_once_and_other_messages_as_they_are();
  never_uses_a_counter_twice();
  gives_the_phone_what_was_sent();
  forgets_a_chat_and_everything();
  survives_any_frame_and_never_tells_a_key();
  spells_danish_for_the_screen();
  printf(failures ? "%d checks failed\n" : "core: all tests passed\n", failures);
  return failures ? 1 : 0;
}
