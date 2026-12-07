# The iOS project

`project.yml` is the source. `peoples-chat.xcodeproj`, `Info.plist` and the entitlements are made from it and committed,
so a checkout builds without XcodeGen. Don't edit those three by hand: a test compares them with
`project.yml`.

| File | What it holds |
| --- | --- |
| `project.yml` | Target, Info.plist keys, entitlements, the build phase that compiles Rust |
| `Config/Shared.xcconfig` | Names used by both: display name, App Group, keychain group |
| `peoples-chat_iOS/InfoPlist.xcstrings` | The permission texts, English first. Keep them equal to those in `project.yml`; a test checks it |
| `Assets.xcassets` | The launcher icon, put there by `npm run icons` |

## Changing the project

From the repository root: edit `project.yml`, run `npm run tauri -- ios init --ci`, then `npm run icons`, because the first
command puts Tauri's icon back. Build once before committing: the build quotes a name in `project.pbxproj`, and the file
then stays as it is. `tauri.conf.json` names `project.yml` as Tauri's template; Tauri resolves that path from the
folder the command runs in. Tauri reads it as a Handlebars template, so it can't contain double braces.

`project.yml` and `Info.plist` have the version too, twice each. `npm run version -- X.Y.Z` sets it in both, so the
commands above are not needed for a version change.

## Building for the simulator

No signing key or team is needed. Once per machine: `npm install`, `scripts/setup.sh` (Odin) and
`rustup target add aarch64-apple-ios-sim`.

```sh
npm run tauri -- ios build --debug --target aarch64-sim --ci
xcrun simctl boot "iPhone 17"
xcrun simctl install booted "src-tauri/gen/apple/build/arm64-sim/peoples.chat.app"
xcrun simctl launch booted dk.alexandra.peoples.chat
```

The build phase calls `npm run tauri`, the script in `package.json`, which sets `ODIN` and `RUST_MIN_STACK` for MDK's build.

## Entitlements

`group.dk.alexandra.peoples.chat` and the keychain group `<prefix>dk.alexandra.peoples.chat` are placeholders: Apple has neither on record yet.
The simulator accepts them as they are. A build for a phone needs a team that has registered the App Group.

`aps-environment` is `development` in the debug configuration and `production` in the release one (`APS_ENVIRONMENT` in
`Config/Shared.xcconfig`), as in White Noise. It is in every build; only a build with the feature `push` asks for a token
([docs/push.md](../../../docs/push.md#builds-with-push)). A build for a phone needs an app id with the push capability.

The app finds its shared folder through the `AppGroupIdentifier` key of its Info.plist, as White Noise does.

## The notification extension

`NotificationService/` is the target `NotificationService` (#1092): the app extension that turns a push into a readable
notification, embedded in the app's `PlugIns` folder ([docs/notifications.md](../../../docs/notifications.md#the-notification-extension-1092)).
Only a build with push has it. `project.push.yml` is `project.yml` with the extension added; the committed project is the
default one, without it. A build with push generates the other first
([docs/push.md](../../../docs/push.md#builds-with-push)):

```sh
npm run tauri -- ios init --ci --config src-tauri/tauri.ios-push.conf.json   # writes project.push.yml over project.yml too
npm run tauri -- ios build --debug --target aarch64-sim --ci --features push
npm run tauri -- ios init --ci                                                # back to the default project
```

`npm run tauri` refuses an iOS build whose project does not fit its features (`scripts/ios-push.ts`). A change to the
app's target goes into both files; a test checks that they differ only by the extension.

Its Info.plist and entitlements are made from `project.push.yml` like the app's; its entitlements are the App Group and
the keychain group, under the same names. It links the same `libapp.a`, so in that project Tauri's "Build Rust Code" step
is in the extension's target, which Xcode builds before the app. `NotificationServiceTests/` holds its Swift test and the
payload for `xcrun simctl push`; it is not part of the project.

A signed build with push needs a second app id, `dk.alexandra.peoples.chat.NotificationService`, with the App Group, and
a provisioning profile for it beside the app's.
