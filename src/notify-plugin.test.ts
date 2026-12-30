// SPDX-License-Identifier: AGPL-3.0-only
// What the halves of the notify plugin (plugins/notify) promise about the app icon's badge. Checked as text, so it runs
// without Xcode and Gradle. The rules of when a count is written are tested in
// core/crates/domain/src/notify/local/badge.rs.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const swift = read("plugins/notify/ios/Sources/NotifyPlugin.swift");
const plugin = read("plugins/notify/android/src/main/java/chat/peoples/notify/NotifyPlugin.kt");
// Posting is the process's (#1090): the plugin and the back end without the page both post through it.
const posting = read("plugins/notify/android/src/main/java/chat/peoples/notify/Posting.kt");
const kotlin = `${plugin}\n${posting}`;
const rust = read("plugins/notify/src/lib.rs");
// The plugin as the core's phone, what the core does with it, and where the app gives it to the core.
const backEnd = read("src-tauri/src/plugins/notify/mod.rs");
const core = read("core/crates/domain/src/notify/local/mod.rs");
const appLaunch = read("src-tauri/src/launch.rs");

/** The body of a Swift method, to the next one. */
function method(name: string): string {
  const start = swift.indexOf(`@objc func ${name}(`);
  return start < 0 ? "" : swift.slice(start, swift.indexOf("\n  @objc func ", start + 1));
}

describe("the app icon's badge", () => {
  const setBadge = method("setBadgeCount");

  it("is set on iOS through the notification center, never below zero", () => {
    expect(setBadge).toContain("max(try invoke.parseArgs(BadgeArgs.self).count, 0)");
    expect(setBadge).toContain("UNUserNotificationCenter.current().setBadgeCount(count)");
    expect(swift).toMatch(/struct BadgeArgs: Decodable \{\s+let count: Int\s+\}/);
  });

  it("is written one at a time, the next after the system took the one before", () => {
    // On the plugin's serial queue, which waits for the system's answer.
    expect(setBadge).toMatch(/queue\.async \{[\s\S]*taken\.wait\(\)[\s\S]*invoke\.resolve\(\)/);
    expect(setBadge).toMatch(/setBadgeCount\(count\) \{ _ in taken\.signal\(\) \}/);
    expect(swift).toMatch(/private let queue = DispatchQueue\(label: "chat\.peoples\.notify\.center", qos: \.userInitiated\)/);
  });

  it("is no error when the system refuses it", () => {
    expect(setBadge).not.toContain("invoke.reject");
  });

  it("is asked of iOS only: Android's launcher marks the icon by the app's notifications", () => {
    expect(rust).toMatch(/#\[cfg\(target_os = "ios"\)\]\s+\{[\s\S]*self\.call\("setBadgeCount", Badge \{ count \}\)\.await/);
    expect(rust).toMatch(/#\[cfg\(not\(target_os = "ios"\)\)\]\s+\{\s+let _ = count;\s+Ok\(\(\)\)/);
    expect(kotlin).not.toContain("setBadgeCount");
  });

  it("is followed from the launch on a phone", () => {
    expect(appLaunch).toMatch(
      /if cfg!\(mobile\) \{[\s\S]*?builder\.notifier\(Arc::new\(crate::plugins::notify::Phone\(app\.notify\(\)\)\)\)/,
    );
    expect(core).toMatch(/pub\(crate\) fn launch\([\s\S]*?executor::spawn\(badge::follow\(/);
    expect(backEnd).toContain("self.0.set_badge_count(count).await.is_ok()");
  });
});

// The rules of the actions are tested in core/crates/domain/src/notify/actions_tests.rs and core/crates/domain/tests/
// notification_actions.rs; these check what the native halves promise.
describe("a message notification's actions", () => {
  const manifest = read("plugins/notify/android/src/main/AndroidManifest.xml");
  const receiver = read("plugins/notify/android/src/main/java/chat/peoples/notify/NotifyActionReceiver.kt");
  const didReceive = swift.slice(swift.indexOf("didReceive response"), swift.indexOf("// MARK: Actions"));

  it("are White Noise's category and actions on iOS: Reply with a text field, then Mark as read, neither opening the app", () => {
    expect(swift).toContain('static let messageCategory = "dm_message_actions"');
    expect(swift).toContain('static let replyAction = "dm_action_reply"');
    expect(swift).toContain('static let markReadAction = "dm_action_mark_read"');
    const register = method("registerActions");
    expect(register).toMatch(/UNTextInputNotificationAction\([\s\S]*identifier: NotificationKeys\.replyAction,[\s\S]*options: \[\]/);
    expect(register).toMatch(/textInputButtonTitle: titles\.send,\s+textInputPlaceholder: titles\.placeholder/);
    expect(register).toMatch(/identifier: NotificationKeys\.markReadAction, title: titles\.markRead, options: \[\]/);
    expect(register).toContain("actions: [reply, markRead]");
  });

  it("are registered by the back end before it listens, so the first notification has them", () => {
    expect(core).toMatch(
      /notifier\.register_actions\(actions::action_titles\(\)\)\.await;\s+(\/\/.*\s+)*notifier\.listen\(heard\)\.await;/,
    );
    expect(backEnd).toMatch(/\.register_actions\(convert::titles_to_native\(titles\)\)\s+\.await;/);
    expect(backEnd).toContain("let _ = self.0.listen(on_event).await;");
  });

  it("hold the system's time on iOS until the back end is done, and complete then", () => {
    expect(didReceive).toMatch(/case NotificationKeys\.replyAction, NotificationKeys\.markReadAction:/);
    expect(didReceive).toContain('"reply" : "markRead"');
    expect(didReceive).toContain("(response as? UNTextInputNotificationResponse)?.userText");
    expect(swift).toMatch(/beginBackgroundTask\(withName: "Notification action"\) \{ \[weak self\] in\s+self\?\.finishAction\(id\)/);
    expect(method("actionDone")).toContain("self.finishAction(id)");
    expect(swift).toMatch(
      /running\.done\(\)\s+if running\.task != \.invalid \{ UIApplication\.shared\.endBackgroundTask\(running\.task\) \}/,
    );
  });

  it("tell the back end on iOS where the app is and how much time is left", () => {
    expect(swift).toContain('context: active ? "foreground" : (wasActive ? "background" : "coldBackgroundLaunch")');
    expect(swift).toContain(
      "(task == .invalid ? 0 : (app.backgroundTimeRemaining.isFinite ? app.backgroundTimeRemaining : nil))",
    );
  });

  it("are offered on Android only by a message's notification with its message, as White Noise's", () => {
    expect(kotlin).toMatch(/if \(!args\.isMessage \|\| args\.route\.messageIdHex\.isNullOrEmpty\(\)\) return/);
    expect(kotlin).toMatch(/RemoteInput\.Builder\(NotificationActions\.TEXT_REPLY\)\.setLabel\(words\.placeholder\)/);
    expect(kotlin).toContain("SEMANTIC_ACTION_REPLY");
    expect(kotlin).toContain("SEMANTIC_ACTION_MARK_AS_READ");
    expect(kotlin.match(/setShowsUserInterface\(false\)/g)).toHaveLength(2);
  });

  it("reach only the app's receiver on Android, with a mutable intent for the reply's text alone", () => {
    expect(manifest).toMatch(/android:name="chat\.peoples\.notify\.NotifyActionReceiver"\s+android:exported="false"/);
    expect(receiver).toMatch(
      /if \(action == REPLY && Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.S\) \{\s+PendingIntent\.FLAG_MUTABLE/,
    );
    expect(receiver).toMatch(/\} else \{\s+PendingIntent\.FLAG_IMMUTABLE/);
    expect(receiver).toContain("plugin.action(kind, route, text, tag, goAsync())");
  });

  it("send the same event from both sides", () => {
    for (const key of ['"type"', '"id"', '"kind"', '"route"', '"text"', '"context"']) {
      expect(kotlin).toContain(`event.put(${key}`);
    }
    expect(swift).toMatch(
      /struct ActionEvent: Encodable \{\s+let type = "action"\s+let id: String\s+let kind: String\s+let route: RouteArgs\s+let text: String\?\s+let context: String\s+let backgroundTimeRemaining: Double\?/,
    );
    expect(rust).toMatch(
      /Action \{\s+id: String,\s+kind: ActionKind,\s+route: Route,[\s\S]*text: Option<String>,\s+context: ActionContext,[\s\S]*background_time_remaining: Option<f64>,/,
    );
  });

  it("take the card away on Android when done, or show it again without the reply's progress", () => {
    expect(kotlin).toMatch(
      /if \(args\.succeeded\) \{\s+NotificationManagerCompat\.from\(context\)\.cancel\(running\.tag, NOTIFICATION_NUMBER\)\s+\} else \{\s+NotificationActions\.restore\(context, running\.tag\)/,
    );
    expect(receiver).toContain("Notification.FLAG_ONLY_ALERT_ONCE");
  });

  it("mark a failure notice on both sides so that no read takes it away", () => {
    expect(swift).toContain(
      "if args.isActionFailure == true { userInfo[NotificationKeys.disposition] = NotificationKeys.actionFailure }",
    );
    expect(kotlin).toContain("if (args.isActionFailure) putString(Keys.DISPOSITION, Keys.ACTION_FAILURE)");
  });
});

// The rules are tested in core/crates/domain/src/notify/local/process_tests.rs and the Kotlin PostingTest.kt.
describe("notifications without the page on Android", () => {
  const jni = read("src-tauri/src/plugins/notify/android.rs");
  const service = read("src-tauri/src/plugins/background/android.rs");

  it("are posted by the plugin and the back end through one Posting of the process", () => {
    expect(plugin).toContain("Posting.show(context, args) { invoke.resolve() }");
    expect(plugin).toContain("Posting.removePending(ids) { invoke.resolve() }");
    expect(plugin).toContain("Posting.titles = args");
    expect(posting).toMatch(/object ProcessNotifications \{[\s\S]*Posting\.show\(context, args\)/);
    expect(read("plugins/notify/android/consumer-rules.pro")).toContain(
      "-keep class chat.peoples.notify.ProcessNotifications { *; }",
    );
  });

  it("are reached from the back end by the class the app's loader finds, and the method's signature", () => {
    expect(jni).toContain('const CLASS: &str = "chat.peoples.notify.ProcessNotifications";');
    expect(jni).toContain('"loadClass",');
    expect(jni).toContain('env.call_static_method(class, "show", SHOW_SIGNATURE, &args)');
  });

  it("are followed from the service's start of the runtime, once for the process", () => {
    // In `prepare_process`, which the service's start and a push's try (#1091) both go through.
    expect(service).toMatch(
      /crate::plugins::notify::android::attach\(env, context\);\s+crate::plugins::notify::process\(\)\.follow_once\(owner\.clone\(\)\);/,
    );
    expect(service).toMatch(/BackgroundNative_startRuntime[\s\S]*?prepare_process\(&mut env, &context, &data_dir\)/);
    expect(read("src-tauri/src/push/wake/android.rs")).toContain("background::android::prepare_process(");
    // The app's core is built with the process's, and follows them unless the service does already.
    expect(read("src-tauri/src/lib.rs")).toContain(".manage(plugins::notify::process())");
    expect(appLaunch).toContain(".local_notifications(crate::plugins::notify::process())");
    expect(core).toContain("notifications.follow_once(runtime);");
  });
});
