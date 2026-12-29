// SPDX-License-Identifier: AGPL-3.0-only
// What the native half of the radio plugin (plugins/radio, #1043) promises. Checked as text, so it runs without Gradle or
// a phone: the permissions it asks for, the service that keeps the link, and that Kotlin and Rust agree.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const folder = "plugins/radio/android/src/main/java/chat/peoples/radio";
const kotlin = (name: string) => read(`${folder}/${name}.kt`);
const plugin = kotlin("RadioPlugin");
const policy = kotlin("RadioPolicy");
const connection = kotlin("RadioConnection");
const rust = read("plugins/radio/src/lib.rs");
const ble = read("core/crates/meshcore/src/ble.rs");
const glue = read("src-tauri/src/plugins/radio.rs");
const attribute = (element: Element, name: string) => element.getAttribute(`android:${name}`);
const manifest = new DOMParser().parseFromString(
  read("plugins/radio/android/src/main/AndroidManifest.xml"),
  "application/xml",
).documentElement;
const all = (tag: string) => [...manifest.getElementsByTagName(tag)];
const permission = (name: string) =>
  all("uses-permission").find((element) => attribute(element, "name") === `android.permission.${name}`);

describe("the manifest", () => {
  it("asks for nearby devices from Android 12, the scan never for the location", () => {
    expect(attribute(permission("BLUETOOTH_SCAN")!, "usesPermissionFlags")).toBe("neverForLocation");
    expect(permission("BLUETOOTH_CONNECT")).toBeDefined();
  });

  it("asks older Androids only for what they need, granted at install", () => {
    for (const name of ["BLUETOOTH", "BLUETOOTH_ADMIN"]) {
      expect(attribute(permission(name)!, "maxSdkVersion")).toBe("30");
    }
    // The precise location a scan needs before Android 12 is the app's already (sharing a location).
    expect(permission("ACCESS_FINE_LOCATION")).toBeUndefined();
    expect(read("src-tauri/gen/android/app/src/main/AndroidManifest.xml")).toContain(
      'android:name="android.permission.ACCESS_FINE_LOCATION"',
    );
    expect(policy).toMatch(/fun scanAlias\(sdk: Int\): String = if \(sdk >= NEARBY_DEVICES_SDK\) NEARBY_DEVICES else LOCATION/);
    expect(policy).toContain("const val NEARBY_DEVICES_SDK = 31");
  });

  it("keeps the link in a connectedDevice foreground service that other apps cannot reach", () => {
    const components = ["activity", "service", "receiver", "provider"].flatMap(all);
    expect(components.map((component) => [attribute(component, "name"), attribute(component, "exported")])).toEqual([
      ["chat.peoples.radio.RadioLinkService", "false"],
    ]);
    const [service] = all("service");
    expect(attribute(service!, "foregroundServiceType")).toBe("connectedDevice");
    expect(attribute(service!, "stopWithTask")).toBe("false");
    expect(permission("FOREGROUND_SERVICE_CONNECTED_DEVICE")).toBeDefined();
    expect(kotlin("RadioLinkService")).toContain("FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE");
  });

  it("needs no Bluetooth to install", () => {
    const [feature] = all("uses-feature");
    expect(attribute(feature!, "name")).toBe("android.hardware.bluetooth_le");
    expect(attribute(feature!, "required")).toBe("false");
  });

  it("asks only for what the app's own manifest has", () => {
    const app = read("src-tauri/gen/android/app/src/main/AndroidManifest.xml");
    for (const element of all("uses-permission")) {
      expect(app).toContain(`android:name="${attribute(element, "name")}"`);
    }
  });
});

describe("Kotlin and Rust", () => {
  it("call the same commands", () => {
    const commands = [...plugin.matchAll(/@Command\s+fun (\w+)\(/g)].map(([, name]) => name).sort();
    const called = [...new Set([...rust.matchAll(/(?:call|call::<[^>]+>)\(\s*"(\w+)"/g)].map(([, name]) => name))].sort();
    expect(commands).toEqual(called);
    // Bluetooth's (#1043), then the USB cable's (#1072), which only Android has.
    expect(commands).toEqual([
      "bonded",
      "connect",
      "disconnect",
      "keepLinks",
      "log",
      "scan",
      "usbClose",
      "usbDevices",
      "usbOpen",
      "usbWrite",
      "write",
    ]);
    expect(rust).toMatch(/#\[cfg\(target_os = "android"\)\]\nimpl<R: Runtime> RadioLink<R> \{\n\s+\/\/\/ The USB devices/);
  });

  it("use MeshCore's service and characteristics", () => {
    for (const name of ["SERVICE", "RX", "TX"]) {
      const inKotlin = new RegExp(`val ${name}: UUID = UUID.fromString\\("([0-9a-f-]+)"\\)`).exec(policy)?.[1];
      const rustName = name === "SERVICE" ? "SERVICE_UUID" : `${name}_UUID`;
      const inRust = new RegExp(`pub const ${rustName}: &str = "([0-9a-f-]+)"`).exec(ble)?.[1];
      expect(inKotlin).toBeDefined();
      expect(inKotlin).toBe(inRust);
    }
  });

  it("agree on every refusal's code", () => {
    const codes = [...policy.matchAll(/const val \w+ = "(\w+)"\n/g)]
      .map(([, code]) => code)
      .filter((code) => !["nearbyDevices", "location"].includes(code!));
    expect(codes.sort()).toEqual([
      "bluetoothOff",
      "link",
      "noPermission",
      "notBonded",
      "notConnected",
      "notMeshCore",
      "notSerial",
      "usbRefused",
    ]);
    for (const code of codes.filter((code) => code !== "link")) {
      expect(glue).toContain(`"${code}"`);
    }
  });

  it("send what the link brings as Rust reads it", () => {
    expect(connection).toContain('event.put("type", "notified")');
    expect(connection).toContain('event.put("value", bytes)');
    expect(connection).toContain('event.put("type", "closed")');
    expect(rust).toMatch(/Notified \{ value: Vec<u8> \}/);
    expect(rust).toContain('#[serde(tag = "type", rename_all = "camelCase")]');
  });

  // By USB cable on Android (#1072): USB host and CDC-ACM, with the system's USB dialog.
  it("open a radio on the cable after the USB dialog, set its line, and move its bytes as Rust reads them", () => {
    const usb = kotlin("UsbSerial");
    const feature = all("uses-feature").find((element) => attribute(element, "name") === "android.hardware.usb.host");
    expect(feature && attribute(feature, "required")).toBe("false");
    // The dialog: asked for the device when the app may not use it yet, and the answer read from the system's intent.
    expect(plugin).toContain("manager.hasPermission(device)");
    expect(plugin).toContain("RadioPolicy.showsUsbDialog(args.ask, usbAsked.contains(args.name))");
    expect(usb).toContain("manager.requestPermission(device, intent)");
    expect(usb).toContain("UsbManager.EXTRA_PERMISSION_GRANTED");
    // The line: 115200 baud 8N1, DTR and RTS up, as on a computer's serial port.
    expect(usb).toContain("RadioPolicy.CDC_SET_LINE_CODING");
    expect(usb).toContain("RadioPolicy.CDC_SET_CONTROL_LINE_STATE");
    expect(policy).toContain("const val BAUD_RATE = 115_200");
    expect(read("core/crates/meshcore/src/meshcore.rs")).toContain("const BAUD_RATE: u32 = 115_200;");
    // What the cable brings, as the Bluetooth link sends it; and the end when the cable comes out.
    expect(usb).toContain('event.put("type", "notified")');
    expect(usb).toContain('event.put("type", "closed")');
    expect(usb).toContain("UsbManager.ACTION_USB_DEVICE_DETACHED");
    // An Android phone pairs by both, an iPhone by Bluetooth alone.
    expect(glue).toMatch(/#\[cfg\(target_os = "android"\)\]\n\s+let ports = RadioPortsState\(Some\(Arc::new\(pc_domain::radio::ComputerPorts::new\(\n\s+Arc::new\(pc_domain::radio::cable::CablePorts::new\(/);
    expect(glue).toMatch(/#\[cfg\(target_os = "ios"\)\]\n\s+let ports = RadioPortsState\(Some\(bluetooth\)\);/);
  });

  // The radio log (#498): the link's own steps go to Rust with what the link brings, and every line comes back to logcat.
  it("send the link's steps to the radio log, and write its lines to logcat under PeoplesRadio", () => {
    expect(plugin).toContain('internal const val LOG_TAG = "PeoplesRadio"');
    expect(plugin).toMatch(/fun log\(invoke: Invoke\) \{\n\s+Log\.i\(LOG_TAG, invoke\.parseArgs\(LogArgs::class\.java\)\.line\)/);
    expect(connection).toContain('event.put("type", "step")');
    expect(connection).toContain('event.put("step", text)');
    for (const step of ["bonding: the system asks for the PIN", "bonded", "connected over LE", "MTU $agreed granted", "services found", "notifications on", "the link ended (GATT status $status)"]) {
      expect(connection).toContain(`step("${step}`);
    }
    expect(rust).toMatch(/Step \{ step: String \}/);
    expect(glue).toContain('LinkMessage::Step { step } => log::info!("{step}")');
    expect(glue).toContain("pc_domain::radio::radio_log::set_mirror(");
  });

  it("bond before connecting, so that the system shows its PIN dialog", () => {
    expect(connection).toContain("device.createBond()");
    expect(connection.indexOf("createBond")).toBeLessThan(connection.indexOf("connectGatt(context"));
    expect(connection).toContain("BluetoothDevice.TRANSPORT_LE");
    expect(connection).toContain("requestMtu(wantedMtu)");
  });
});

// The iOS half (#1044), over CoreBluetooth: checked as text too, so it runs without Xcode or an iPhone.
describe("Swift and Rust", () => {
  const swiftFolder = "plugins/radio/ios/Sources";
  const swift = read(`${swiftFolder}/RadioPlugin.swift`);
  const swiftPolicy = read(`${swiftFolder}/RadioPolicy.swift`);
  const swiftConnection = read(`${swiftFolder}/RadioConnection.swift`);

  it("call the same commands as on Android", () => {
    const commands = [...swift.matchAll(/@objc public func (\w+)\(_ invoke: Invoke\)/g)].map(([, name]) => name).sort();
    expect(commands).toEqual(["bonded", "connect", "disconnect", "keepLinks", "log", "scan", "write"]);
    expect(swift).toContain('@_cdecl("init_plugin_radio")');
    expect(rust).toContain("tauri::ios_plugin_binding!(init_plugin_radio);");
    expect(rust).toContain("register_ios_plugin(init_plugin_radio)");
    expect(read("plugins/radio/build.rs")).toContain('.ios_path("ios")');
    // Registered on both phones and on a Mac (#1045), and nowhere else: Windows and Linux pair over USB.
    expect(read("src-tauri/src/lib.rs")).toMatch(
      /#\[cfg\(any\(mobile, target_os = "macos"\)\)\]\n\s+let builder = builder\.plugin\(tauri_plugin_radio::init\(\)\);/,
    );
  });

  it("run on a Mac as they are (#1045): the same sources, the same seven commands through the bridge", () => {
    const pkg = read("plugins/radio/Package.swift");
    expect(pkg).toContain('sources: ["ios/Sources", "macos/Bridge"]');
    expect(pkg).toContain('.linkedFramework("CoreBluetooth")');
    expect(read("plugins/radio/build.rs")).toMatch(/with_package\("tauri-plugin-radio-macos", "\."\)/);
    const bridge = read("plugins/radio/macos/Bridge/RadioBridge.swift");
    const dispatched = [...bridge.matchAll(/case "(\w+)": try plugin\.(\w+)\(invoke\)/g)];
    expect(dispatched.map(([, name, method]) => [name, method === name])).toEqual(
      ["scan", "bonded", "connect", "write", "disconnect", "keepLinks", "log"].map((name) => [name, true]),
    );
    expect(bridge).toContain('@_cdecl("peoples_chat_radio_invoke")');
    expect(read("plugins/radio/src/macos.rs")).toContain("fn peoples_chat_radio_invoke(");
    // The stand-in for Tauri's iOS API writes channels and refusals as Tauri does.
    const tauri = read("plugins/radio/macos/Tauri/Tauri.swift");
    expect(tauri).toContain('let channelPrefix = "__CHANNEL__:"');
    expect(read("plugins/radio/src/macos.rs")).toContain('const CHANNEL: &str = "__CHANNEL__:1";');
    expect(tauri).toContain('var payload = ["message": message]');
  });

  it("use MeshCore's service and characteristics", () => {
    const names = [
      ["service", "SERVICE_UUID"],
      ["rx", "RX_UUID"],
      ["tx", "TX_UUID"],
    ] as const;
    for (const [name, rustName] of names) {
      const inSwift = new RegExp(`static let ${name} = CBUUID\\(string: "([0-9a-f-]+)"\\)`).exec(swiftPolicy)?.[1];
      const inRust = new RegExp(`pub const ${rustName}: &str = "([0-9a-f-]+)"`).exec(ble)?.[1];
      expect(inSwift).toBeDefined();
      expect(inSwift).toBe(inRust);
    }
  });

  it("refuse with the codes Rust knows, those of Android", () => {
    const codes = [...swiftPolicy.matchAll(/static let \w+ = "(\w+)"\n/g)].map(([, code]) => code).sort();
    expect(codes).toEqual(["bluetoothOff", "link", "noPermission", "notBonded", "notConnected", "notMeshCore"]);
    for (const code of codes.filter((code) => code !== "link")) {
      expect(glue).toContain(`"${code}"`);
      expect(policy).toContain(`"${code}"`);
    }
  });

  it("send what the link brings as Rust reads it", () => {
    expect(swiftConnection).toContain('let type = "notified"');
    expect(swiftConnection).toContain("let value: [UInt8]");
    expect(swiftConnection).toContain('let type = "closed"');
    // The answers' fields, as plugins/radio/src/lib.rs reads them.
    expect(swift).toContain("let radios: [FoundRadio]");
    expect(swift).toContain("let devices: [FoundRadio]");
    expect(swift).toContain("let mtu: UInt16");
    expect(swift).toMatch(/struct FoundRadio: Encodable \{\n\s+let address: String\n\s+let name: String\?\n\s+let rssi: Int\?/);
    expect(swift).toMatch(/struct WriteArgs: Decodable \{\n\s+let address: String\n\s+let value: \[UInt8\]/);
  });

  it("send the link's steps to the radio log, and write its lines to the unified log under chat.peoples.radio (#498)", () => {
    expect(swift).toContain('let radioLog = OSLog(subsystem: "chat.peoples.radio", category: "radio")');
    expect(swift).toContain('os_log("%{public}@", log: radioLog, type: .default, line)');
    expect(swiftConnection).toContain('let type = "step"');
    for (const step of ["connected, finding the services", "services found", "notifications on"]) {
      expect(swiftConnection).toContain(`step("${step}`);
    }
  });

  it("pair where iOS shows its PIN dialog: turning the radio's notifications on, a cancelled PIN as notBonded", () => {
    expect(swiftConnection).toContain("peripheral.setNotifyValue(true, for: tx)");
    expect(swiftConnection.indexOf("discoverServices([RadioPolicy.service])")).toBeLessThan(
      swiftConnection.indexOf("setNotifyValue(true"),
    );
    for (const error of ["insufficientAuthentication", "insufficientEncryption", "peerRemovedPairingInformation"]) {
      expect(swiftPolicy).toContain(`.Code.${error}.rawValue`);
    }
    expect(swiftPolicy).toContain("return notBonded");
  });

  it("keep the link in the background and restore it, without asking for Bluetooth at launch", () => {
    // On iOS only: a Mac neither ends nor relaunches the app for a radio (#1045).
    expect(swift).toMatch(
      /#if os\(iOS\)\n(\s*\/\/.*\n)*\s+options\[CBCentralManagerOptionRestoreIdentifierKey\] = RadioPolicy\.restoreIdentifier\n\s+#endif/,
    );
    expect(swift).toContain("willRestoreState");
    expect(swift).toContain("CBManager.authorization == .allowedAlways");
    // A kept radio that drops is connected again by the system, with no timeout.
    expect(swift).toMatch(
      /if kept\.contains\(id\) && central\.state == \.poweredOn \{\n\s+central\.connect\(peripheral, options: nil\)/,
    );
  });
});
