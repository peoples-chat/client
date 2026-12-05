# Windows and Linux builds

Each system builds on itself. [desktop-builds.yml](desktop-builds.yml) holds the CI jobs; they are not active, because agents
cannot change `.github/`. The release workflow, [build.yml](build.yml), also builds Linux x86_64 (on Ubuntu 22.04) and
Windows, but does not open what it built; these jobs do.

## What a build makes

| System | Built on | Packages | Needs to run |
| --- | --- | --- | --- |
| Linux x86_64, arm64 | Ubuntu 24.04 of that architecture | `.deb`, `.rpm`, `.AppImage` | glibc 2.39 or newer, a Secret Service (GNOME Keyring, KeePassXC, KWallet) |
| Windows x86_64 | Windows with Visual Studio's C++ tools | `-setup.exe` for the current user, portable zip | Windows 10 or newer, WebView2 (the installer fetches it, the zip does not) |

The `.deb` and `.rpm` use the system's WebKitGTK 4.1; the AppImage carries its own. The settings are in
`src-tauri/tauri.linux.conf.json` and `src-tauri/tauri.windows.conf.json`, the desktop entry and metadata in `packaging/linux/`.

## Building

Linux (Ubuntu 24.04):

```sh
sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libdbus-1-dev clang \
  file xdg-utils xvfb xauth libarchive-tools
npm install && scripts/setup.sh
APPIMAGE_EXTRACT_AND_RUN=1 npm run tauri -- build
node packaging/smoke.ts src-tauri/target/release/bundle/deb/*.deb
```

Windows, in Git Bash, with Node (the version in `.node-version`), rustup, Visual Studio's C++ tools and Strawberry Perl installed:

```sh
export OPENSSL_SRC_PERL='C:\Strawberry\perl\bin\perl.exe'
npm install && scripts/setup.sh
npm run tauri -- build
node packaging/smoke.ts src-tauri/target/release/bundle/nsis/*-setup.exe
```

- **Odin.** `scripts/setup.sh` installs the compiler MDK asks for on both, checked against MDK's pinned checksum.
- **Perl.** SQLCipher's OpenSSL is built from source. Its `Configure` needs a whole perl; Git Bash's own lacks modules.
- **`npm run tauri`, not `npx tauri`.** On Windows `build.runner` is plain cargo, so only `npm run tauri` sets `ODIN`.
- **Line endings.** `.gitattributes` checks out LF on Windows too. Git Bash cannot run a script with CRLF.

## The smoke open

`node packaging/smoke.ts <package>...` unpacks each package into a new folder, then checks that

1. no version control or environment file is in it, and no link leads nowhere;
2. on Linux, the desktop entry is filled in and its program, icon and metadata are there;
3. the app opens, draws its page, answers a command from the page, runs its `marmot-app` runtime in an empty folder, and
   exits within 120 seconds (under `xvfb-run` when there is no display).

The third is the app's own doing: with `PEOPLES_CHAT_SMOKE=<empty folder>` it writes `report.json` there and exits
(`src-tauri/src/smoke.rs`). The runtime then has no relays, keeps secrets in memory and
never touches the user's data. The web view's own folder is isolated on Linux; on Windows it is the app's usual one, so use a test machine.

## Turning the jobs on

1. Copy `desktop-builds.yml` to `.github/workflows/` (and drop its first line). It runs when started by hand.
2. `ubuntu-24.04-arm` must be available to the repository. Otherwise remove that line.
3. Read the first Windows run closely: nothing here has run on Windows (see the gaps).
4. The Node version is the one in `.node-version`. The Linux packages follow `verify-noise.yml`; a test compares them.

## Gaps

| Gap | Why | What would close it |
| --- | --- | --- |
| None of the packages has been built | The factory Mac has no Linux or Windows | The first run of the jobs |
| Windows on ARM | MDK pins no Odin compiler for it, and `scripts/setup.sh` refuses it | A pin in MDK |
| Building for Windows on another system | MDK v0.19.0's `marmot-markdown/build.rs` asks Odin for a library, which only works on Windows. White Noise Linux patches that (`patches/mdk-odin-windows-cross.patch`); later MDK versions have it built in | Moving to a later MDK |
| `marmot-app` on Windows | MDK's CI at v0.19.0 runs one `marmot-app` test there (`root_runtime_lease`), so it compiles and links; the rest of its tests run on Linux only | The jobs' `npm run verify`, and later real use |
| Keys on Linux without a Secret Service | MDK keeps keys in the Secret Service and fails with "Make sure a Secret Service provider is running and unlocked." White Noise Linux has its own vault instead. The packages recommend a keyring; the AppImage cannot | A decision: require one, or a vault of our own |
| Sandboxed packages (Flatpak) | Not built; keys would go through the Secret Service portal, untested | A task of its own |
| The smoke open opens storage without an account | Creating one writes to the keychain, which a runner lacks | The two-client tests |
| Licences of the bundled libraries | The packages hold the app's licence and notice only | A generated list in the release pipeline |
| Signing | Unsigned: Windows SmartScreen warns, the AppImage and `.rpm` carry no signature | Certificates and keys from the account owner |
| Updates | None | The updater task |
