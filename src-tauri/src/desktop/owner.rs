// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppLock.swift (AppLockCapability and the prompt, with
// LAPolicy.deviceOwnerAuthentication), for a computer
//! Whether the computer can prove its owner, and the system's own prompt: Touch ID or the password on a Mac, Windows Hello
//! on Windows. Linux is not offered the lock: see docs/desktop.md, "App lock". Behind `lock_capability` and the
//! app lock (`pc_domain::session::lock`) on a computer.

use pc_domain::ports::platform::{Biometry, LockCapability};

/// What a system without a prompt of its own answers.
const NONE: LockCapability = LockCapability {
    available: false,
    biometry: Biometry::None,
};

/// Asks the system, off the async runtime: the answer can take a moment.
pub async fn capability() -> LockCapability {
    tauri::async_runtime::spawn_blocking(system::capability)
        .await
        .unwrap_or(NONE)
}

/// The system's prompt, with `reason` in it. False when the owner was not proven, also when they cancelled.
pub async fn authenticate(reason: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || system::authenticate(&reason))
        .await
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
mod system {
    use std::sync::mpsc;

    use block2::RcBlock;
    use objc2::{
        msg_send,
        rc::Retained,
        runtime::{AnyClass, AnyObject, Bool},
    };
    use objc2_foundation::{NSError, NSString};
    use pc_domain::ports::platform::{Biometry, LockCapability};

    use super::NONE;

    #[link(name = "LocalAuthentication", kind = "framework")]
    unsafe extern "C" {}

    /// `LAPolicyDeviceOwnerAuthentication`: Touch ID, a paired watch, or the password. The password is always there.
    const DEVICE_OWNER: isize = 2;
    /// `LABiometryTypeTouchID`.
    const TOUCH_ID: isize = 1;

    fn context() -> Option<Retained<AnyObject>> {
        let class = AnyClass::get(c"LAContext")?;
        // SAFETY: `+[LAContext new]` takes no arguments and answers a new context.
        unsafe { msg_send![class, new] }
    }

    fn can_evaluate(context: &AnyObject) -> bool {
        let no_error = std::ptr::null_mut::<*mut NSError>();
        // SAFETY: `-[LAContext canEvaluatePolicy:error:]` with a known policy; the error is not asked for.
        let can: Bool =
            unsafe { msg_send![context, canEvaluatePolicy: DEVICE_OWNER, error: no_error] };
        can.as_bool()
    }

    pub fn capability() -> LockCapability {
        let Some(context) = context() else {
            return NONE;
        };
        let available = can_evaluate(&context);
        // SAFETY: `biometryType` is an `NSInteger`, set by `canEvaluatePolicy:error:` just before.
        let biometry: isize = unsafe { msg_send![&*context, biometryType] };
        LockCapability {
            available,
            biometry: if biometry == TOUCH_ID {
                Biometry::TouchId
            } else {
                Biometry::None
            },
        }
    }

    pub fn authenticate(reason: &str) -> bool {
        let Some(context) = context() else {
            return false;
        };
        if !can_evaluate(&context) {
            return false;
        }
        let (proven, answer) = mpsc::channel();
        // The reply comes once, on a queue of the system's.
        let reply = RcBlock::new(move |success: Bool, _error: *mut NSError| {
            let _ = proven.send(success.as_bool());
        });
        let reason = NSString::from_str(reason);
        // SAFETY: `-[LAContext evaluatePolicy:localizedReason:reply:]`; the context lives until the reply is in.
        let () = unsafe {
            msg_send![&*context, evaluatePolicy: DEVICE_OWNER, localizedReason: &*reason, reply: &*reply]
        };
        let proven = answer.recv().unwrap_or(false);
        drop(context);
        proven
    }
}

#[cfg(windows)]
mod system {
    use pc_domain::ports::platform::{Biometry, LockCapability};
    use windows::{
        Security::Credentials::UI::{
            UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
        },
        core::HSTRING,
    };

    /// Windows Hello: a face, a finger or the PIN, whichever the user set up.
    pub fn capability() -> LockCapability {
        let available = UserConsentVerifier::CheckAvailabilityAsync()
            .and_then(|asking| asking.join())
            .is_ok_and(|answer| answer == UserConsentVerifierAvailability::Available);
        LockCapability {
            available,
            biometry: Biometry::None,
        }
    }

    pub fn authenticate(reason: &str) -> bool {
        UserConsentVerifier::RequestVerificationAsync(&HSTRING::from(reason))
            .and_then(|asking| asking.join())
            .is_ok_and(|answer| answer == UserConsentVerificationResult::Verified)
    }
}

/// Linux, and a phone, which asks its own plugin: nothing to prove the owner with here. polkit could, but only with an
/// action installed into the system's own folder, which an AppImage cannot do, and its agent asks for an administrator
/// rather than for whoever sits at the computer.
#[cfg(not(any(target_os = "macos", windows)))]
mod system {
    use pc_domain::ports::platform::LockCapability;

    use super::NONE;

    pub fn capability() -> LockCapability {
        NONE
    }

    pub fn authenticate(_reason: &str) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(any(target_os = "macos", windows)))]
    #[tokio::test]
    async fn linux_cannot_prove_the_owner_and_never_says_it_did() {
        assert_eq!(capability().await, NONE);
        assert!(!authenticate("Unlock".into()).await);
    }

    // The Mac that runs the tests has a password, so the lock is offered; whether Touch ID is there depends on the Mac.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn a_mac_can_prove_its_owner() {
        assert!(capability().await.available);
    }
}
