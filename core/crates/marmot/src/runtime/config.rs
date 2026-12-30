// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/MarmotClient.swift
//! What a runtime is opened with.

use std::sync::Arc;

use marmot_account::AccountSecretStore;
use marmot_app::{AttachmentAcquisitionMode, CursorPersistence, MarmotAppConfig, MarmotDeployment};

use super::{DevelopmentSecrets, deployment};

/// Where account secrets are kept.
#[derive(Clone)]
pub enum SecretStorage {
    /// The platform keychain, under the deployment's service name.
    Keychain,
    /// Files, for debug builds on computers. `development.rs` chooses it, and nothing else does.
    Development(DevelopmentSecrets),
    /// A store the host supplies. Tests use `testing::MemorySecretStore`.
    Custom(Arc<dyn AccountSecretStore>),
}

#[derive(Clone)]
pub struct RuntimeConfig {
    pub relays: Vec<String>,
    /// Relays known to carry a handover's ephemeral events (device linking), which the runtime's may refuse. Empty
    /// where the app must contact no relay but its own (development and tests).
    pub rendezvous_relays: Vec<String>,
    pub deployment: MarmotDeployment,
    pub secrets: SecretStorage,
    /// `Frozen` is for short background passes: they must not move the durable cursor past events they had no time to
    /// receive.
    pub cursor: CursorPersistence,
    /// Lets tests use a relay, and a server for media, on this machine.
    pub allow_loopback_relays: bool,
}

impl RuntimeConfig {
    /// The configuration of the released app.
    pub fn production() -> Self {
        Self {
            relays: deployment::runtime_relays(),
            rendezvous_relays: deployment::rendezvous_relays(),
            deployment: deployment::deployment(),
            secrets: SecretStorage::Keychain,
            cursor: CursorPersistence::Advance,
            allow_loopback_relays: false,
        }
    }

    pub(super) fn marmot(&self) -> MarmotAppConfig {
        let mut config = MarmotAppConfig::default()
            .with_deployment(self.deployment.clone())
            .with_service_endpoints(deployment::service_endpoints())
            .with_cursor_persistence(self.cursor)
            .with_key_package_client_name(Some(deployment::CLIENT_NAME.to_owned()))
            .with_device_platform(Some(deployment::DEVICE_PLATFORM.to_owned()))
            .with_attachment_acquisition_mode(AttachmentAcquisitionMode::HostManaged)
            .with_allow_loopback_relay_endpoints(self.allow_loopback_relays)
            .with_allow_loopback_blob_endpoints(self.allow_loopback_relays);
        config.usage_diagnostics_silent = true;
        config
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_opens_as_the_white_noise_apps_do_with_our_deployment() {
        let config = RuntimeConfig::production().marmot();
        assert_eq!(
            config.attachment_acquisition_mode,
            AttachmentAcquisitionMode::HostManaged
        );
        assert_eq!(config.cursor_persistence, CursorPersistence::Advance);
        assert_eq!(
            config.key_package_client_name.as_deref(),
            Some("peoples.chat")
        );
        assert_eq!(
            config.device_platform.as_deref(),
            Some(deployment::DEVICE_PLATFORM)
        );
        assert_eq!(config.deployment, deployment::deployment());
        assert!(config.device_groups);
        assert!(config.supported_ciphersuites.contains(&0x0020));
    }

    #[test]
    fn production_contacts_public_relays_only_and_exports_nothing() {
        let config = RuntimeConfig::production().marmot();
        assert!(!config.allow_loopback_relay_endpoints);
        assert!(!config.allow_loopback_blob_endpoints);
        assert!(config.usage_diagnostics_silent);
        assert_eq!(config.service_endpoints, deployment::service_endpoints());
        assert_eq!(config.moderation_report_config, None);
    }
}
