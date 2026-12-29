// SPDX-License-Identifier: AGPL-3.0-only
// peoples.chat beside MeshCore's companion firmware, with none of MeshCore's files changed (docs/spikes/549-radio-addon.md).
//
// It attaches at four places:
// - The linker's --wrap puts it around `setup` and `UITask::loop` (platformio.local.ini).
// - A MeshEventListener in front of the firmware's own shows the app's packets as text.
// - A serial interface in front of the firmware's own answers the app's frames. The phone or computer has to be connected;
//   nothing here can be reached over the mesh.
// - On radios with a joystick, up opens a panel to send from. The companion firmware does not use up.
//
// The radio's queue for the phone is untouched: the app still gets each received packet as it came, and opens it itself.
#include <helpers/MultiSerialInterface.h>

#include "../core/chats.h"
#include "MyMesh.h"

#ifndef DISPLAY_CLASS
#error "The add-on needs a radio with a screen"
#endif

#if defined(QSPIFLASH)
#include <CustomLFS_QSPIFlash.h>
#define ADDON_FS QSPIFlash
#elif defined(NRF52_PLATFORM) && defined(EXTRAFS)
#include <CustomLFS.h>
extern CustomLFS ExtraFS;
#define ADDON_FS ExtraFS
#elif defined(ESP32)
#define ADDON_FS SPIFFS
#else
#error "No storage chosen for this platform yet"
#endif

extern MultiSerialInterface interface_manager;  // the companion firmware's main.cpp

namespace {

using namespace peoples;

class FileStorage : public Storage {
  static constexpr const char* PATH = "/peoples";
  static constexpr const char* NEW_PATH = "/peoples.new";

  static File open(const char* path, bool write) {
#if defined(ESP32)
    return ADDON_FS.open(path, write ? "w" : "r", write);
#else
    return ADDON_FS.open(path, write ? FILE_O_WRITE : FILE_O_READ);
#endif
  }

public:
  bool load(void* data, size_t size) override {
    // Only the new file is there when the power went between the two steps of `save`. It was complete by then.
    const char* path = ADDON_FS.exists(PATH) ? PATH : NEW_PATH;
    if (!ADDON_FS.exists(path)) return false;
    File file = open(path, false);
    if (!file) return false;
    bool whole = file.size() == size && file.read((uint8_t*)data, size) == (int)size;
    file.close();
    return whole;
  }

  bool save(const void* data, size_t size) override {
    ADDON_FS.remove(NEW_PATH);
    File file = open(NEW_PATH, true);
    if (!file) return false;
    bool whole = file.write((const uint8_t*)data, size) == size;
    file.close();
    if (!whole) return false;
    ADDON_FS.remove(PATH);
    return ADDON_FS.rename(NEW_PATH, PATH);
  }
};

FileStorage storage;
Chats chats(storage);

/// The app's cap on what the user sends in an hour (HOURLY_AIRTIME in src-tauri/src/radio/airtime.rs).
constexpr uint32_t HOURLY_AIRTIME_MS = 36000;
constexpr uint32_t HOUR_MS = 3600000;
/// More than a full text takes in a packet of its own with a route: no send is counted too low.
constexpr int LONGEST_PACKET = 220;

class Airtime {
  struct {
    uint32_t at, took;
  } _sent[64] = {};
  int _next = 0;

public:
  bool take() {
    uint32_t took = radio_driver.getEstAirtimeFor(LONGEST_PACKET), sum = took, now = millis();
    for (const auto& s : _sent) {
      if (s.took && now - s.at < HOUR_MS) sum += s.took;
    }
    // A full log whose oldest entry is still within the hour refuses too: writing over it would forget airtime.
    if (sum > HOURLY_AIRTIME_MS || (_sent[_next].took && now - _sent[_next].at < HOUR_MS)) return false;
    _sent[_next] = {now, took};
    _next = (_next + 1) % 64;
    return true;
  }
} airtime;

/// The one message whose confirmation the panel waits for.
struct {
  int sent = -1;
  uint32_t ack = 0;
  uint32_t since = 0, timeout = 0;
} waiting;

char note[24] = "";

void send(int slot, const char* text) {
  const Chat* chat = chats.chat(slot);
  uint32_t now = rtc_clock.getCurrentTimeUnique();
  // The receiver shows this time, and refuses packets from before a key's record.
  if (now < 1767225600) return (void)strcpy(note, "Clock not set");
  if (!chats.can_send(slot)) return (void)strcpy(note, "Connect the phone");
  ContactInfo* contact = the_mesh.lookupContactByPubKey(chat->radio, PUB_KEY_SIZE);
  if (!contact) return (void)strcpy(note, "Radio not in contacts");
  if (!airtime.take()) return (void)strcpy(note, "Hour's airtime used");

  char carrier[MAX_CARRIER_CHARS + 1];
  int sent = chats.seal(slot, now, text, carrier);
  if (sent < 0) return (void)strcpy(note, "Could not store it");
  uint32_t timeout;
  if (the_mesh.sendMessage(*contact, now, 0, carrier, waiting.ack, timeout) == MSG_SEND_FAILED) {
    chats.unsend(sent);
    return (void)strcpy(note, "Radio is busy");
  }
  waiting.sent = sent;
  waiting.since = millis();
  waiting.timeout = timeout + 1000;
  strcpy(note, "Sending...");
}

void send_location(int slot) {
  LocationProvider* gps = sensors.getLocationProvider();
  if (!gps || !gps->hasValidFix()) return (void)strcpy(note, "No GPS position yet");
  LocationProvider::LastFix fix = gps->getLastFix();
  long latitude = fix.valid ? fix.latitude : gps->getLatitude();
  long longitude = fix.valid ? fix.longitude : gps->getLongitude();
  unsigned long minutes = fix.valid ? gps->getLastFixAge() / 60 : 0;
  // A text, not a packet kind of its own: every version of the app shows it, and the link opens a map.
  char text[MAX_TEXT_BYTES + 1];
  int length = snprintf(text, sizeof(text), "%s https://www.openstreetmap.org/?mlat=%.5f&mlon=%.5f",
                        minutes ? "I was here:" : "I am here:", latitude / 1e6, longitude / 1e6);
  if (minutes && length < (int)sizeof(text)) {
    char age[16];
    snprintf(age, sizeof(age), " %lum ago", minutes);
    if (length + strlen(age) < sizeof(text)) strcat(text, age);
  }
  send(slot, text);
}

void follow_confirmation() {
  if (waiting.sent >= 0 && millis() - waiting.since > waiting.timeout) {
    waiting.sent = -1;
    strcpy(note, "No answer");
  }
}

#if defined(UI_HAS_JOYSTICK) && defined(JOYSTICK_UP)
#define ADDON_PANEL 1

/// Draws and reads the buttons instead of the firmware's screens while it is open.
class Panel {
  static constexpr uint32_t CLOSES_AFTER_MS = 30000;
  MomentaryButton _up{JOYSTICK_UP, 1000, true, false, false};
  MomentaryButton _down{JOYSTICK_DOWN, 1000, true, false, false};
  bool _open = false;
  int _slot = -1, _row = 0;
  uint32_t _used_at = 0, _drawn_at = 0;

  static bool clicked(MomentaryButton& button) { return button.check() == BUTTON_EVENT_CLICK; }

  void draw() {
    const Chat* chat = chats.chat(_slot);
    char line[40], name[NAME_BYTES];
    display.startFrame();
    display.setTextSize(1);
    display.setColor(UIColor::primary_txt);
    if (!chat) {
      display.drawTextCentered(display.width() / 2, 16, "No chats yet");
      display.drawTextCentered(display.width() / 2, 32, "Add them in the app");
      display.endFrame();
      return;
    }
    spell_for_display(chat->name, name, sizeof(name));
    snprintf(line, sizeof(line), "< %.17s >", name);
    display.drawTextCentered(display.width() / 2, 0, line);
    display.fillRect(0, 9, display.width(), 1);
    for (int row = 0; row <= MAX_PRESETS; row++) {
      if (row == 0) {
        strcpy(line, "Send my location");
      } else {
        spell_for_display(chats.preset(row - 1), line, sizeof(line));
      }
      int y = 11 + row * 9;
      display.setCursor(0, y);
      display.print(row == _row ? ">" : " ");
      display.drawTextEllipsized(8, y, display.width() - 8, line);
    }
    display.drawTextCentered(display.width() / 2, 56, note);
    display.endFrame();
  }

public:
  void begin() {
    _up.begin();
    _down.begin();
  }

  void close() {
    if (!_open) return;
    _open = false;
    ui_task.gotoHomeScreen();
  }

  /// Whether the panel has the screen, so that the firmware's own must wait.
  bool loop() {
    bool up = clicked(_up), down = clicked(_down);
    if (!_open) {
      // The firmware's button lock holds here too: a pocket sends nothing.
      if (!up || ui_task.isLocked()) return false;
      if (!display.isOn()) display.turnOn();
      _open = true;
      _row = 0;
      _slot = chats.chat(_slot) ? _slot : chats.next_chat(-1, 1);
      note[0] = 0;
      _used_at = millis();
      _drawn_at = 0;
      return true;
    }
    bool left = clicked(joystick_left), right = clicked(joystick_right), press = clicked(user_btn);
    if (back_btn.check() != BUTTON_EVENT_NONE || millis() - _used_at > CLOSES_AFTER_MS) {
      close();
      return false;
    }
    if (up || down || left || right || press) {
      _used_at = millis();
      _drawn_at = 0;
      if (up) _row = (_row + MAX_PRESETS) % (MAX_PRESETS + 1);
      if (down) _row = (_row + 1) % (MAX_PRESETS + 1);
      if (left || right) _slot = chats.next_chat(_slot, right ? 1 : -1);
      if (press && chats.chat(_slot) && waiting.sent < 0) {
        if (_row == 0) {
          send_location(_slot);
        } else {
          send(_slot, chats.preset(_row - 1));
        }
      }
    }
    if (!_drawn_at || millis() - _drawn_at > 500) {
      draw();
      _drawn_at = millis() | 1;
    }
    return true;
  }
} panel;
#endif

/// In front of the firmware's own listener, which still hears everything but the app's packets that must not be shown.
class Listener : public MeshEventListener {
public:
  void onMessageRecv(mesh::Packet* pkt, const ContactInfo& from, uint8_t type, uint32_t at, const char* text) override {
    char opened[MAX_TEXT_BYTES + 1], spelled[MAX_TEXT_BYTES + 1];
    if (type == TXT_TYPE_PLAIN) {
      Received received = chats.receive(from.id.pub_key, text, opened);
      if (received == Received::DROPPED) return;
      if (received == Received::TEXT) {
        spell_for_display(opened, spelled, sizeof(spelled));
        text = spelled;
      }
    }
#ifdef ADDON_PANEL
    panel.close();
#endif
    ui_task.onMessageRecv(pkt, from, type, at, text);
  }
  void onACKRecv(uint32_t ack) override {
    if (waiting.sent >= 0 && ack == waiting.ack) {
      chats.confirm(waiting.sent);
      waiting.sent = -1;
      strcpy(note, "Delivered");
    }
    ui_task.onACKRecv(ack);
  }

  void onChannelMessageRecv(mesh::Packet* pkt, ChannelDetails& channel, const char* text) override {
    ui_task.onChannelMessageRecv(pkt, channel, text);
  }
  void onQueueSizeChanged(int count) override { ui_task.onQueueSizeChanged(count); }
  void onDiscoveredContact(ContactInfo& contact, bool is_new, uint8_t path_len, const uint8_t* path) override {
    ui_task.onDiscoveredContact(contact, is_new, path_len, path);
  }
  void onControlDataRecv(const mesh::Packet* pkt) override { ui_task.onControlDataRecv(pkt); }
  void onChannelDataRecv(mesh::Packet* pkt, const mesh::GroupChannel& channel, uint16_t type, const uint8_t* data,
                         size_t length) override {
    ui_task.onChannelDataRecv(pkt, channel, type, data, length);
  }
  uint8_t onUnhandledRequest(const ContactInfo& contact, uint32_t at, const uint8_t* data, uint8_t length,
                             uint8_t* reply) override {
    return ui_task.onUnhandledRequest(contact, at, data, length, reply);
  }
  bool onUnhandledResponse(const ContactInfo& from, uint32_t tag, const uint8_t* data, uint8_t length) override {
    return ui_task.onUnhandledResponse(from, tag, data, length);
  }
  void onTraceRecv(mesh::Packet* pkt, uint32_t tag, uint32_t auth, uint8_t flags, const uint8_t* snrs,
                   const uint8_t* hashes, uint8_t length) override {
    ui_task.onTraceRecv(pkt, tag, auth, flags, snrs, hashes, length);
  }
  void onRawDataRecv(mesh::Packet* pkt) override { ui_task.onRawDataRecv(pkt); }
} listener;

/// In front of the firmware's own interfaces, for every link they have: it takes out the app's frames and answers them.
class Interface : public BaseSerialInterface {
public:
  size_t checkRecvFrame(uint8_t dest[]) override {
    size_t length = interface_manager.checkRecvFrame(dest);
    if (length == 0 || dest[0] != FRAME_CODE) return length;
    uint8_t reply[MAX_FRAME_SIZE];
    // A message under way would be confirmed in the log after the phone took it or forgot the chat.
    waiting.sent = -1;
    size_t answered = chats.command(dest, length, reply, sizeof(reply));
    memset(dest, 0, length);  // it may have held a key
    if (answered) interface_manager.writeFrame(reply, answered);
    return 0;
  }
  void enable() override { interface_manager.enable(); }
  void disable() override { interface_manager.disable(); }
  bool isEnabled() const override { return interface_manager.isEnabled(); }
  bool isConnected() const override { return interface_manager.isConnected(); }
  void loop() override { interface_manager.loop(); }
  bool isWriteBusy() const override { return interface_manager.isWriteBusy(); }
  size_t writeFrame(const uint8_t src[], size_t length) override { return interface_manager.writeFrame(src, length); }
} interface;

}  // namespace

extern "C" {

void ADDON_REAL_SETUP();
void ADDON_WRAP_SETUP() {
  ADDON_REAL_SETUP();
  chats.begin();
#ifdef ADDON_PANEL
  panel.begin();
#endif
  the_mesh.setListener(&listener);
  the_mesh.startInterface(interface);
}

void __real__ZN6UITask4loopEv(UITask*);
void __wrap__ZN6UITask4loopEv(UITask* task) {
  follow_confirmation();
#ifdef ADDON_PANEL
  if (panel.loop()) return;
#endif
  __real__ZN6UITask4loopEv(task);
}
}
