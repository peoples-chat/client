# The Android project

Made once with `tauri android init`, and committed because parts of it are ours. Edit it here: there is no template.
A second `tauri android init` is not needed. It keeps the files that exist, and puts back the template files we removed.

| File | What it holds |
| --- | --- |
| `app/src/main/AndroidManifest.xml` | Permissions, backups off, the activity. From White Noise Android |
| `app/src/main/res/xml/` | What backups leave out, the network rules, what may be shared with the camera. The same |
| `app/src/debug/` | Debug builds only: unencrypted traffic to this machine, strict memory checks |
| `app/build.gradle.kts` | SDK and NDK versions. Tauri supplies the app's version |
| `app/src/main/res/mipmap-*` | The launcher icon, put there by `npm run icons` |
| `buildSrc/` | Tauri's: the Gradle task that compiles Rust |

`src/android-project.test.ts` checks the project. A new permission goes there too, with the feature that uses it.

## Building for the emulator

No signing key is needed. Once per machine: `npm install`, `scripts/setup.sh` (Odin),
`rustup target add aarch64-linux-android`, the Android SDK with platform 37, and JDK 17 or later. Then set

- `ANDROID_HOME` to the SDK,
- `NDK_HOME` to `$ANDROID_HOME/ndk/29.0.14206865`, the NDK in `build.gradle.kts`,
- `JAVA_HOME` to the JDK.

```sh
npm run tauri -- android build --ci --debug --apk --target aarch64
```

The APK is `app/build/outputs/apk/universal/debug/app-universal-debug.apk`. It carries the debug key every Android SDK
makes for itself, so an emulator installs it. On an Intel computer the emulator needs `x86_64` in both commands.

MDK compiles Odin for Android with the NDK and with `opt` and `llc` of the Rust toolchain (`llvm-tools`, in
`rust-toolchain.toml`). Gradle calls `npm run tauri`, the script in `package.json`, which sets `ODIN`, `RUST_MIN_STACK` and the
NDK's `ranlib`.

`npm run tauri -- android dev` on an emulator reaches the dev server through `adb reverse`. A server at any other address,
as with `--host`, is refused: `network_security_config.xml` of the debug build allows this machine only.

## Where the data is

MDK's folder is `Marmot` in the app's data directory (`/data/user/0/dk.alexandra.peoples.chat`), not in `files` as in White Noise.
Backup rules call that directory `root`, so the rules must exclude `root`.

`tao` sets `ndk_context`, which the Android keystore needs, when the activity is created. Don't call MarmotKit's
initialiser as well. A process without an activity (a service, a boot receiver) has to do it itself: the background
connection does, and `MainActivity` hands it back to tao first ([plugins/background](../../../plugins/background/README.md)).
