// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1044). White Noise has no radio. The iOS twin of plugins/radio/android/…/RadioConnection.kt.

import CoreBluetooth
import Foundation
import Tauri

/// What a link brings, as Rust reads it (`LinkMessage` in plugins/radio/src/lib.rs).
struct Notified: Encodable {
  let type = "notified"
  let value: [UInt8]
}

struct Closed: Encodable {
  let type = "closed"
}

/// A step of the link, for the radio log (#498): Rust writes it, and sends it back to the unified log.
struct Step: Encodable {
  let type = "step"
  let step: String
}

/// A write waiting for its turn: one write with a response at a time.
struct PendingWrite {
  let value: Data
  let done: (String?) -> Void
}

/// One radio's link, for as long as Rust uses it: once the peripheral is connected, finds MeshCore's service and its two
/// characteristics, turns the TX characteristic's notifications on (iOS shows its PIN dialog here the first time, as the
/// radio wants an encrypted link), and then moves values both ways. It only moves bytes: what they mean is Rust's
/// (core/crates/meshcore/src/ble.rs). Connecting and letting go of the peripheral are the plugin's. Everything runs on the
/// plugin's queue, the central's.
final class RadioConnection: NSObject, CBPeripheralDelegate {
  let peripheral: CBPeripheral
  private let events: Channel
  /// Told once: the MTU, or why the link didn't come up.
  private var answer: ((Result<UInt16, Refusal>) -> Void)?
  /// Told once, when the link ends; `true` when the plugin should let go of the peripheral.
  private let onEnded: (RadioConnection, Bool) -> Void
  private var rx: CBCharacteristic?
  private var discovering = false
  private(set) var ready = false
  private var ended = false
  private var writes: [PendingWrite] = []
  private var writing: PendingWrite?

  var identifier: UUID { peripheral.identifier }
  /// Whether it found the peripheral connected and works on it.
  var linked: Bool { discovering }

  init(
    peripheral: CBPeripheral,
    events: Channel,
    answer: @escaping (Result<UInt16, Refusal>) -> Void,
    onEnded: @escaping (RadioConnection, Bool) -> Void
  ) {
    self.peripheral = peripheral
    self.events = events
    self.answer = answer
    self.onEnded = onEnded
  }

  /// The peripheral is connected: finds MeshCore's service.
  func connected() {
    guard !ended, !discovering else { return }
    discovering = true
    step("connected, finding the services")
    peripheral.delegate = self
    peripheral.discoverServices([RadioPolicy.service])
  }

  private func step(_ text: String) {
    try? events.send(Step(step: text))
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    guard !ended else { return }
    if let error {
      fail(RadioPolicy.code(of: error), "couldn't read the radio's services: \(error.localizedDescription)")
      return
    }
    guard let service = peripheral.services?.first(where: { $0.uuid == RadioPolicy.service }) else {
      fail(RadioPolicy.notMeshCore, "the device has no MeshCore companion service")
      return
    }
    peripheral.discoverCharacteristics([RadioPolicy.rx, RadioPolicy.tx], for: service)
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    guard !ended, service.uuid == RadioPolicy.service else { return }
    if let error {
      fail(RadioPolicy.code(of: error), "couldn't read the radio's characteristics: \(error.localizedDescription)")
      return
    }
    let rx = service.characteristics?.first(where: { $0.uuid == RadioPolicy.rx })
    let tx = service.characteristics?.first(where: { $0.uuid == RadioPolicy.tx })
    guard let rx, let tx else {
      fail(RadioPolicy.notMeshCore, "the device has no MeshCore companion service")
      return
    }
    self.rx = rx
    step("services found: MeshCore's companion service; turning notifications on (iOS asks for the PIN the first time)")
    peripheral.setNotifyValue(true, for: tx)
  }

  func peripheral(
    _ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?
  ) {
    guard !ended, characteristic.uuid == RadioPolicy.tx else { return }
    if let error {
      fail(RadioPolicy.code(of: error), "the radio refused its notifications: \(error.localizedDescription)")
      return
    }
    guard characteristic.isNotifying else {
      fail(RadioPolicy.link, "the radio's notifications are off")
      return
    }
    guard let answer else { return }
    self.answer = nil
    ready = true
    step("notifications on")
    answer(.success(RadioPolicy.mtu(fromLongestWrite: peripheral.maximumWriteValueLength(for: .withoutResponse))))
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    guard !ended, error == nil, characteristic.uuid == RadioPolicy.tx, let value = characteristic.value else { return }
    try? events.send(Notified(value: [UInt8](value)))
  }

  /// Queues `value` for the RX characteristic; `done` hears nil once it is written, or an error code.
  func write(_ value: Data, done: @escaping (String?) -> Void) {
    guard ready, !ended else {
      done(RadioPolicy.notConnected)
      return
    }
    writes.append(PendingWrite(value: value, done: done))
    nextWrite()
  }

  private func nextWrite() {
    while !ended, writing == nil, let next = writes.first, let rx {
      if RadioPolicy.withResponse(rx.properties) {
        writes.removeFirst()
        writing = next
        peripheral.writeValue(next.value, for: rx, type: .withResponse)
        return
      }
      // Without a response iOS takes as many as it has room for, then says when it has room again.
      guard peripheral.canSendWriteWithoutResponse else { return }
      writes.removeFirst()
      peripheral.writeValue(next.value, for: rx, type: .withoutResponse)
      next.done(nil)
    }
  }

  func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
    guard characteristic.uuid == RadioPolicy.rx, let done = writing else { return }
    writing = nil
    done.done(error == nil ? nil : RadioPolicy.link)
    nextWrite()
  }

  func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
    nextWrite()
  }

  /// Ends the link: asked for by the app. Nothing more is sent to Rust, which asked.
  func close() {
    end(tell: false, letGo: false)
  }

  /// The peripheral was disconnected, or Bluetooth went off.
  func dropped(_ message: String) {
    if !ended { step(message) }
    if let answer {
      self.answer = nil
      answer(.failure(Refusal(code: RadioPolicy.link, message: message)))
      end(tell: false, letGo: false)
    } else {
      end(tell: true, letGo: false)
    }
  }

  /// Something on the way went wrong: the one who connected hears why, or Rust that the link ended.
  func fail(_ code: String, _ message: String) {
    if let answer {
      self.answer = nil
      answer(.failure(Refusal(code: code, message: message)))
      end(tell: false, letGo: true)
    } else {
      end(tell: true, letGo: true)
    }
  }

  /// Lets go of everything; `tell`s Rust that the link ended, when it was up.
  private func end(tell: Bool, letGo: Bool) {
    guard !ended else { return }
    ended = true
    ready = false
    let pending = (writing.map { [$0] } ?? []) + writes
    writing = nil
    writes.removeAll()
    for write in pending { write.done(RadioPolicy.notConnected) }
    if peripheral.delegate === self { peripheral.delegate = nil }
    if tell { try? events.send(Closed()) }
    onEnded(self, letGo)
  }
}
