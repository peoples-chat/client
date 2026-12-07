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

  it("reads nothing of what a push carries but the priority it was delivered with", () => {
    const service = kotlin("PushMessagingService");
    expect(service).toMatch(
      /onMessageReceived\(message: RemoteMessage\) \{\s+dispatchWake\(message\.priority, deleted = false\)\s+\}/,
    );
    expect(service).toMatch(/onDeletedMessages\(\) \{\s+dispatchWake\(RemoteMessage\.PRIORITY_UNKNOWN, deleted = true\)\s+\}/);
    expect(service).toMatch(/onNewToken\(token: String\) \{\s+PushEvents\.token\(token\)\s+\}/);
    expect(service).not.toMatch(/message\.(notification|data|originalPriority)/);
    expect(service).toMatch(/runCatching \{ PushWake\.receive\(applicationContext, priority, deleted\) \}/);
  });

  it("logs nothing", () => {
    for (const name of ["PushMessagingService", "PushEvents", "PushPlugin", "Capability", "PushWake", "PushWakeNative", "PushWakeWorker"]) {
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
    const known = ["token", "tokenFailed"];
    const sent = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map(([, name]) => name))].sort();
    expect(sent(kotlin("PushPlugin"), /event\("(\w+)"\)/g)).toEqual(known);
    expect(sent(swift, /"type": "(\w+)"/g)).toEqual(known);
    for (const name of ["Token", "TokenFailed"]) expect(rust).toMatch(new RegExp(`^    ${name}\\b`, "m"));
    // A wake goes to Rust without the page (PushWake), not as an event.
    expect(rust).not.toMatch(/^    Wake\b/m);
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

describe("a push wake on Android", () => {
  const jni = read("src-tauri/src/push/wake/android.rs");
  const pushWake = kotlin("PushWake");
  const service = read("plugins/background/android/src/main/java/chat/peoples/background/ConnectionService.kt");
  const policy = read("plugins/background/android/src/main/java/chat/peoples/background/ConnectionPolicy.kt");

  it("binds the native functions Kotlin declares, in the app's own library", () => {
    const native = kotlin("PushWakeNative");
    const declared = [...native.matchAll(/external fun (\w+)\(/g)].map(([, name]) => name).sort();
    const exported = [...jni.matchAll(/fn Java_chat_peoples_push_PushWakeNative_(\w+)/g)].map(([, name]) => name).sort();
    expect(exported).toEqual(declared);
    expect(declared).toEqual(["attempt", "receive", "schedule", "work"]);
    const library = /\[lib\]\nname = "(\w+)"/.exec(read("src-tauri/Cargo.toml"))?.[1];
    expect(native).toContain(`System.loadLibrary("${library}")`);
  });

  it("calls back only what PushWake has, with the types Rust gives", () => {
    const kotlinTypes: Record<string, string> = { Context: "Landroid/content/Context;", Boolean: "Z", Long: "J", Int: "I" };
    const called = [...jni.matchAll(/"(\w+)",\s+"(\([^"]*\)[ZI])"/g)].map(([, name, signature]) => [name!, signature!]);
    expect(called.map(([name]) => name).sort()).toEqual(["acceptOwner", "enqueue", "queued", "startService"]);
    for (const [name, signature] of called) {
      const declaration = new RegExp(`@JvmStatic\\s+fun ${name}\\(([^)]*)\\):\\s*(\\w+)`).exec(pushWake);
      expect([name, declaration !== null]).toEqual([name, true]);
      const parameters = declaration![1]!
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => part.split(":")[1]!.trim());
      const made = `(${parameters.map((type) => kotlinTypes[type]).join("")})${kotlinTypes[declaration![2]!]}`;
      expect([name, made]).toEqual([name, signature]);
    }
    expect(jni).toContain('const PUSH_WAKE: &str = "chat/peoples/push/PushWake";');
  });

  it("starts the background connection's service once, by its name, with a trigger the service knows", () => {
    const constant = (text: string, name: string) => new RegExp(`const val ${name} = "([^"]+)"`).exec(text)?.[1];
    expect(constant(pushWake, "SERVICE")).toBe("chat.peoples.background.ConnectionService");
    expect(constant(pushWake, "ACTION_START")).toBe(constant(policy, "ACTION_START"));
    expect(constant(pushWake, "EXTRA_START_TRIGGER")).toBe(constant(policy, "EXTRA_START_TRIGGER"));
    expect(constant(pushWake, "TRIGGER_PUSH_WAKE")).toBe(constant(policy, "START_TRIGGER_PUSH_WAKE"));
    // remoteMessaging for a push, as White Noise's foregroundServiceTypeForTrigger.
    expect(policy).toMatch(/StartTrigger\.UserToggle, StartTrigger\.PushWake -> ServiceInfo\.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING/);
  });

  it("holds the processor 30 s for the service's try, and hands what is left to a job", () => {
    expect(policy).toContain("internal const val PUSH_WAKE_LOCK_MS = 10_000L + 5_000L + 15_000L");
    expect(service).toContain("acquire(PUSH_WAKE_LOCK_MS)");
    expect(service).toContain('const val CLASS = "chat.peoples.push.PushWake"');
    const handedOff = [...service.matchAll(/PushWakeHandOff\.call\(\w+, "(\w+)"\)/g)].map(([, name]) => name);
    expect([...new Set(handedOff)].sort()).toEqual(["schedule", "serviceAttempt"]);
    for (const name of ["schedule", "serviceAttempt"]) {
      expect(pushWake).toMatch(new RegExp(`@JvmStatic\\s+fun ${name}\\(context: Context\\): Boolean`));
    }
    expect(read("plugins/background/android/src/main/AndroidManifest.xml")).toContain("android.permission.WAKE_LOCK");
  });

  it("queues White Noise's job: one at a time, with a network, 30 s apart and doubling, expedited only when allowed", () => {
    expect(pushWake).toContain('internal const val WORK_NAME = "push-wake-recovery"');
    expect(pushWake).toContain("ExistingWorkPolicy.APPEND_OR_REPLACE");
    expect(pushWake).toContain("setRequiredNetworkType(NetworkType.CONNECTED)");
    expect(pushWake).toContain("setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_MS, TimeUnit.MILLISECONDS)");
    expect(pushWake).toContain("private const val BACKOFF_MS = 30_000L");
    expect(pushWake).toContain("setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)");
    expect(pushWake).toMatch(/it == WorkInfo\.State\.ENQUEUED \|\| it == WorkInfo\.State\.BLOCKED/);
    expect(read("plugins/push/android/build.gradle.kts")).toContain('implementation("androidx.work:work-runtime:2.12.0")');
    expect(kotlin("PushWakeWorker")).toMatch(/0 -> Result\.success\(\)\s+else -> Result\.retry\(\)/);
  });

  it("keeps the classes Rust and the service find by name", () => {
    const rules = read("plugins/push/android/consumer-rules.pro");
    expect(rules).toContain("-keep class chat.peoples.push.PushWakeNative { *; }");
    expect(rules).toContain("-keep class chat.peoples.push.PushWake { *; }");
  });
});
