// SPDX-License-Identifier: AGPL-3.0-only
//! Debug builds only: `PEOPLES_CHAT_RELAY` names a relay on this machine that replaces all of ours, so that the app can be
//! tried without publishing anything. See docs/development.md.

use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
};

use marmot_app::MarmotDeployment;
use url::{Host, Url};

use super::RuntimeConfig;

const VARIABLE: &str = "PEOPLES_CHAT_RELAY";

/// Apart from the usual data: an account made with our relays has them in its lists and would publish there, and one made
/// with the local relay would publish on ours in the next ordinary start.
const DIRECTORY: &str = "development-relay";
const KEYCHAIN_SERVICE: &str = "chat.peoples.app.development";

/// What the app opens, and where.
pub(super) fn opened(app_data: Option<PathBuf>) -> (Option<PathBuf>, RuntimeConfig) {
    chosen(app_data, env::var_os(VARIABLE))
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
        allow_loopback_relays: true,
        ..RuntimeConfig::production()
    }
}

#[cfg(test)]
mod tests {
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
        } else {
            assert_eq!(app_data, Some(PathBuf::from("/data")));
            assert_eq!(config.relays, deployment::runtime_relays());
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
                keychain_service: "chat.peoples.app.development".to_owned(),
                ..MarmotDeployment::neutral()
            }
        );
        let marmot = config.marmot();
        assert!(marmot.allow_loopback_relay_endpoints);
        assert_eq!(marmot.service_endpoints, deployment::service_endpoints());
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
