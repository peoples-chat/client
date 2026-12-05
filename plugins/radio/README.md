# Radio over Bluetooth

Android only (#1043). A MeshCore companion radio over Bluetooth Low Energy: the phone finds it, bonds with it (the system
shows its PIN dialog), connects, and moves frames both ways. Everything else is Rust's, as for a radio over USB: the radio
path pairs it, reads it, writes its contacts, sends and receives with it, and opens it again after a drop
([docs/radio.md](../../docs/radio.md#radio-over-bluetooth-on-android-1043)). White Noise has no radio. iOS and the computers
have no such link here: computers pair over USB, and an iPhone can't pair yet. So the app depends on the plugin and
registers it on Android only (`src-tauri/Cargo.toml`, `src-tauri/src/lib.rs`): registered on iOS, it left the page white
on the simulator.

| Where | What it holds |
| --- | --- |
| `plugins/radio/src/lib.rs` | `RadioLink`: what the back end calls. Elsewhere than on Android it is never called |
| `plugins/radio/android/…/RadioPlugin.kt` | The commands: `scan`, `bonded`, `connect`, `write`, `disconnect`, `keepLinks`, and the permission questions |
| `…/RadioConnection.kt` | One radio's link: bond, GATT connection, MTU, notifications, one write at a time |
| `…/RadioLinkService.kt` | The `connectedDevice` foreground service and its notification |
| `…/RadioPolicy.kt` | The pure rules: the UUIDs, what to ask for on which Android, what a radio is, the refusal codes |
| `src-tauri/src/plugins/radio.rs` | Rust: the plugin as the radio path's `BleCentral`, and the refusal codes as radio errors |
| `src-tauri/src/radio/ble.rs` | Rust: `BluetoothPorts`, the link meshcore-rs talks over, and joining frames split across notifications |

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

## What is not here

- iOS and macOS over CoreBluetooth (the rest of P21).
- "Connect with a USB cable instead" (Android USB host).
- Meshtastic radios, which the app can't use yet.
- Battery use over hours, and the link after Doze, which need the phone: see the foreman's steps in the task's report.
