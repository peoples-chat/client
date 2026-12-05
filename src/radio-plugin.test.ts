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
const ble = read("src-tauri/src/radio/ble.rs");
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
    expect(commands).toEqual(["bonded", "connect", "disconnect", "keepLinks", "scan", "write"]);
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
    expect(codes.sort()).toEqual(["bluetoothOff", "link", "noPermission", "notBonded", "notConnected", "notMeshCore"]);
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

  it("bond before connecting, so that the system shows its PIN dialog", () => {
    expect(connection).toContain("device.createBond()");
    expect(connection.indexOf("createBond")).toBeLessThan(connection.indexOf("connectGatt(context"));
    expect(connection).toContain("BluetoothDevice.TRANSPORT_LE");
    expect(connection).toContain("requestMtu(wantedMtu)");
  });
});
