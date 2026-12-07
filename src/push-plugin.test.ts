// SPDX-License-Identifier: AGPL-3.0-only
// What the native halves of the push plugin (plugins/push) promise. Checked as text, so it runs without Xcode and Gradle.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const kotlin = (name: string) => read(`plugins/push/android/src/main/java/chat/peoples/push/${name}.kt`);
const swift = read("plugins/push/ios/Sources/PushPlugin.swift");
const callbacks = read("plugins/push/ios/Sources/RemoteNotificationCallbacks.swift");
const rust = read("plugins/push/src/lib.rs");
const attribute = (element: Element, name: string) => element.getAttribute(`android:${name}`);

const manifest = new DOMParser().parseFromString(
  read("plugins/push/android/src/main/AndroidManifest.xml"),
  "application/xml",
).documentElement;

describe("on Android", () => {
  it("asks for no token when the process starts", () => {
    const metadata = [...manifest.getElementsByTagName("meta-data")];
    const autoInit = metadata.find((element) => attribute(element, "name") === "firebase_messaging_auto_init_enabled");
    expect(autoInit && attribute(autoInit, "value")).toBe("false");
  });

  it("has one component, which other apps cannot reach", () => {
    const components = ["activity", "service", "receiver", "provider"].flatMap((tag) => [...manifest.getElementsByTagName(tag)]);
    expect(components.map((component) => [attribute(component, "name"), attribute(component, "exported")])).toEqual([
      ["chat.peoples.push.PushMessagingService", "false"],
    ]);
    const permissions = [...manifest.getElementsByTagName("uses-permission")].map((element) => attribute(element, "name"));
    expect(permissions).toEqual(["android.permission.POST_NOTIFICATIONS"]);
  });

  it("reads nothing of what a push carries", () => {
    const service = kotlin("PushMessagingService");
    expect(service).toMatch(/onMessageReceived\(message: RemoteMessage\) \{\s+PushEvents\.wake\(\)\s+\}/);
    expect(service).toMatch(/onDeletedMessages\(\) \{\s+PushEvents\.wake\(\)\s+\}/);
    expect(service).toMatch(/onNewToken\(token: String\) \{\s+PushEvents\.token\(token\)\s+\}/);
    expect(service).not.toMatch(/message\.(notification|data)/);
  });

  it("logs nothing", () => {
    for (const name of ["PushMessagingService", "PushEvents", "PushPlugin", "Capability"]) {
      expect([name, /Log\.|Logger|println/.test(kotlin(name))]).toEqual([name, false]);
    }
  });

  it("builds without Firebase credentials, and commits none", () => {
    expect(read("src-tauri/gen/android/app/build.gradle.kts")).toMatch(
      /if \(file\("google-services\.json"\)\.exists\(\)\) \{\s+apply\(plugin = "com\.google\.gms\.google-services"\)\s+\}/,
    );
    const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" });
    expect(tracked).not.toMatch(/google-services\.json|GoogleService-Info|\.p8$/m);
  });
});

describe("on iOS", () => {
  it("adds both callbacks to the app's delegate, and sends the token as hex", () => {
    expect(callbacks).toContain("didRegisterForRemoteNotificationsWithDeviceToken");
    expect(callbacks).toContain("didFailToRegisterForRemoteNotificationsWithError");
    expect(swift).toContain('String(format: "%02x", $0)');
  });

  it("never sets or replaces the app's delegate, which UIKit lets go of when it is set again", () => {
    const code = (swift + callbacks).replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/\.delegate\s*=|setDelegate|object_setClass|class_replaceMethod/);
    expect(code).not.toMatch(/UIApplication\.shared\.delegate/);
  });

  it("adds the callbacks when Tauri creates the plugin, before UIKit makes the delegate", () => {
    expect(swift).toMatch(/func initPlugin\(\) -> Plugin \{[^}]*RemoteNotificationCallbacks\.add\(\)[^}]*return PushPlugin\(\)/);
    expect(callbacks).toContain('static let delegateClassName = "AppDelegate"');
    expect(callbacks).toMatch(/class_addMethod\(type, selector/);
    // Tauri runs a plugin's setup in `Builder::build`, which registers the Swift plugin at once when there is no webview yet.
    expect(rust).toMatch(/\.setup\(\|app, _api\| \{[\s\S]*register_ios_plugin\(init_plugin_push\)/);
  });

  it("finds tao's delegate class by its name, declared before tao calls UIApplicationMain", () => {
    const metadata = JSON.parse(
      execFileSync(
        "cargo",
        ["metadata", "--manifest-path", "src-tauri/Cargo.toml", "--locked", "--format-version", "1", "--filter-platform", "aarch64-apple-ios"],
        { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
      ),
    ) as { packages: { name: string; manifest_path: string }[] };
    const tao = metadata.packages.find((entry) => entry.name === "tao");
    expect(tao).toBeDefined();
    const ios = (name: string) => read(tao!.manifest_path.replace(/Cargo\.toml$/, `src/platform_impl/ios/${name}`));
    expect(ios("view.rs")).toMatch(/ClassDecl::new\(\s*CStr::from_bytes_with_nul\(b"AppDelegate\\0"\)/);
    const eventLoop = ios("event_loop.rs");
    expect(eventLoop).toMatch(/UIApplicationMain\([^;]*"AppDelegate"/);
    // The class is declared in `EventLoop::new`, which Tauri calls before it sets plugins up; UIKit makes the delegate later.
    const created = eventLoop.indexOf("create_delegate_class()");
    expect(created).toBeGreaterThan(-1);
    expect(created).toBeLessThan(eventLoop.indexOf("UIApplicationMain("));
  });

  it("asks for alerts, badges and sounds, as White Noise does", () => {
    expect(swift).toContain("requestAuthorization(options: [.alert, .badge, .sound])");
  });

  it("logs nothing, and drops the text of the system's errors", () => {
    expect(swift + callbacks).not.toMatch(/print\(|NSLog|os_log|Logger|localizedDescription/);
  });
});

describe("both", () => {
  it("answer the commands Rust calls, and no others", () => {
    const called = [...rust.matchAll(/\.call(?:::<\w+>)?\(\s*"(\w+)"/g)].map(([, name]) => name).sort();
    expect(called).toEqual(["listen", "register", "requestPermission", "setAutoInit", "status"]);
    const onAndroid = [...kotlin("PushPlugin").matchAll(/@Command\s+fun (\w+)/g)].map(([, name]) => name).sort();
    const onIos = [...swift.matchAll(/@objc func (\w+)\(_ invoke/g)].map(([, name]) => name).sort();
    expect(onAndroid).toEqual(called);
    expect(onIos).toEqual(called);
  });

  it("send the events Rust knows", () => {
    const known = ["token", "tokenFailed", "wake"];
    const sent = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map(([, name]) => name))].sort();
    expect(sent(kotlin("PushPlugin"), /event\("(\w+)"\)/g)).toEqual(known);
    expect(sent(swift, /"type": "(\w+)"/g)).toEqual(["token", "tokenFailed"]);
    for (const name of ["Token", "TokenFailed", "Wake"]) expect(rust).toMatch(new RegExp(`^    ${name}\\b`, "m"));
  });

  it("are not in the app unless the feature `push` is on", () => {
    const tree = (...options: string[]) =>
      execFileSync(
        "cargo",
        // What a build links and runs; what only tests link is not in the app.
        ["tree", "--manifest-path", "src-tauri/Cargo.toml", "--locked", "--edges", "normal,build", "--target", "all", "--prefix", "none", ...options],
        { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      );
    const byDefault = tree();
    expect(byDefault).toMatch(/^tauri v/m);
    expect(byDefault).not.toMatch(/tauri-plugin-push|tauri_plugin_push/);
    expect(tree("--features", "push")).toMatch(/^tauri-plugin-push v/m);
  });

  it("are not named by the generated projects", () => {
    const projects = execFileSync("git", ["grep", "-lE", "plugins/push|tauri-plugin-push|chat\\.peoples\\.push", "--", "src-tauri/gen"], {
      encoding: "utf8",
    });
    // A comment about Firebase's optional credentials.
    expect(projects.trim().split("\n")).toEqual(["src-tauri/gen/android/app/build.gradle.kts"]);
  });

  it("are out of the page's reach", () => {
    expect(read("plugins/push/build.rs")).toContain("const COMMANDS: &[&str] = &[];");
    expect(read("src-tauri/capabilities/main.json")).not.toContain("push");
  });
});
