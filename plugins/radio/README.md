# Radio over Bluetooth

Android (#1043), iOS (#1044) and macOS (#1045). A MeshCore companion radio over Bluetooth Low Energy: the phone or the Mac
finds it, bonds with it (the system shows its PIN dialog), connects, and moves frames both ways. Everything else is
Rust's, as for a radio over USB: the radio path pairs it, reads it, writes its contacts, sends and receives with it, and
opens it again after a drop ([docs/radio.md](../../docs/radio.md#radio-over-bluetooth-on-android-1043)). White Noise has
no radio. Windows and Linux have no such link here: they pair over USB. So the app registers the plugin on phones and
Macs only (`src-tauri/src/lib.rs`, `cfg(any(mobile, target_os = "macos"))`).

| Where | What it holds |
| --- | --- |
| `plugins/radio/src/lib.rs` | `RadioLink`: what the back end calls. Computers never call it |
| `plugins/radio/android/…/RadioPlugin.kt` | The commands: `scan`, `bonded`, `connect`, `write`, `disconnect`, `keepLinks`, and the permission questions |
| `…/RadioConnection.kt` | One radio's link: bond, GATT connection, MTU, notifications, one write at a time |
| `…/RadioLinkService.kt` | The `connectedDevice` foreground service and its notification |
| `…/RadioPolicy.kt` | The pure rules: the UUIDs, what to ask for on which Android, what a radio is, the refusal codes, which USB interfaces are serial (#1072) |
| `…/UsbSerial.kt` | A radio on the USB port (#1072): the USB dialog, the CDC-ACM line, reads and writes |
| `src-tauri/src/plugins/radio.rs` | Rust: the plugin as the radio path's `BleCentral`, and the refusal codes as radio errors |
| `core/crates/meshcore/src/ble.rs` | Rust: `BluetoothPorts`, the link meshcore-rs talks over, and joining frames split across notifications |

## The link

- **Service** `6E400001-B5A3-F393-E0A9-E50E24DCCA9E` (the Nordic UART service), the app writes to `…0002…` and the radio
  notifies on `…0003…`, as meshcore-rs 0.2.0 (`src/meshcore/ble.rs`) has them from MeshCore's companion firmware.
- **Framing:** none. Each frame is one write, and one notification; over USB the same frames carry `<` or `>` and their
  length. The phone asks for an MTU of 512 so that every frame fits (the firmware sends at most 176 bytes). With less,
  Rust joins notifications of the full size with what follows, and writes longer frames in pieces.
- **Writes** go one at a time (GATT takes one operation at a time), with a response when the radio allows one.
- **A scan** lasts 5 seconds, with no filter (some radios name the service only in their scan response): a device counts
  when it names MeshCore's service or is called `MeshCore-…`.
- **Bonding** comes first, before the GATT connection, when the phone isn't bonded yet: Android shows the PIN dialog, and
  waits up to 90 seconds. The PIN is never in the app.
- **Opening the paired radio again** after a drop connects to its address among the bonded devices: no scan (Android
  refuses more than five scans in 30 seconds, and a scan every few seconds would drain the battery).

## Permissions

| Android | Asked for when | What |
| --- | --- | --- |
| 12 and newer | The first scan, or the first connection | Nearby devices: `BLUETOOTH_SCAN` (with `neverForLocation`) and `BLUETOOTH_CONNECT` |
| 11 and older | The first scan | The precise location, which Android needs for a scan; the app's manifest has it already for sharing a location |
| 11 and older | Never | `BLUETOOTH`, `BLUETOOTH_ADMIN`: granted at install (`maxSdkVersion="30"`) |

A refusal is `noPermission`; Bluetooth off is `bluetoothOff`; a cancelled or wrong PIN is `notBonded`. The front end has a
sentence for each.

## The foreground service

`RadioLinkService`, of type `connectedDevice`, with a quiet notification ("Radio connected"). Rust starts it with the
first link to a radio paired over Bluetooth, keeps it while the radio path opens the radio again after a drop (out of
range, restarted), and stops it when the radio is forgotten. It keeps the process, and with it the link and the Rust that
reads it, while the phone is locked. It stays when the app is swiped away, as the background connection does
([plugins/background](../background/README.md)).

## iOS (#1044)

| Where | What it holds |
| --- | --- |
| `ios/Sources/RadioPlugin.swift` | The same six commands over one `CBCentralManager`, on one serial queue; state restoration and the radios kept |
| `ios/Sources/RadioConnection.swift` | One radio's link: service, characteristics, notifications, writes with or without a response |
| `ios/Sources/RadioPolicy.swift` | The pure rules: the UUIDs, what a radio is, the refusal codes, what a Bluetooth state or error means |

- **Addresses.** iOS shows no Bluetooth address. The plugin passes the identifier iOS gives each radio for this app
  (`peripheral.identifier`, a UUID), so a port is `ble:6F1C2A40-…`; Rust treats it as an address.
- **Permission.** `NSBluetoothAlwaysUsageDescription`, asked for when the central is first made: at the first scan. Never
  at launch, except when the app was allowed already and keeps a radio. Denied is `noPermission`, Bluetooth off
  `bluetoothOff`, a device without Bluetooth (the simulator) `link`.
- **Pairing.** iOS has no call to bond: it shows its PIN dialog when the app first turns on the TX characteristic's
  notifications, which the radio serves only over an encrypted link. A cancelled or wrong PIN, or a radio that forgot the
  phone, comes back as an ATT authentication or encryption error, which is `notBonded`. The PIN is never in the app.
- **MTU.** iOS settles it by itself; the plugin answers the longest write without response plus 3 (commonly 185, enough for
  every frame). Rust joins and splits as on Android when it is less.
- **`bonded`.** iOS keeps no list of paired devices for apps: the plugin answers the radios this app was linked to
  (`UserDefaults`, by identifier, through `retrievePeripherals`) and the MeshCore radios connected now. The radio path
  opens the paired radio again from there, without a scan, as on Android.
- **In the background** (`keepLinks`, where Android starts its foreground service). The app has the `bluetooth-central`
  background mode: the radio's notifications wake it. The radios linked when Rust says keep are remembered; when one
  drops, the plugin asks iOS to connect it again, a request that never times out, so the system connects it when it is
  back in range and wakes the app. The central has a restore identifier: when iOS ended the app in the background, it
  relaunches it for the radio, the plugin makes the central again at launch and takes the restored peripherals, and the
  radio path's next `connect` uses the link that is up. Forgetting the radio (`keepLinks(false)`) cancels all of it. iOS
  relaunches nothing after the user swipes the app away.

## macOS (#1045)

Tauri has a Swift plugin API on iOS only. On a Mac the plugin builds the iOS sources unchanged as its own Swift package,
and Rust calls them through one C function.

| Where | What it holds |
| --- | --- |
| `Package.swift` | The Mac's package: `ios/Sources` and `macos/Bridge`, with `macos/Tauri` as the module `Tauri`; CoreBluetooth |
| `macos/Tauri/Tauri.swift` | What the iOS sources use of Tauri's iOS API (`Plugin`, `Invoke`, `Channel`), writing the same JSON |
| `macos/Bridge/RadioBridge.swift` | `peoples_chat_radio_invoke`: a command and its JSON in, one answer out, a channel for a `connect` |
| `src/macos.rs` | Rust's side of it: the call, its answer or refusal, the link's messages |
| `build.rs` | Builds and links the package for macOS with swift-rs (Tauri does the same for iOS) |

- **What differs from iOS:** the central has no restore identifier (`#if os(iOS)` in `RadioPlugin.swift`): macOS neither
  ends nor relaunches an app for a radio, and there is no background mode. A kept radio that drops is still connected
  again by the system when it is back. Nothing calls `load` on a Mac, so nothing touches Bluetooth before the first scan.
- **Permission:** `NSBluetoothAlwaysUsageDescription` in `src-tauri/Info.macos.plist`, asked for at the first scan;
  the App Store build's sandbox has `com.apple.security.device.bluetooth`. A Mac that pairs over USB is never asked.
- **Addresses, pairing, MTU, `bonded`:** as on iOS. macOS shows its own pairing dialog for the PIN.
- **A call that ends without an answer** (a link replaced before it was up) is refused `link` as the bridge lets go of it,
  so Rust's side of every call is freed; a channel is released once nothing can send on it.

## By USB cable on Android (#1072)

`usbDevices`, `usbOpen`, `usbWrite` and `usbClose` (`…/UsbSerial.kt`): a radio on the phone's USB port, by USB host and
CDC-ACM, after the system's USB dialog. Only bytes move here; Rust frames them (`core/crates/meshcore/src/cable.rs`). Not
possible on iOS. See [docs/radio.md](../../docs/radio.md#a-radio-by-usb-cable-on-android-1072).

## What is not here

- Radios behind a USB-to-serial bridge chip (CP210x, CH34x) on the Android cable: they have no CDC-ACM interface.
- Meshtastic radios, which the app can't use yet.
- Battery use over hours, the link after Doze, and iOS's relaunch for the radio, which need the phone: see the foreman's
  steps in the task's report.
