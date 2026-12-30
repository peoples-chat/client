// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/NetworkSecurityConfigTest.kt and
// .../share/AndroidManifestShareTargetTest.kt (what the manifest and its XML files promise); the rest is ours.
// What the committed Android project (src-tauri/gen/android) promises. It is checked as text, so it runs without Gradle.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { identifier } from "../scripts/tauri-config";

const android = "src-tauri/gen/android";
const main = `${android}/app/src/main`;
const debug = `${android}/app/src/debug`;
const read = (path: string) => readFileSync(path, "utf8");
const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
const id = identifier(process.cwd(), "android");
const idPath = id.split(".").join("/");
const gradle = read(`${android}/app/build.gradle.kts`);

function xml(path: string) {
  const document = new DOMParser().parseFromString(read(path), "application/xml");
  expect(document.querySelector("parsererror"), path).toBeNull();
  return document.documentElement;
}

const all = (root: Element, tag: string) => [...root.getElementsByTagName(tag)];
const attribute = (element: Element, name: string) => element.getAttribute(`android:${name}`);
const names = (root: Element, tag: string) => all(root, tag).map((element) => attribute(element, "name"));

/** The one element with this tag. */
function only(root: Element, tag: string) {
  const found = all(root, tag);
  expect([tag, found.length]).toEqual([tag, 1]);
  return found[0]!;
}

const manifest = xml(`${main}/AndroidManifest.xml`);
const application = only(manifest, "application");
const activity = only(manifest, "activity");

const tracked = execFileSync("git", ["ls-files", "-z", "--", android], { encoding: "utf8" }).split("\0").filter(Boolean);

describe("identity", () => {
  it("is the app of tauri.conf.json's id, from tauri.conf.json's minimum system, for White Noise's target", () => {
    expect(gradle).toContain(`applicationId = "${id}"`);
    expect(gradle).toContain(`namespace = "${id}"`);
    // The manifest's .MainActivity is resolved against the namespace.
    expect(read(`${main}/java/${idPath}/MainActivity.kt`).startsWith(`package ${id}\n`)).toBe(true);
    expect(gradle).toContain(`minSdk = ${conf.bundle.android.minSdkVersion}\n`);
    expect(gradle).toContain("targetSdk = 36\n");
    const strings = all(xml(`${main}/res/values/strings.xml`), "string");
    expect(strings.map((string) => string.textContent)).toEqual([`"${conf.productName}"`, `"${conf.productName}"`]);
  });

  it("has Tauri's version, and signs only with a key the release workflow provides", () => {
    expect(gradle).toContain('versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")');
    expect(gradle).toContain('versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()');
    // Every signing value comes from the environment; no key or password is in the project.
    for (const line of gradle.split("\n").filter((line) => /storeFile|storePassword|keyAlias|keyPassword/.test(line))) {
      expect(line).toMatch(/System\.getenv\("ANDROID_KEY(STORE)?_\w+"\)|file\(uploadKeystore\)/);
    }
    expect(gradle).toContain('System.getenv("ANDROID_KEYSTORE_PATH")');
    expect(tracked.filter((file) => /\.(jks|keystore)$|key(store)?\.properties$|google-services\.json$/.test(file))).toEqual([]);
  });

  it("carries no White Noise name", () => {
    // Headers name the source of a file, and may.
    const committed = tracked
      .filter((file) => /\.(xml|kts?|gradle|properties)$/.test(file) && existsSync(file))
      .map((file) => read(file).replace(/<!--[\s\S]*?-->/g, "").replace(/^\/\/.*$/gm, ""));
    expect(committed.length).toBeGreaterThan(10);
    expect(committed.join("\n")).not.toMatch(/white ?noise|dev\.ipf/i);
  });

  it("shows our launcher icon", () => {
    expect(attribute(application, "icon")).toBe("@mipmap/ic_launcher");
    expect(attribute(application, "roundIcon")).toBe("@mipmap/ic_launcher_round");
    const icons = tracked.filter((file) => file.includes("/res/mipmap-"));
    expect(icons).toHaveLength(22);
    for (const icon of icons) {
      const ours = icon.replace(`${main}/res`, "src-tauri/icons/android");
      expect([icon, readFileSync(icon).equals(readFileSync(ours))]).toEqual([icon, true]);
    }
  });

  it("opens on the page's background, light and dark", () => {
    const background = (folder: string) => only(xml(`${main}/res/${folder}/colors.xml`), "color").textContent?.toLowerCase();
    const tokens = [...read("src/styles/tokens.css").matchAll(/--color-bg: (#\w{6});/g)].map(([, colour]) => colour);
    expect([...new Set(tokens)]).toEqual([background("values"), background("values-night")]);
    expect(read(`${main}/res/values/themes.xml`)).toContain(
      '<item name="android:windowBackground">@color/window_background</item>',
    );
  });
});

describe("backups", () => {
  // Android's names for the folders of an app, in both kinds of storage.
  const domains = ["root", "file", "database", "sharedpref", "external"];
  const everything = [...domains, ...domains.filter((domain) => domain !== "external").map((domain) => `device_${domain}`)];
  const excluded = (parent: Element) => {
    expect(all(parent, "include")).toEqual([]);
    return all(parent, "exclude").map((rule) => {
      expect(rule.getAttribute("path")).toBe(".");
      return rule.getAttribute("domain");
    });
  };

  it("are off", () => {
    expect(attribute(application, "allowBackup")).toBe("false");
  });

  it("would leave out every folder on Android 11 and older", () => {
    expect(attribute(application, "fullBackupContent")).toBe("@xml/backup_rules");
    expect(excluded(xml(`${main}/res/xml/backup_rules.xml`))).toEqual(everything);
  });

  it("would leave out every folder on Android 12 and later, also in a transfer to a new device", () => {
    expect(attribute(application, "dataExtractionRules")).toBe("@xml/data_extraction_rules");
    const rules = xml(`${main}/res/xml/data_extraction_rules.xml`);
    for (const way of ["cloud-backup", "device-transfer"]) expect(excluded(only(rules, way))).toEqual(everything);
  });

  it("leave out MDK's folder, which is in the data directory itself", () => {
    // Tauri's PathPlugin.kt answers Context.getDataDir(), Android's "root"; White Noise's folder is in "file".
    expect(read("src-tauri/src/runtime/launch.rs")).toContain("app.path().app_data_dir()");
    expect(read("core/crates/marmot/src/runtime/storage_root.rs")).toContain("app_data.join(MARMOT_DIRECTORY)");
    expect(excluded(xml(`${main}/res/xml/backup_rules.xml`))).toContain("root");
  });
});

describe("permissions", () => {
  it("are those of the planned features, and nothing else", () => {
    expect(names(manifest, "uses-permission")).toEqual(
      [
        "INTERNET",
        "ACCESS_NETWORK_STATE",
        "CAMERA",
        "RECORD_AUDIO",
        "MODIFY_AUDIO_SETTINGS",
        // Sharing a location (#1008), as White Noise's manifest.
        "ACCESS_COARSE_LOCATION",
        "ACCESS_FINE_LOCATION",
        // The attach sheet's recent photos (#1062): shared storage up to Android 12, then pictures and videos, from 14 also
        // only those the user chose.
        "READ_EXTERNAL_STORAGE",
        "READ_MEDIA_IMAGES",
        "READ_MEDIA_VIDEO",
        "READ_MEDIA_VISUAL_USER_SELECTED",
        "POST_NOTIFICATIONS",
        "VIBRATE",
        "FOREGROUND_SERVICE",
        "FOREGROUND_SERVICE_REMOTE_MESSAGING",
        "FOREGROUND_SERVICE_SPECIAL_USE",
        "RECEIVE_BOOT_COMPLETED",
        "WAKE_LOCK",
        // A MeshCore radio over Bluetooth (#1043): BLUETOOTH and BLUETOOTH_ADMIN only up to Android 11, the scan never
        // for the location (src/radio-plugin.test.ts checks those attributes).
        "BLUETOOTH",
        "BLUETOOTH_ADMIN",
        "BLUETOOTH_SCAN",
        "BLUETOOTH_CONNECT",
        "FOREGROUND_SERVICE_CONNECTED_DEVICE",
        // Calls (#1000): a self-managed ConnectionService, its phoneCall and microphone service, the full-screen intent.
        "MANAGE_OWN_CALLS",
        "FOREGROUND_SERVICE_PHONE_CALL",
        "FOREGROUND_SERVICE_MICROPHONE",
        "USE_FULL_SCREEN_INTENT",
      ].map((permission) => `android.permission.${permission}`),
    );
  });

  it("give calls the system's side: a self-managed ConnectionService, a phoneCall service, the proximity lock (#1000)", () => {
    const plugin = read("plugins/call/android/src/main/AndroidManifest.xml");
    expect(plugin).toContain('android:permission="android.permission.BIND_TELECOM_CONNECTION_SERVICE"');
    expect(plugin).toContain('<action android:name="android.telecom.ConnectionService" />');
    expect(plugin).toContain('android:foregroundServiceType="phoneCall|microphone"');
    const registry = read("plugins/call/android/src/main/java/chat/peoples/call/CallRegistry.kt");
    expect(registry).toContain("PhoneAccount.CAPABILITY_SELF_MANAGED");
    expect(registry).toContain("PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK");
    const notifications = read("plugins/call/android/src/main/java/chat/peoples/call/CallNotifications.kt");
    expect(notifications).toContain(".setFullScreenIntent(open, true)");
    expect(notifications).toContain("NotificationCompat.CallStyle.forIncomingCall");
  });

  it("do not keep the app from devices without Bluetooth Low Energy, a camera or a microphone", () => {
    const features = all(manifest, "uses-feature").map((feature) => [attribute(feature, "name"), attribute(feature, "required")]);
    expect(features).toEqual([
      ["android.hardware.bluetooth_le", "false"],
      ["android.hardware.camera", "false"],
      ["android.hardware.microphone", "false"],
    ]);
  });
});

describe("network", () => {
  const config = (folder: string) => xml(`${folder}/res/xml/network_security_config.xml`);
  const hosts = (folder: string) => all(config(folder), "domain").map((domain) => domain.textContent);

  it("is encrypted only, without exceptions", () => {
    expect(attribute(application, "networkSecurityConfig")).toBe("@xml/network_security_config");
    expect(only(config(main), "base-config").getAttribute("cleartextTrafficPermitted")).toBe("false");
    expect(all(config(main), "domain-config")).toEqual([]);
    expect(application.hasAttribute("android:usesCleartextTraffic")).toBe(false);
    expect(gradle).not.toContain("usesCleartextTraffic");
  });

  it("trusts the system's certificates only", () => {
    for (const folder of [main, debug]) {
      for (const tag of ["trust-anchors", "certificates", "debug-overrides"]) {
        expect([folder, tag, all(config(folder), tag).length]).toEqual([folder, tag, 0]);
      }
    }
  });

  it("lets debug builds reach this machine, and nothing else, unencrypted", () => {
    expect(hosts(debug)).toEqual(["localhost", "127.0.0.1", "10.0.2.2"]);
    expect(only(config(debug), "base-config").getAttribute("cleartextTrafficPermitted")).toBe("false");
    for (const domain of all(config(debug), "domain")) expect(domain.getAttribute("includeSubdomains")).toBe("false");
  });

  it("gets no usage metrics from the web view", () => {
    const metadata = all(application, "meta-data").find(
      (element) => attribute(element, "name") === "android.webkit.WebView.MetricsOptOut",
    );
    expect(metadata && attribute(metadata, "value")).toBe("true");
  });
});

describe("components", () => {
  it("are the one activity, and the provider for photos, which others reach only with a grant", () => {
    const components = ["activity", "activity-alias", "service", "receiver", "provider"].flatMap((tag) => all(manifest, tag));
    const exported = components.map((component) => [attribute(component, "name"), attribute(component, "exported")]);
    expect(exported).toEqual([
      [".MainActivity", "true"],
      ["androidx.core.content.FileProvider", "false"],
    ]);
    const paths = [...xml(`${main}/res/xml/file_paths.xml`).children];
    // Only the camera's captures, in the private cache, as White Noise's camera/ (#1094).
    expect(paths.map((path) => [path.tagName, path.getAttribute("path")])).toEqual([["cache-path", "camera/"]]);
  });

  it("let the web view's file field take a photo with the camera (#1012, #1094)", () => {
    // CameraChromeClient asks for CAMERA, then hands ACTION_IMAGE_CAPTURE a file of `<package>.fileprovider` in camera/.
    expect(names(manifest, "uses-permission")).toContain("android.permission.CAMERA");
    const provider = all(manifest, "provider")[0];
    expect(provider && attribute(provider, "authorities")).toBe("${applicationId}.fileprovider");
    expect(provider && attribute(provider, "grantUriPermissions")).toBe("true");
  });

  it("open once, from the launcher and from links, and not on televisions", () => {
    expect(attribute(activity, "launchMode")).toBe("singleTask");
    const [launcher, ...others] = all(activity, "intent-filter");
    expect(names(launcher!, "action")).toEqual(["android.intent.action.MAIN"]);
    expect(names(launcher!, "category")).toEqual(["android.intent.category.LAUNCHER"]);
    // And what other apps share, of any type (plugins/share/README.md).
    const isShare = (filter: Element) => names(filter, "action")[0]?.startsWith("android.intent.action.SEND") ?? false;
    const shares = others.filter(isShare);
    expect(shares.map((share) => names(share, "action"))).toEqual([["android.intent.action.SEND"], ["android.intent.action.SEND_MULTIPLE"]]);
    for (const share of shares) {
      expect(names(share, "category")).toEqual(["android.intent.category.DEFAULT"]);
      expect(all(share, "data").map((data) => attribute(data, "mimeType"))).toEqual(["*/*"]);
    }
    const links = others.filter((filter) => !isShare(filter));
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(names(link, "action")).toEqual(["android.intent.action.VIEW"]);
      expect(names(link, "category")).toEqual(["android.intent.category.DEFAULT", "android.intent.category.BROWSABLE"]);
    }
  });

  it("keep the page when the device turns, folds, or changes theme or language", () => {
    const changes = attribute(activity, "configChanges")!.split("|");
    const whiteNoise = ["orientation", "screenLayout", "screenSize", "smallestScreenSize", "density", "keyboard", "keyboardHidden", "navigation"];
    expect(changes.sort()).toEqual([...whiteNoise, "locale", "uiMode"].sort());
    expect(attribute(activity, "windowSoftInputMode")).toBe("adjustResize");
    expect(attribute(activity, "enableOnBackInvokedCallback")).toBe("true");
  });

  it("have a system back of their own, also when the process outlives the first one (#546)", () => {
    const kotlin = read(`${main}/java/${idPath}/MainActivity.kt`);
    const body = (name: string) => new RegExp(`override fun ${name}\\([^)]*\\) \\{\\n([\\s\\S]*?)\\n  \\}\\n`).exec(kotlin)?.[1] ?? "";
    // Off at the first screen, so that the system leaves the app there.
    expect(kotlin).toContain("private val pageBack = object : OnBackPressedCallback(false)");
    expect(kotlin).toMatch(/override fun handleOnBackPressed\(\) \{\s+page\?\.evaluateJavascript\("history\.back\(\)", null\)\s+\}/);
    expect(body("onWebViewCreate")).toMatch(/page = webView\s+followHistory\(webView\)/);
    expect(body("onWebViewHistoryChanged")).toContain("if (webView === page) followHistory(webView)");
    // Not the web view's own canGoBack(), goBack() and the like: they skip the entries the page adds without a tap.
    expect(kotlin).toContain("val canStepBack = webView.copyBackForwardList().currentIndex > 0");
    expect(kotlin).not.toMatch(/\.(canGoBack|goBack)(OrForward)?\(/);
    // Asked before the callback of Tauri's AppPlugin.
    expect(kotlin).toMatch(/pageBack\.remove\(\)\s+onBackPressedDispatcher\.addCallback\(this, pageBack\)/);
  });

  it("detect memory errors: in the background in the app, at once in debug builds", () => {
    expect(attribute(application, "memtagMode")).toBe("async");
    expect(attribute(only(xml(`${debug}/AndroidManifest.xml`), "application"), "memtagMode")).toBe("sync");
  });
});

describe("build", () => {
  it("compiles Rust with the environment MDK's Odin build needs, from Gradle as well", () => {
    expect(read(`${android}/buildSrc/src/main/java/chat/peoples/app/kotlin/BuildTask.kt`)).toContain('"""npm"""');
    expect(read(`${android}/buildSrc/src/main/java/chat/peoples/app/kotlin/BuildTask.kt`)).toContain('listOf("run", "--", "tauri", ');
    const { tauri } = JSON.parse(read("package.json")).scripts;
    expect(tauri).toMatch(/^node scripts\/with-tools\.ts /);
    const tools = read("scripts/with-tools.ts");
    expect(tools).toContain("env.ODIN = odin");
    expect(tools).toContain("llvm-ranlib");
  });

  it("uses the NDK the release workflow installs, 29", () => {
    const ndk = /ndkVersion = "(.+)"/.exec(gradle)?.[1];
    expect(ndk).toMatch(/^29\./);
    const workflow = read(".github/workflows/build.yml");
    expect([...workflow.matchAll(/ndk[;/](\d[\d.]+)/g)].map(([, version]) => version)).toEqual([ndk, ndk]);
    expect(read(`${android}/README.md`)).toContain(`ndk/${ndk}`);
  });

  it("builds the committed project: nothing replaces it", () => {
    expect(read(".github/workflows/build.yml")).not.toMatch(/android init|rm -rf src-tauri\/gen/);
    const ignored = execFileSync("git", ["ls-files", "-ci", "--exclude-standard", "--", android], { encoding: "utf8" });
    expect(ignored).toBe("");
  });

  it("has every file a checkout needs, and none the build makes", () => {
    expect(tracked).toEqual(
      expect.arrayContaining(
        [
          "gradlew",
          "gradle/wrapper/gradle-wrapper.jar",
          "gradle/wrapper/gradle-wrapper.properties",
          "settings.gradle",
          "build.gradle.kts",
          "gradle.properties",
          "buildSrc/build.gradle.kts",
          "buildSrc/src/main/java/chat/peoples/app/kotlin/RustPlugin.kt",
          "app/proguard-rules.pro",
          "app/src/main/AndroidManifest.xml",
          `app/src/main/java/${idPath}/MainActivity.kt`,
          "app/src/main/res/xml/backup_rules.xml",
          "app/src/main/res/xml/data_extraction_rules.xml",
          "app/src/main/res/xml/file_paths.xml",
          "app/src/main/res/xml/network_security_config.xml",
          "app/src/debug/AndroidManifest.xml",
          "app/src/debug/res/xml/network_security_config.xml",
        ].map((file) => `${android}/${file}`),
      ),
    );
    expect(tracked.filter((file) => /\/(generated|jniLibs|build|\.gradle)\/|\.so$|tauri\.(build|settings)\.gradle|tauri\.properties$|libs\/libwebrtc\.jar$/.test(file))).toEqual([]);
  });

  it("leaves ndk_context to tao, which sets it before the app starts", () => {
    // MarmotAndroid.initialize does this in White Noise. Doing it twice stops the process.
    const kotlin = tracked.filter((file) => file.endsWith(".kt")).map(read).join("\n");
    expect(kotlin).not.toMatch(/initializeNdkContext|MarmotAndroid/);
    expect(kotlin).toContain("class MainActivity : TauriActivity()");
  });
});

describe("Take photo opens the camera (#1094)", () => {
  const capture = read(`${main}/java/${idPath}/CameraCapture.kt`);
  const mainActivity = read(`${main}/java/${idPath}/MainActivity.kt`);
  const unitTest = read(`${android}/app/src/test/java/${idPath}/CameraCaptureTest.kt`);
  const client = capture.slice(capture.indexOf("class CameraChromeClient"));
  const chooser = client.slice(client.indexOf("override fun onShowFileChooser"), client.indexOf("private fun declaresCamera"));

  it("wraps Tauri's chrome client once Tauri has given it to the web view", () => {
    const hook = mainActivity.slice(mainActivity.indexOf("override fun onWebViewCreate(webView: WebView)"));
    expect(hook).toMatch(/webView\.post \{\s+val tauri = webView\.webChromeClient/);
    expect(hook).toContain("webView.webChromeClient = CameraChromeClient(this, tauri)");
    expect(hook).toContain("tauri !is CameraChromeClient");
    // Captures of an earlier page are removed with it.
    expect(hook).toContain("CameraCapture.clear(this)");
  });

  it("leaves everything but capture to Tauri's client: alerts, permissions, the console, the title, the picker", () => {
    // What wry's RustWebChromeClient overrides, each handed on.
    for (const method of [
      "onShowCustomView",
      "onHideCustomView",
      "onPermissionRequest",
      "onJsAlert",
      "onJsConfirm",
      "onJsPrompt",
      "onGeolocationPermissionsShowPrompt",
      "onConsoleMessage",
      "onReceivedTitle",
    ]) {
      expect([method, new RegExp(`override fun ${method}\\([^)]*\\)[^=]*=\\s+tauri\\.${method}\\(`).test(client)]).toEqual([method, true]);
    }
    expect(client).toContain("override fun getDefaultVideoPoster(): Bitmap? = tauri.defaultVideoPoster");
    // A field without `capture` ("Choose photo") gets Tauri's picker.
    expect(chooser).toContain("?: return tauri.onShowFileChooser(webView, filePathCallback, fileChooserParams)");
  });

  it("opens the system camera into a private file, and hands back that file, or nothing when cancelled", () => {
    expect(capture).toContain("Photo(MediaStore.ACTION_IMAGE_CAPTURE");
    expect(capture).toContain("Video(MediaStore.ACTION_VIDEO_CAPTURE");
    expect(chooser).toContain(".putExtra(MediaStore.EXTRA_OUTPUT, output)");
    expect(chooser).toContain("Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION");
    expect(chooser).toMatch(/result\?\.resultCode == Activity\.RESULT_OK && CameraCapture\.readable\(file\)/);
    expect(chooser).toMatch(/filePathCallback\.onReceiveValue\(arrayOf<Uri\?>\(output\)\)\s+\} else \{\s+file\.delete\(\)\s+filePathCallback\.onReceiveValue\(null\)/);
    expect(capture).toContain('File(context.cacheDir, FOLDER)');
    expect(capture).toContain('const val FOLDER = "camera"');
    expect(capture).toContain('"${context.packageName}.fileprovider"');
  });

  it("asks for the camera first, when the manifest declares it, and gives the page nothing when refused", () => {
    expect(chooser).toMatch(
      /if \(declaresCamera\(\) && !cameraGranted\(\)\) \{\s+activity\.requestPermissions\(arrayOf\(Manifest\.permission\.CAMERA\)\)/,
    );
    expect(chooser).toMatch(/if \(granted == true\) \{\s+capture\([^)]*\)\s+\} else \{\s+filePathCallback\.onReceiveValue\(null\)/);
  });

  it("unit-tests the page's own file fields: a photo for profile and chat camera, the picker without capture", async () => {
    const { pickerAccept } = await import("./features/conversation/attach/options");
    const profile = read("src/features/onboarding/ProfilePhotoField.tsx");
    expect(profile).toMatch(/accept="image\/\*"\s+\/\/[^\n]*\s+capture="user"/);
    expect(unitTest).toContain('private val profilePhoto = arrayOf("image/*")');
    const chat = pickerAccept.camera.split(",").map((type) => `"${type}"`).join(", ");
    expect(unitTest).toContain(`private val chatCamera = arrayOf(${chat})`);
    for (const test of ["takePhotoOpensTheCameraForAPhoto", "choosePhotoStillOpensThePicker", "onlyAnOutputWithBytesGoesBackToThePage"]) {
      expect(unitTest).toContain(`fun ${test}()`);
    }
  });
});

describe("calls (#1050)", () => {
  const engine = read(`${main}/java/chat/peoples/calls/CallEngine.kt`);
  // The function Kotlin calls by name is in the app's library; what it does is in the crate pc-calls.
  const shim = read("src-tauri/src/calls/android.rs");
  const rust = read("core/crates/calls/src/android.rs");

  it("starts the call engine in the activity, after Tauri's start, which loads the library and gives tao the context", () => {
    const activity = read(`${main}/java/${idPath}/MainActivity.kt`);
    const create = activity.slice(activity.indexOf("override fun onCreate"));
    expect(create.indexOf("CallEngine.start(this)")).toBeGreaterThan(create.indexOf("super.onCreate(savedInstanceState)"));
    expect(activity).toContain("import chat.peoples.calls.CallEngine\n");
    expect(engine).toContain('System.loadLibrary("peoples_chat_lib")');
  });

  it("calls Rust and is called from Rust by the same names and signatures", () => {
    expect(engine).toMatch(/@JvmStatic\s+private external fun startEngine\(context: Context\): Boolean/);
    expect(shim).toContain('pub extern "system" fn Java_chat_peoples_calls_CallEngine_startEngine<');
    expect(shim).toContain("pc_calls::android::start_engine(");
    expect(rust).toContain("pub fn start_engine(");
    expect(engine).toMatch(/@JvmStatic\s+@Synchronized\s+fun beginCall\(\): Boolean/);
    expect(rust).toContain('Self::call("beginCall", "()Z"');
    expect(engine).toMatch(/@JvmStatic\s+@Synchronized\s+fun endCall\(\)/);
    expect(rust).toContain('Self::call("endCall", "()V"');
  });

  it("holds the communication mode and the audio focus during a call, only with the microphone granted", () => {
    expect(engine).toContain("audio.mode = AudioManager.MODE_IN_COMMUNICATION");
    expect(engine).toContain("AudioAttributes.USAGE_VOICE_COMMUNICATION");
    expect(engine).toContain("audio.abandonAudioFocusRequest(it)");
    expect(engine).toContain("Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED");
    expect(names(manifest, "uses-permission")).toEqual(
      expect.arrayContaining(["android.permission.RECORD_AUDIO", "android.permission.MODIFY_AUDIO_SETTINGS"]),
    );
  });

  it("reads the photo library only for the attach sheet's recent photos, asked once, when the strip is first shown (#1062)", () => {
    const share = read("plugins/share/android/src/main/java/chat/peoples/share/SharePlugin.kt");
    const legacy = [...manifest.getElementsByTagName("uses-permission")].find(
      (element) => element.getAttribute("android:name") === "android.permission.READ_EXTERNAL_STORAGE",
    );
    expect(legacy?.getAttribute("android:maxSdkVersion")).toBe("32");
    // The right permissions for each Android version: from 14 the user may allow only some, and gets that choice.
    expect(share).toContain("sdk >= 34 -> arrayOf(LIBRARY, LIBRARY_SELECTED)");
    expect(share).toContain('sdk >= 34 && granted(LIBRARY_SELECTED) -> "limited"');
    // Asked only from recentMedia, and only the first time; never at launch.
    expect(share.match(/requestPermissionForAliases\(/g)).toHaveLength(1);
    expect(share).toMatch(/fun recentMedia\(invoke: Invoke\)[\s\S]*?!preferences\.getBoolean\(LIBRARY_ASKED, false\)/);
    expect(share).toMatch(/@PermissionCallback\s+fun libraryAnswered\(invoke: Invoke\)/);
  });

  it("asks for the microphone when a call is placed or taken, through the phone plugin", () => {
    const phone = read("plugins/phone/android/src/main/java/chat/peoples/phone/PhonePlugin.kt");
    expect(phone).toContain(
      "@TauriPlugin(permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = MICROPHONE)])",
    );
    expect(phone).toContain('requestPermissionForAlias(MICROPHONE, invoke, "microphoneAnswered")');
    expect(phone).toMatch(/@PermissionCallback\s+fun microphoneAnswered\(invoke: Invoke\)/);
    // The core's commands ask its port, which in the app is the phone plugin.
    const commands = read("core/crates/domain/src/api/calls.rs");
    const asks = "microphone_allows(core.call_screen().ask_microphone().await)?";
    for (const command of ["start_call", "accept_call"]) {
      const body = commands.slice(commands.indexOf(`pub async fn ${command}(`));
      expect(body.indexOf(asks)).toBeGreaterThan(0);
      expect(body.indexOf(asks)).toBeLessThan(body.indexOf(`calls.${command}(`));
    }
    const screen = read("src-tauri/src/plugins/call.rs");
    expect(screen).toContain("self.0.phone().ask_microphone().await.ok()");
    expect(read("src-tauri/src/launch.rs")).toContain(".call_screen(Arc::new(crate::plugins::call::Screen(app.clone())))");
  });

  it("keeps the classes native code reaches by name out of R8's reach in release builds", () => {
    expect(gradle).toContain('include("**/*.pro")');
    const rules = read(`${android}/app/webrtc.pro`);
    for (const kept of ["livekit.org.webrtc.**", "livekit.org.jni_zero.**", "chat.peoples.calls.CallEngine"]) {
      expect(rules).toContain(`-keep class ${kept} { *; }`);
    }
  });

  it("refuses to build without libwebrtc.jar, which would build an app whose every call fails", () => {
    expect(gradle).toContain("implementation(files(webrtcJar))");
    expect(gradle).toMatch(/val jar = webrtcJar\s+doFirst \{\s+if \(!jar\.exists\(\)\) \{\s+throw GradleException\(/);
  });
});
