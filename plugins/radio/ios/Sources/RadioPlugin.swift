// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1044). White Noise has no radio. The iOS twin of plugins/radio/android/…/RadioPlugin.kt, over
// CoreBluetooth. The Mac builds the same file (#1045): plugins/radio/Package.swift, with macos/Tauri in Tauri's place.

import CoreBluetooth
import Foundation
import Tauri
import WebKit
import os

struct ScanArgs: Decodable {
  let durationMs: UInt64?
}

struct AddressArgs: Decodable {
  let address: String
}

struct ConnectArgs: Decodable {
  let address: String
  /// What Android asks for; iOS settles the MTU by itself.
  let mtu: UInt16?
  let events: Channel
}

struct WriteArgs: Decodable {
  let address: String
  let value: [UInt8]
}

struct KeepArgs: Decodable {
  let keep: Bool
}

struct LogArgs: Decodable {
  let line: String
}

/// Where the radio log's lines go in the unified log (#498): Console.app follows a phone, or the Mac, live.
let radioLog = OSLog(subsystem: "chat.peoples.radio", category: "radio")

/// A radio as Rust reads it (`Found` in plugins/radio/src/lib.rs). The address is the identifier iOS gives the radio for
/// this app: iOS shows no Bluetooth addresses.
struct FoundRadio: Encodable {
  let address: String
  let name: String?
  let rssi: Int?
}

struct ScanAnswer: Encodable {
  let radios: [FoundRadio]
}

struct BondedAnswer: Encodable {
  let devices: [FoundRadio]
}

struct ConnectAnswer: Encodable {
  let mtu: UInt16
}

/// MeshCore radios over Bluetooth Low Energy: the scan, the radios known to the app, the link to one, and keeping it in
/// the background. Only Rust calls these (plugins/radio/src/lib.rs).
///
/// - **Permission.** iOS asks for Bluetooth (`NSBluetoothAlwaysUsageDescription`) the first time the central is made:
///   at the first scan, when the user looks for radios. Never at launch, unless the app was allowed and keeps a radio.
/// - **In the background.** The app has the `bluetooth-central` background mode: notifications from a connected radio
///   wake it. A radio Rust keeps (`keepLinks`) is connected again by the system when it drops (a connection request that
///   never times out), and the central is made with a restore identifier: when iOS ended the app, it relaunches it for
///   the radio, and the restored peripherals are used for Rust's next `connect`.
class RadioPlugin: Plugin, CBCentralManagerDelegate {
  /// Everything happens here: the central's callbacks, the commands, the connections' state.
  private let queue = DispatchQueue(label: "chat.peoples.radio", qos: .userInitiated)
  private var central: CBCentralManager?
  /// What waits for Bluetooth to say whether it can be used, by number.
  private var waiting: [Int: (CBCentralManager) -> Void] = [:]
  private var nextWaiting = 0
  /// The peripherals the app has seen: scanned, known, restored.
  private var peripherals: [UUID: CBPeripheral] = [:]
  /// The open links, one per radio.
  private var connections: [UUID: RadioConnection] = [:]
  /// Peripherals the app let go of, whose disconnection is still to come.
  private var cancelling: Set<UUID> = []
  private var scan: (invoke: Invoke, found: [UUID: FoundRadio])?
  private let defaults = UserDefaults.standard

  override func load(webview: WKWebView) {
    // A relaunch for the radio needs the central back while the app launches, to receive the restored state. Only when
    // it keeps a radio and may use Bluetooth: a launch never asks for the permission.
    if !kept.isEmpty && CBManager.authorization == .allowedAlways {
      queue.async { _ = self.ensureCentral() }
    }
  }

  // MARK: The commands

  @objc public func scan(_ invoke: Invoke) throws {
    let duration = RadioPolicy.scanSeconds(try invoke.parseArgs(ScanArgs.self).durationMs ?? 5_000)
    withCentral(invoke) { central in
      guard self.scan == nil else {
        invoke.reject("a scan is running", code: RadioPolicy.link)
        return
      }
      self.scan = (invoke, [:])
      // No filter: some radios name the service only in their scan response. The radio is recognised in didDiscover.
      central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
      self.queue.asyncAfter(deadline: .now() + duration) {
        if central.state == .poweredOn { central.stopScan() }
        guard let scan = self.scan else { return }
        self.scan = nil
        scan.invoke.resolve(ScanAnswer(radios: Array(scan.found.values)))
      }
    }
  }

  @objc public func bonded(_ invoke: Invoke) throws {
    withCentral(invoke) { central in
      let ids = self.known.union(self.kept)
      var found: [UUID: CBPeripheral] = [:]
      for peripheral in central.retrievePeripherals(withIdentifiers: Array(ids)) {
        found[peripheral.identifier] = peripheral
      }
      for peripheral in central.retrieveConnectedPeripherals(withServices: [RadioPolicy.service]) {
        found[peripheral.identifier] = peripheral
      }
      for (id, peripheral) in found { self.peripherals[id] = peripheral }
      let devices = found.values.map { FoundRadio(address: $0.identifier.uuidString, name: $0.name, rssi: nil) }
      invoke.resolve(BondedAnswer(devices: devices))
    }
  }

  @objc public func connect(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ConnectArgs.self)
    guard let id = UUID(uuidString: args.address) else {
      invoke.reject("not a radio's identifier", code: RadioPolicy.link)
      return
    }
    withCentral(invoke) { central in
      guard let peripheral = self.peripherals[id] ?? central.retrievePeripherals(withIdentifiers: [id]).first else {
        invoke.reject("the phone doesn't know this radio", code: RadioPolicy.link)
        return
      }
      self.peripherals[id] = peripheral
      // A link that is still open to this radio goes first; the peripheral's connection stays for the new one.
      self.connections.removeValue(forKey: id)?.close()
      let connection = RadioConnection(
        peripheral: peripheral,
        events: args.events,
        answer: { result in
          switch result {
          case .success(let mtu):
            self.remember(id)
            invoke.resolve(ConnectAnswer(mtu: mtu))
          case .failure(let refusal):
            invoke.reject(refusal.message, code: refusal.code)
          }
        },
        onEnded: { [weak self] ended, letGo in self?.ended(ended, letGo: letGo) }
      )
      self.connections[id] = connection
      switch peripheral.state {
      case .connected:
        connection.connected()
      case .connecting:
        break
      case .disconnecting where self.cancelling.contains(id):
        // Connected again once the disconnection is through (didDisconnectPeripheral).
        break
      default:
        central.connect(peripheral, options: nil)
      }
    }
  }

  @objc public func write(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(WriteArgs.self)
    queue.async {
      guard let id = UUID(uuidString: args.address), let connection = self.connections[id] else {
        invoke.reject("the radio isn't connected", code: RadioPolicy.notConnected)
        return
      }
      connection.write(Data(args.value)) { error in
        if let error {
          invoke.reject("couldn't write to the radio", code: error)
        } else {
          invoke.resolve()
        }
      }
    }
  }

  @objc public func disconnect(_ invoke: Invoke) throws {
    let address = try invoke.parseArgs(AddressArgs.self).address
    queue.async {
      if let id = UUID(uuidString: address) {
        self.connections.removeValue(forKey: id)?.close()
        if let peripheral = self.peripherals[id] { self.letGo(peripheral) }
      }
      invoke.resolve()
    }
  }

  /// A line of the radio log (#498), to the unified log. Public: it holds no message, key or PIN, and is there to be read.
  @objc public func log(_ invoke: Invoke) throws {
    let line = try invoke.parseArgs(LogArgs.self).line
    os_log("%{public}@", log: radioLog, type: .default, line)
    invoke.resolve()
  }

  /// On: the radios linked now are kept, connected again by the system when they drop, and the app relaunched for them;
  /// any other radio is let go of. Off: none is.
  @objc public func keepLinks(_ invoke: Invoke) throws {
    let keep = try invoke.parseArgs(KeepArgs.self).keep
    queue.async {
      let now: Set<UUID> = keep ? Set(self.connections.values.filter(\.ready).map(\.identifier)) : []
      let dropped = self.kept.subtracting(now)
      self.kept = now
      for id in dropped where self.connections[id] == nil {
        if let peripheral = self.peripherals[id] { self.letGo(peripheral) }
      }
      invoke.resolve()
    }
  }

  // MARK: The central

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    if !RadioPolicy.waiting(central.state) {
      let ready = waiting
      waiting.removeAll()
      for (_, then) in ready.sorted(by: { $0.key < $1.key }) { then(central) }
    }
    switch central.state {
    case .poweredOn:
      connectKept(central)
    case .unknown, .resetting:
      break
    default:
      // iOS says nothing of each link when Bluetooth goes off.
      cancelling.removeAll()
      for connection in Array(connections.values) { connection.dropped("Bluetooth went off") }
    }
  }

  func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
    let restored = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral] ?? []
    for peripheral in restored { peripherals[peripheral.identifier] = peripheral }
  }

  func centralManager(
    _ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any],
    rssi: NSNumber
  ) {
    guard var scan else { return }
    let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name
    let uuids = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? [])
      + (advertisementData[CBAdvertisementDataOverflowServiceUUIDsKey] as? [CBUUID] ?? [])
    guard RadioPolicy.isRadio(serviceUuids: uuids, name: name) else { return }
    peripherals[peripheral.identifier] = peripheral
    scan.found[peripheral.identifier] = FoundRadio(
      address: peripheral.identifier.uuidString, name: name, rssi: RadioPolicy.signal(rssi.intValue))
    self.scan = scan
  }

  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    let id = peripheral.identifier
    cancelling.remove(id)
    if let connection = connections[id] {
      connection.connected()
    } else if !kept.contains(id) {
      central.cancelPeripheralConnection(peripheral)
    }
    // A kept radio back without a link: Rust's next look for it finds it connected.
  }

  func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
    connections[peripheral.identifier]?.dropped(
      "couldn't connect to the radio: \(error?.localizedDescription ?? "no reason given")")
  }

  func centralManager(
    _ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?
  ) {
    let id = peripheral.identifier
    let wasLetGo = cancelling.remove(id) != nil
    if let connection = connections[id] {
      if wasLetGo && !connection.linked {
        // A new link waits for the radio that was let go of a moment ago.
        central.connect(peripheral, options: nil)
        return
      }
      connection.dropped("the link ended: \(error?.localizedDescription ?? "no reason given")")
    }
    // The system connects a kept radio again when it is back, however long that takes, and wakes the app for it.
    if kept.contains(id) && central.state == .poweredOn {
      central.connect(peripheral, options: nil)
    }
  }

  // MARK: Helpers

  /// The central, made on first use with the restore identifier. Making it asks for the permission the first time.
  private func ensureCentral() -> CBCentralManager {
    if let central { return central }
    var options: [String: Any] = [CBCentralManagerOptionShowPowerAlertKey: false]
    #if os(iOS)
      // A Mac (#1045, the same file) neither ends nor relaunches the app for a radio: it has no state to restore.
      options[CBCentralManagerOptionRestoreIdentifierKey] = RadioPolicy.restoreIdentifier
    #endif
    let made = CBCentralManager(delegate: self, queue: queue, options: options)
    central = made
    return made
  }

  /// Runs `then` once Bluetooth can be used, or answers `invoke` with why it can't.
  private func withCentral(_ invoke: Invoke, _ then: @escaping (CBCentralManager) -> Void) {
    queue.async {
      let central = self.ensureCentral()
      let proceed = { (central: CBCentralManager) in
        if let refusal = RadioPolicy.refusal(for: central.state) {
          invoke.reject(refusal.message, code: refusal.code)
        } else {
          then(central)
        }
      }
      guard RadioPolicy.waiting(central.state) else {
        proceed(central)
        return
      }
      let number = self.nextWaiting
      self.nextWaiting += 1
      self.waiting[number] = proceed
      self.queue.asyncAfter(deadline: .now() + RadioPolicy.readyWithin) {
        guard self.waiting.removeValue(forKey: number) != nil else { return }
        invoke.reject("Bluetooth didn't answer", code: RadioPolicy.link)
      }
    }
  }

  /// Connects the kept radios that have no link, without a timeout: the system connects each when it is in range.
  private func connectKept(_ central: CBCentralManager) {
    let missing = kept.filter { connections[$0] == nil && peripherals[$0] == nil }
    for peripheral in central.retrievePeripherals(withIdentifiers: Array(missing)) {
      peripherals[peripheral.identifier] = peripheral
    }
    for id in kept where connections[id] == nil {
      guard let peripheral = peripherals[id], peripheral.state == .disconnected else { continue }
      central.connect(peripheral, options: nil)
    }
  }

  /// Ends the connection to `peripheral`, or the request for one. A kept radio is connected again (didDisconnect).
  private func letGo(_ peripheral: CBPeripheral) {
    guard let central, peripheral.state == .connected || peripheral.state == .connecting else { return }
    cancelling.insert(peripheral.identifier)
    central.cancelPeripheralConnection(peripheral)
  }

  private func ended(_ connection: RadioConnection, letGo: Bool) {
    let id = connection.identifier
    if connections[id] === connection { connections.removeValue(forKey: id) }
    if letGo { self.letGo(connection.peripheral) }
  }

  // MARK: What the app keeps

  private func ids(_ key: String) -> Set<UUID> {
    return Set((defaults.stringArray(forKey: key) ?? []).compactMap(UUID.init(uuidString:)))
  }

  private func store(_ ids: Set<UUID>, _ key: String) {
    defaults.set(ids.map(\.uuidString).sorted(), forKey: key)
  }

  /// The radios the app was linked to: what `bonded` lists, as iOS keeps no list of paired devices for apps.
  private var known: Set<UUID> {
    get { ids(RadioPolicy.knownKey) }
    set { store(newValue, RadioPolicy.knownKey) }
  }

  /// The radios kept linked in the background.
  private var kept: Set<UUID> {
    get { ids(RadioPolicy.keptKey) }
    set { store(newValue, RadioPolicy.keptKey) }
  }

  private func remember(_ id: UUID) {
    known = known.union([id])
  }
}

@_cdecl("init_plugin_radio")
func initPlugin() -> Plugin {
  return RadioPlugin()
}
