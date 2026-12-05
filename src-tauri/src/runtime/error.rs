// SPDX-License-Identifier: AGPL-3.0-only
// Translated from mdk/crates/marmot-uniffi/src/errors.rs, whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift and
// whitenoise-ios/Shared/MarmotRuntimeOwnership.swift
//! Why the runtime is not available. An error carries a code only: MDK's own text can hold paths and account ids.

use cgka_traits::{EngineError, StorageError};
use marmot_account::AccountHomeError;
use marmot_app::AppError;
use serde::{Deserialize, Serialize};
use specta::Type;

/// Names shared with MarmotKit's errors mean what they mean there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeErrorCode {
    /// Another process or runtime owns the storage root.
    RuntimeBusy,
    /// The root stayed owned for the whole retry window.
    RuntimeOwnershipContention,
    /// The runtime is starting, suspended or closed.
    RuntimeUnavailable,
    /// The runtime is shutting down.
    RuntimeStopping,
    AccountSessionBusy,
    AccountWorkerBusy,
    /// The platform keychain is locked or missing.
    KeystoreUnavailable,
    /// An account's private key is not on this device. The start signs such an account out, so this is left for a key
    /// MDK needs before it gets to the accounts: an interrupted sign-up's.
    SecretNotFound,
    StorageBusy,
    StorageClosed,
    StorageFull,
    /// The storage root cannot be found or created, or is not a directory.
    StorageRootUnavailable,
    Io,
    /// Anything else.
    Runtime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[error("runtime error: {code:?}")]
pub struct RuntimeError {
    pub code: RuntimeErrorCode,
}

impl RuntimeError {
    pub const fn new(code: RuntimeErrorCode) -> Self {
        Self { code }
    }

    /// Worth another attempt at startup: it can briefly race another owner of the root, a closing SQLite connection, or
    /// the system making protected keychain data available after unlock.
    pub const fn is_transient(self) -> bool {
        matches!(
            self.code,
            RuntimeErrorCode::RuntimeBusy
                | RuntimeErrorCode::StorageBusy
                | RuntimeErrorCode::KeystoreUnavailable
        )
    }
}

impl From<RuntimeErrorCode> for RuntimeError {
    fn from(code: RuntimeErrorCode) -> Self {
        Self::new(code)
    }
}

impl From<AccountHomeError> for RuntimeError {
    fn from(error: AccountHomeError) -> Self {
        Self::from(&AppError::from(error))
    }
}

impl From<AppError> for RuntimeError {
    fn from(error: AppError) -> Self {
        Self::from(&error)
    }
}

impl From<&AppError> for RuntimeError {
    fn from(error: &AppError) -> Self {
        use RuntimeErrorCode as Code;
        if let Some(engine) = error.as_engine_error() {
            return Self::new(match engine {
                EngineError::Storage(storage) => storage_code(storage),
                _ => Code::Runtime,
            });
        }
        Self::new(match error {
            AppError::RuntimeBusy => Code::RuntimeBusy,
            AppError::RuntimeStopping => Code::RuntimeStopping,
            AppError::AccountSessionBusy => Code::AccountSessionBusy,
            AppError::AccountWorkerBusy => Code::AccountWorkerBusy,
            AppError::AccountHome(AccountHomeError::SecretNotFound(_)) => Code::SecretNotFound,
            AppError::AccountHome(
                AccountHomeError::SecretStoreNotInitialized(_)
                | AccountHomeError::SecretStoreUnavailable(_)
                | AccountHomeError::SecretStore(_),
            ) => Code::KeystoreUnavailable,
            AppError::Io(_) | AppError::AccountHome(AccountHomeError::Io(_)) => Code::Io,
            AppError::Storage(storage) => storage_code(storage),
            _ => Code::Runtime,
        })
    }
}

fn storage_code(error: &StorageError) -> RuntimeErrorCode {
    match error {
        error if error.is_transient() => RuntimeErrorCode::StorageBusy,
        error if error.is_closed() => RuntimeErrorCode::StorageClosed,
        StorageError::Capacity(_) => RuntimeErrorCode::StorageFull,
        _ => RuntimeErrorCode::Runtime,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "nsec1secret";

    #[test]
    fn mdk_errors_keep_their_marmotkit_names() {
        use RuntimeErrorCode as Code;
        let cases = [
            (AppError::RuntimeBusy, Code::RuntimeBusy),
            (AppError::RuntimeStopping, Code::RuntimeStopping),
            (AppError::AccountSessionBusy, Code::AccountSessionBusy),
            (AppError::AccountWorkerBusy, Code::AccountWorkerBusy),
            (
                AccountHomeError::SecretStoreUnavailable(SECRET.into()).into(),
                Code::KeystoreUnavailable,
            ),
            (
                AccountHomeError::SecretNotFound(SECRET.into()).into(),
                Code::SecretNotFound,
            ),
            (StorageError::Busy(SECRET.into()).into(), Code::StorageBusy),
            (
                StorageError::Closed(SECRET.into()).into(),
                Code::StorageClosed,
            ),
            (
                StorageError::Capacity(SECRET.into()).into(),
                Code::StorageFull,
            ),
            (std::io::Error::other(SECRET).into(), Code::Io),
            (
                AccountHomeError::Io(std::io::Error::other(SECRET)).into(),
                Code::Io,
            ),
            (AppError::UnknownGroup(SECRET.into()), Code::Runtime),
        ];
        for (error, code) in cases {
            assert_eq!(RuntimeError::from(error).code, code);
        }
    }

    #[test]
    fn mdk_text_never_crosses_the_boundary() {
        let error = RuntimeError::from(AppError::UnknownGroup(SECRET.into()));
        let json = serde_json::to_string(&error).expect("serialise");
        assert_eq!(json, r#"{"code":"runtime"}"#);
        assert!(!format!("{error} {error:?}").contains(SECRET));
    }

    #[test]
    fn only_blockers_that_clear_on_their_own_are_transient() {
        use RuntimeErrorCode as Code;
        for code in [
            Code::RuntimeBusy,
            Code::StorageBusy,
            Code::KeystoreUnavailable,
        ] {
            assert!(RuntimeError::new(code).is_transient(), "{code:?}");
        }
        for code in [
            Code::RuntimeOwnershipContention,
            Code::RuntimeUnavailable,
            Code::RuntimeStopping,
            Code::AccountSessionBusy,
            Code::AccountWorkerBusy,
            Code::SecretNotFound,
            Code::StorageClosed,
            Code::StorageFull,
            Code::StorageRootUnavailable,
            Code::Io,
            Code::Runtime,
        ] {
            assert!(!RuntimeError::new(code).is_transient(), "{code:?}");
        }
    }
}
