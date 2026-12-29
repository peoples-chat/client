// SPDX-License-Identifier: AGPL-3.0-only
//! Debug builds only. `PEOPLES_CHAT_RELAY` names a relay on this machine that replaces all of ours, so that the app can be
//! tried without publishing anything. On computers, account secrets are in files, unless `PEOPLES_CHAT_KEYCHAIN` is 1, and
//! the data folder and keychain service are the debug build's own. See docs/development.md.

use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
};

use marmot_app::MarmotDeployment;
use url::{Host, Url};

use super::{DevelopmentSecrets, RuntimeConfig, SecretStorage, WriteTo, deployment, legacy_id};

const VARIABLE: &str = "PEOPLES_CHAT_RELAY";
const KEYCHAIN_VARIABLE: &str = "PEOPLES_CHAT_KEYCHAIN";

/// Apart from the usual data: an account made with our relays has them in its lists and would publish there, and one made
/// with the local relay would publish on ours in the next ordinary start.
const DIRECTORY: &str = "development-relay";
const KEYCHAIN_SERVICE: &str = "dk.alexandra.peoples.chat.development";

/// A debug build on a computer: its data folder is the app's with this after its name, and its keychain service this.
const DEBUG_SUFFIX: &str = ".debug";
const DEBUG_KEYCHAIN_SERVICE: &str = "dk.alexandra.peoples.chat.debug";

/// What the app opens, and where. The first start after #1041 takes over the data of the old id first.
pub fn opened(app_data: Option<PathBuf>) -> (Option<PathBuf>, RuntimeConfig) {
    let secrets = platform_secrets();
    if let Some(folder) = own_data(app_data.clone(), &secrets, true) {
        legacy_id::take_over_logged(&folder);
    }
    placed(app_data, env::var_os(VARIABLE), secrets, true)
}

/// The same in a folder that is the build's own already, a test's: nothing is moved beside it. In the app only the
/// end-to-end tests' bridge calls it, which no release build has.
pub fn opened_in(folder: PathBuf) -> (Option<PathBuf>, RuntimeConfig) {
    placed(
        Some(folder),
        env::var_os(VARIABLE),
        platform_secrets(),
        false,
    )
}

fn platform_secrets() -> SecretStorage {
    secrets(
        env::consts::OS,
        cfg!(debug_assertions),
        env::var_os(KEYCHAIN_VARIABLE),
    )
}

/// Where a build with these secrets opens, and with what. A debug build on a computer has a data folder and a keychain
/// service of its own, beside the release build's: the two never open each other's accounts, whose keys one keeps in
/// files and the other in the keychain.
fn placed(
    app_data: Option<PathBuf>,
    relay: Option<OsString>,
    secrets: SecretStorage,
    beside: bool,
) -> (Option<PathBuf>, RuntimeConfig) {
    let own = matches!(secrets, SecretStorage::Development(_));
    let app_data = own_data(app_data, &secrets, beside);
    let (app_data, mut config) = chosen(app_data, relay);
    if own && config.deployment.keychain_service == deployment::KEYCHAIN_SERVICE {
        DEBUG_KEYCHAIN_SERVICE.clone_into(&mut config.deployment.keychain_service);
    }
    (app_data, RuntimeConfig { secrets, ..config })
}

/// The data folder of this build, before a local relay's is chosen inside it.
fn own_data(app_data: Option<PathBuf>, secrets: &SecretStorage, beside: bool) -> Option<PathBuf> {
    match app_data {
        Some(folder) if beside && matches!(secrets, SecretStorage::Development(_)) => {
            Some(debug_data(&folder))
        }
        other => other,
    }
}

/// `dk.alexandra.peoples.chat.debug` beside `dk.alexandra.peoples.chat`.
fn debug_data(app_data: &Path) -> PathBuf {
    let mut name = app_data.file_name().unwrap_or_default().to_os_string();
    name.push(DEBUG_SUFFIX);
    app_data.with_file_name(name)
}

/// Where secrets are kept: in files by a debug build on a computer, elsewhere in the keychain. macOS takes every rebuild
/// for another app, and asks for the login password before that may read what an earlier one stored.
fn secrets(os: &str, debug_build: bool, keychain: Option<OsString>) -> SecretStorage {
    if !debug_build || !matches!(os, "macos" | "windows" | "linux") {
        return SecretStorage::Keychain;
    }
    SecretStorage::Development(DevelopmentSecrets::platform(
        if keychain.is_some_and(|value| value == "1") {
            WriteTo::Keychain
        } else {
            WriteTo::Files
        },
    ))
}

fn chosen(app_data: Option<PathBuf>, value: Option<OsString>) -> (Option<PathBuf>, RuntimeConfig) {
    match relay(cfg!(debug_assertions), value) {
        // Going on would contact, and publish on, the relays the developer wanted to leave alone.
        Err(reason) => panic!("{VARIABLE}: {reason}"),
        Ok(None) => (app_data, RuntimeConfig::production()),
        Ok(Some(relay)) => {
            eprintln!("{VARIABLE}: the only relay is {relay}");
            (app_data.as_deref().map(directory), config(relay))
        }
    }
}

fn directory(app_data: &Path) -> PathBuf {
    app_data.join(DIRECTORY)
}

/// The relay a debug build was asked to use. Other builds do not look at the value.
fn relay(debug_build: bool, value: Option<OsString>) -> Result<Option<String>, &'static str> {
    let Some(value) = value.filter(|_| debug_build) else {
        return Ok(None);
    };
    let text = value.to_str().ok_or("not text")?.trim();
    let url = Url::parse(text).map_err(|_| "not an address like ws://127.0.0.1:7777")?;
    if !matches!(url.scheme(), "ws" | "wss") {
        return Err("not a ws:// or wss:// address");
    }
    let local = match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    };
    if !local {
        return Err("not a relay on this machine");
    }
    Ok(Some(text.to_owned()))
}

/// No relay but this one, and no media, group image or profile image server.
fn config(relay: String) -> RuntimeConfig {
    RuntimeConfig {
        deployment: MarmotDeployment {
            discovery_indexer_relays: vec![relay.clone()],
            keychain_service: KEYCHAIN_SERVICE.to_owned(),
            ..MarmotDeployment::neutral()
        },
        relays: vec![relay],
        rendezvous_relays: Vec::new(),
        allow_loopback_relays: true,
        ..RuntimeConfig::production()
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::runtime::deployment;

    const RELAY: &str = "ws://127.0.0.1:7777";

    fn asked(debug_build: bool, value: &str) -> Result<Option<String>, &'static str> {
        relay(debug_build, Some(value.into()))
    }

    #[test]
    fn a_debug_build_takes_a_relay_on_this_machine() {
        for local in [RELAY, "ws://localhost:7777", "ws://[::1]:7777/"] {
            assert_eq!(asked(true, local), Ok(Some(local.to_owned())));
        }
        assert_eq!(
            asked(true, " ws://127.0.0.1 "),
            Ok(Some("ws://127.0.0.1".into()))
        );
        assert_eq!(relay(true, None), Ok(None));
    }

    #[test]
    fn a_release_build_ignores_the_variable_whatever_it_says() {
        for value in [RELAY, "wss://relay.example", "", "nonsense"] {
            assert_eq!(asked(false, value), Ok(None), "{value}");
        }
    }

    /// What the app itself does. With `--release` this is the release build.
    #[test]
    fn only_a_debug_build_opens_with_the_relay_it_was_given() {
        let (app_data, config) = chosen(Some("/data".into()), Some(RELAY.into()));
        if cfg!(debug_assertions) {
            assert_eq!(app_data, Some(PathBuf::from("/data/development-relay")));
            assert_eq!(config.relays, [RELAY]);
            // A link between two development apps contacts no public relay either.
            assert!(config.rendezvous_relays.is_empty());
        } else {
            assert_eq!(app_data, Some(PathBuf::from("/data")));
            assert_eq!(config.relays, deployment::runtime_relays());
            assert_eq!(config.rendezvous_relays, deployment::rendezvous_relays());
            assert!(!config.allow_loopback_relays);
        }
    }

    #[cfg(debug_assertions)]
    #[test]
    #[should_panic(expected = "not a relay on this machine")]
    fn a_debug_build_does_not_start_with_a_public_relay() {
        chosen(None, Some("wss://relay.example".into()));
    }

    #[test]
    fn anything_else_is_refused_and_not_replaced_by_the_public_relays() {
        for value in [
            "",
            "  ",
            "127.0.0.1:7777",
            "http://127.0.0.1:7777",
            "wss://relay.example",
            "ws://127.0.0.1.example",
            "ws://127.0.0.1@relay.example",
            "ws://192.168.1.2:7777",
            "ws://localhost.example",
        ] {
            assert!(asked(true, value).is_err(), "{value}");
        }
    }

    #[test]
    fn nothing_public_is_left() {
        let config = config(RELAY.to_owned());
        assert_eq!(config.relays, [RELAY]);
        assert_eq!(deployment::account_relays(&config.relays), [RELAY]);
        assert_eq!(
            config.deployment,
            MarmotDeployment {
                discovery_indexer_relays: vec![RELAY.to_owned()],
                keychain_service: "dk.alexandra.peoples.chat.development".to_owned(),
                ..MarmotDeployment::neutral()
            }
        );
        let marmot = config.marmot();
        assert!(marmot.allow_loopback_relay_endpoints);
        assert_eq!(marmot.service_endpoints, deployment::service_endpoints());
    }

    /// `None` is the platform keychain alone, as in the released app.
    fn written_to(os: &str, debug_build: bool, keychain: Option<&str>) -> Option<WriteTo> {
        match secrets(os, debug_build, keychain.map(OsString::from)) {
            SecretStorage::Keychain => None,
            SecretStorage::Development(secrets) => Some(secrets.write_to),
            SecretStorage::Custom(_) => panic!("no platform has a store of its own"),
        }
    }

    const VALUES: [Option<&str>; 5] = [None, Some(""), Some("0"), Some("true"), Some("1")];

    #[test]
    fn a_debug_build_on_a_computer_keeps_secrets_in_files_unless_asked_for_the_keychain() {
        for os in ["macos", "windows", "linux"] {
            for value in VALUES {
                let expected = match value {
                    Some("1") => WriteTo::Keychain,
                    _ => WriteTo::Files,
                };
                assert_eq!(
                    written_to(os, true, value),
                    Some(expected),
                    "{os} {value:?}"
                );
            }
        }
    }

    #[test]
    fn a_release_build_and_a_phone_use_the_keychain_whatever_the_variable_says() {
        for value in VALUES {
            for os in ["macos", "windows", "linux", "ios", "android"] {
                assert_eq!(written_to(os, false, value), None, "{os} {value:?}");
            }
            // A simulator is "ios" too, and an emulator "android".
            for os in ["ios", "android"] {
                assert_eq!(written_to(os, true, value), None, "{os} {value:?}");
            }
        }
    }

    /// What the app itself does.
    #[test]
    fn the_app_opens_with_the_choice_of_this_build() {
        let (_, config) = opened(None);
        let development = matches!(&config.secrets, SecretStorage::Development(_));
        assert_eq!(development, ON_A_COMPUTER && cfg!(debug_assertions));
    }

    const APP_DATA: &str = "/Support/dk.alexandra.peoples.chat";

    /// What Tauri calls `desktop`, a name only the app's own crate is built with.
    const ON_A_COMPUTER: bool = !cfg!(any(target_os = "ios", target_os = "android"));

    fn debug_secrets() -> SecretStorage {
        SecretStorage::Development(DevelopmentSecrets::platform(WriteTo::Files))
    }

    #[test]
    fn debug_and_release_builds_choose_different_folders_and_keychain_services() {
        let (release, config) = placed(Some(APP_DATA.into()), None, SecretStorage::Keychain, true);
        assert_eq!(release, Some(PathBuf::from(APP_DATA)));
        assert_eq!(
            config.deployment.keychain_service,
            "dk.alexandra.peoples.chat"
        );
        assert_eq!(config.deployment, deployment::deployment());

        let (debug, config) = placed(Some(APP_DATA.into()), None, debug_secrets(), true);
        assert_eq!(
            debug,
            Some(PathBuf::from("/Support/dk.alexandra.peoples.chat.debug"))
        );
        assert_eq!(
            config.deployment.keychain_service,
            "dk.alexandra.peoples.chat.debug"
        );
        // Only the service differs: the debug build still uses our relays and servers.
        assert_eq!(
            config.deployment,
            MarmotDeployment {
                keychain_service: "dk.alexandra.peoples.chat.debug".to_owned(),
                ..deployment::deployment()
            }
        );
        assert_eq!(config.relays, deployment::runtime_relays());
    }

    /// The local relay's folder stays inside the debug build's, with its own service.
    #[cfg(debug_assertions)]
    #[test]
    fn a_debug_build_keeps_the_local_relay_folder_inside_its_own() {
        let (folder, config) = placed(
            Some(APP_DATA.into()),
            Some(RELAY.into()),
            debug_secrets(),
            true,
        );
        assert_eq!(
            folder,
            Some(PathBuf::from(
                "/Support/dk.alexandra.peoples.chat.debug/development-relay"
            ))
        );
        assert_eq!(
            config.deployment.keychain_service,
            "dk.alexandra.peoples.chat.development"
        );
    }

    #[test]
    fn a_test_folder_is_opened_where_it_is() {
        let (folder, config) = placed(Some("/tmp/e2e".into()), None, debug_secrets(), false);
        assert_eq!(folder, Some(PathBuf::from("/tmp/e2e")));
        assert_eq!(
            config.deployment.keychain_service,
            "dk.alexandra.peoples.chat.debug"
        );
        let (none, _) = placed(None, None, debug_secrets(), true);
        assert_eq!(none, None);
    }

    /// What the app itself does: a debug build on a computer never opens the release build's folder.
    #[test]
    fn the_app_opens_the_folder_of_this_build() {
        let (folder, config) = opened(Some(APP_DATA.into()));
        let ours = ON_A_COMPUTER && cfg!(debug_assertions);
        let expected = if ours {
            "/Support/dk.alexandra.peoples.chat.debug"
        } else {
            APP_DATA
        };
        // Unless a local relay was given to this test run.
        if env::var_os(VARIABLE).is_none() {
            assert_eq!(folder, Some(PathBuf::from(expected)));
        }
        assert_eq!(
            config.deployment.keychain_service != deployment::KEYCHAIN_SERVICE,
            ours
        );
    }

    /// What the app itself does at its first start after #1041: the old id's folder of this build is taken over.
    #[test]
    fn the_app_opens_the_data_of_the_old_id_at_its_first_start() {
        let support = tempfile::tempdir().expect("temporary directory");
        let app_data = support.path().join(deployment::APP_ID);
        let own = own_data(Some(app_data.clone()), &platform_secrets(), true).expect("a folder");
        let old = legacy_id::legacy_folder(&own).join("Marmot");
        fs::create_dir_all(&old).expect("folder");
        fs::write(old.join("shared.sqlite3"), "old").expect("file");

        let (folder, _) = opened(Some(app_data));
        assert_eq!(
            fs::read_to_string(own.join("Marmot/shared.sqlite3")).expect("taken over"),
            "old"
        );
        assert!(!old.exists());
        if env::var_os(VARIABLE).is_none() {
            assert_eq!(folder, Some(own));
        }
    }

    #[test]
    fn its_data_and_secrets_are_apart_from_the_usual_ones() {
        assert_eq!(
            directory(Path::new("/data")),
            Path::new("/data/development-relay")
        );
        assert_ne!(KEYCHAIN_SERVICE, deployment::KEYCHAIN_SERVICE);
    }

    #[test]
    fn without_the_variable_the_app_opens_its_usual_data() {
        let (app_data, config) = chosen(Some("/data".into()), None);
        assert_eq!(app_data, Some(PathBuf::from("/data")));
        assert_eq!(config.relays, deployment::runtime_relays());
        assert_eq!(config.deployment, deployment::deployment());
        assert!(!config.allow_loopback_relays);
    }
}
