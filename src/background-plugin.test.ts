// SPDX-License-Identifier: AGPL-3.0-only
// What the native half of the background plugin (plugins/background) promises. Checked as text, so it runs without Gradle.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const folder = "plugins/background/android/src/main/java/chat/peoples/background";
const kotlin = (name: string) => read(`${folder}/${name}.kt`);
const rust = read("plugins/background/src/lib.rs");
const jni = read("src-tauri/src/plugins/background/android.rs");
const attribute = (element: Element, name: string) => element.getAttribute(`android:${name}`);
const manifest = new DOMParser().parseFromString(
  read("plugins/background/android/src/main/AndroidManifest.xml"),
  "application/xml",
).documentElement;
const all = (tag: string) => [...manifest.getElementsByTagName(tag)];

describe("the manifest", () => {
  it("has a service and a receiver, which other apps cannot reach", () => {
    const components = ["activity", "service", "receiver", "provider"].flatMap(all);
    expect(components.map((component) => [attribute(component, "name"), attribute(component, "exported")])).toEqual([
      ["chat.peoples.background.ConnectionService", "false"],
      ["chat.peoples.background.BootReceiver", "false"],
    ]);
  });

  it("keeps the service when the app is swiped away, as remoteMessaging and, after a restart, specialUse", () => {
    const [service] = all("service");
    expect(attribute(service!, "stopWithTask")).toBe("false");
    expect(attribute(service!, "foregroundServiceType")).toBe("remoteMessaging|specialUse");
    const [property] = all("property");
    expect(attribute(property!, "name")).toBe("android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE");
  });

  it("starts again after a restart of the phone and an update of the app, as White Noise does", () => {
    expect(all("action").map((action) => attribute(action, "name"))).toEqual([
      "android.intent.action.BOOT_COMPLETED",
      "android.intent.action.MY_PACKAGE_REPLACED",
    ]);
  });

  it("asks only for what the app's own manifest has", () => {
    const app = read("src-tauri/gen/android/app/src/main/AndroidManifest.xml");
    for (const permission of all("uses-permission").map((element) => attribute(element, "name"))) {
      expect(app).toContain(`android:name="${permission}"`);
    }
  });
});

describe("the native functions", () => {
  it("are the ones Kotlin declares, under its class", () => {
    const declared = [...kotlin("BackgroundNative").matchAll(/external fun (\w+)\(/g)].map(([, name]) => name).sort();
    const exported = [...jni.matchAll(/fn Java_chat_peoples_background_BackgroundNative_(\w+)/g)].map(([, name]) => name).sort();
    expect(exported).toEqual(declared);
    expect(declared).toContain("handOverContext");
  });

  it("load the app's own library", () => {
    const cargo = read("src-tauri/Cargo.toml");
    const library = /\[lib\]\nname = "(\w+)"/.exec(cargo)?.[1];
    expect(kotlin("BackgroundNative")).toContain(`System.loadLibrary("${library}")`);
  });

  it("are given the context before Tao gives it, in the activity", () => {
    const activity = read("src-tauri/gen/android/app/src/main/java/dk/alexandra/peoples/chat/MainActivity.kt");
    const handOver = activity.indexOf("BackgroundNative.handOverContext()");
    expect(handOver).toBeGreaterThan(-1);
    expect(handOver).toBeLessThan(activity.indexOf("super.onCreate("));
  });

  it("send the network's bits Rust reads", () => {
    const bits = Object.fromEntries(
      [...kotlin("NetworkMonitor").matchAll(/const val (\w+) = (\d+)/g)].map(([, name, value]) => [name, Number(value)]),
    );
    expect(bits).toEqual({ INTERNET: 1, VALIDATED: 2, NOT_VPN: 4, WIFI: 8, CELLULAR: 16, NOT_METERED: 32 });
    const network = read("core/crates/domain/src/notify/background/network.rs");
    for (const [name, value] of Object.entries(bits)) {
      expect([name, network]).toEqual([name, expect.stringMatching(new RegExp(`${name.toLowerCase()}: has\\(${value}\\)`))]);
    }
  });
});

describe("the plugin", () => {
  it("answers the commands Rust calls, and no others", () => {
    const called = [...rust.matchAll(/\.call(?:::<\w+>)?\(\s*"(\w+)"/g)].map(([, name]) => name).sort();
    expect(called).toEqual(["listen", "setEnabled", "status"]);
    const onAndroid = [...kotlin("BackgroundPlugin").matchAll(/@Command\s+fun (\w+)/g)].map(([, name]) => name).sort();
    expect(onAndroid).toEqual(called);
  });

  it("sends the events Rust knows", () => {
    const sent = [
      ...new Set([...kotlin("ConnectionService").matchAll(/BackgroundEvents\.send\("(\w+)"\)/g)].map(([, name]) => name)),
    ].sort();
    expect(sent).toEqual(["exhausted", "startRejected"]);
    for (const name of ["StartRejected", "Exhausted"]) expect(rust).toMatch(new RegExp(`^    ${name},`, "m"));
  });

  it("logs nothing", () => {
    for (const file of readdirSync(folder)) {
      expect([file, /Log\.|Logger|println/.test(read(`${folder}/${file}`))]).toEqual([file, false]);
    }
  });

  it("is out of the page's reach", () => {
    expect(read("plugins/background/build.rs")).toContain("const COMMANDS: &[&str] = &[];");
    expect(read("src-tauri/capabilities/main.json")).not.toContain("background");
  });

  it("carries no White Noise name in what Android shows", () => {
    const strings = read("plugins/background/android/src/main/res/values/strings.xml").replace(/<!--[\s\S]*?-->/g, "");
    expect(strings).not.toMatch(/white ?noise/i);
    expect(strings).toContain("peoples.chat is connected");
  });
});
