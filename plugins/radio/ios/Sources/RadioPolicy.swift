// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1044). White Noise has no radio. The UUIDs are meshcore-rs 0.2.0's (src/meshcore/ble.rs), from
// MeshCore's companion firmware; core/crates/meshcore/src/ble.rs and the Android side's RadioPolicy.kt have the same.

import CoreBluetooth
import Foundation

/// A refusal as Rust reads it (src-tauri/src/plugins/radio.rs): its code and words.
struct Refusal: Error, Equatable {
  let code: String
  let message: String
}

/// The pure rules of the radio link, without a central: what counts as a radio, the codes, what a state or an error
/// means.
enum RadioPolicy {
  /// MeshCore's companion service, the Nordic UART service.
  static let service = CBUUID(string: "6e400001-b5a3-f393-e0a9-e50e24dcca9e")
  /// The characteristic the app writes frames to.
  static let rx = CBUUID(string: "6e400002-b5a3-f393-e0a9-e50e24dcca9e")
  /// The characteristic the radio notifies frames on.
  static let tx = CBUUID(string: "6e400003-b5a3-f393-e0a9-e50e24dcca9e")

  /// What a MeshCore companion radio calls itself unless renamed: radios that leave the service out of their advert.
  static let namePrefix = "MeshCore-"

  /// Under which name iOS keeps the central's state for the app, and relaunches the app for its radios.
  static let restoreIdentifier = "chat.peoples.radio.central"
  /// Where the app keeps the radios it was linked to (for `bonded`), and those it keeps linked (`keepLinks`).
  static let knownKey = "chat.peoples.radio.known"
  static let keptKey = "chat.peoples.radio.kept"

  /// How long a wait for Bluetooth to say whether it is on may take.
  static let readyWithin: TimeInterval = 10

  /// The shortest and longest scan Rust may ask for, in milliseconds.
  static let shortestScanMs: UInt64 = 1_000
  static let longestScanMs: UInt64 = 30_000

  /// What iOS reports for a signal it couldn't measure.
  static let noSignal = 127

  // The codes Rust reads (plugins/radio/src/lib.rs, src-tauri/src/plugins/radio.rs).
  static let bluetoothOff = "bluetoothOff"
  static let noPermission = "noPermission"
  static let notBonded = "notBonded"
  static let notMeshCore = "notMeshCore"
  static let notConnected = "notConnected"
  static let link = "link"

  /// Whether a device a scan heard is a MeshCore companion radio: its advert names the service, or it has the name.
  static func isRadio(serviceUuids: [CBUUID]?, name: String?) -> Bool {
    return serviceUuids?.contains(service) == true || name?.hasPrefix(namePrefix) == true
  }

  /// The signal a scan heard, in dBm; none when iOS couldn't measure it.
  static func signal(_ rssi: Int) -> Int? {
    return rssi == noSignal || rssi >= 0 ? nil : rssi
  }

  /// How long a scan lasts, within what makes sense.
  static func scanSeconds(_ durationMs: UInt64) -> TimeInterval {
    return TimeInterval(min(max(durationMs, shortestScanMs), longestScanMs)) / 1000
  }

  /// Why Bluetooth can't be used in `state`, or none when it can (or when it hasn't said yet).
  static func refusal(for state: CBManagerState) -> Refusal? {
    switch state {
    case .poweredOn, .unknown, .resetting:
      return nil
    case .poweredOff:
      return Refusal(code: bluetoothOff, message: "Bluetooth is off")
    case .unauthorized:
      return Refusal(code: noPermission, message: "the app may not use Bluetooth")
    case .unsupported:
      return Refusal(code: link, message: "this device has no Bluetooth Low Energy")
    @unknown default:
      return Refusal(code: link, message: "Bluetooth is in an unknown state")
    }
  }

  /// Whether Bluetooth has yet to say whether it can be used.
  static func waiting(_ state: CBManagerState) -> Bool {
    return state == .unknown || state == .resetting
  }

  /// The code of an error that ended pairing or the link. iOS shows its PIN dialog when the app first turns on the TX
  /// characteristic's notifications, which need an encrypted link: a cancelled or wrong PIN, or a radio that forgot the
  /// phone, comes back as one of these.
  static func code(of error: Error) -> String {
    let error = error as NSError
    switch (error.domain, error.code) {
    case (CBATTErrorDomain, CBATTError.Code.insufficientAuthentication.rawValue),
         (CBATTErrorDomain, CBATTError.Code.insufficientEncryption.rawValue),
         (CBATTErrorDomain, CBATTError.Code.insufficientAuthorization.rawValue),
         (CBErrorDomain, CBError.Code.peerRemovedPairingInformation.rawValue),
         (CBErrorDomain, CBError.Code.encryptionTimedOut.rawValue):
      return notBonded
    default:
      return link
    }
  }

  /// Whether a frame goes as a write with a response: when the characteristic allows one, so that a frame is known to
  /// have reached the radio.
  static func withResponse(_ properties: CBCharacteristicProperties) -> Bool {
    return properties.contains(.write)
  }

  /// The MTU, from the longest value a write without response may carry: that and the three bytes of the ATT header.
  static func mtu(fromLongestWrite length: Int) -> UInt16 {
    return UInt16(clamping: length + 3)
  }
}
