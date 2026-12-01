// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/emoji_set.rs (the install control)
//! The installs of emoji sets that are under way, by the name the front end gave them.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use marmot_app::EmojiSetInstallControl;

use crate::error::CommandError;

type Controls = HashMap<String, Arc<EmojiSetInstallControl>>;

/// An account's installs. They are cancelled when the account's scope ends.
#[derive(Clone, Default)]
pub(crate) struct EmojiInstalls {
    controls: Arc<Mutex<Controls>>,
}

impl EmojiInstalls {
    fn controls(&self) -> MutexGuard<'_, Controls> {
        self.controls.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts an install. It is under way until what is answered is dropped.
    pub(crate) fn start(&self, install_id: String) -> Result<EmojiInstall, CommandError> {
        let mut controls = self.controls();
        if install_id.is_empty() || controls.contains_key(&install_id) {
            return Err(CommandError::Runtime {
                details: "an install needs a name of its own".to_owned(),
            });
        }
        let control = Arc::new(EmojiSetInstallControl::new());
        controls.insert(install_id.clone(), control.clone());
        drop(controls);
        Ok(EmojiInstall {
            installs: self.clone(),
            install_id,
            control,
        })
    }

    /// None when no such install is under way.
    pub(crate) fn get(&self, install_id: &str) -> Option<Arc<EmojiSetInstallControl>> {
        self.controls().get(install_id).cloned()
    }
}

pub(crate) struct EmojiInstall {
    installs: EmojiInstalls,
    install_id: String,
    pub(crate) control: Arc<EmojiSetInstallControl>,
}

impl Drop for EmojiInstall {
    fn drop(&mut self) {
        self.installs.controls().remove(&self.install_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_install_is_known_by_its_name_until_it_ends() {
        let installs = EmojiInstalls::default();
        let first = installs.start("a".into()).expect("started");
        for taken in ["a", ""] {
            let refused = installs.start(taken.into()).err().expect("refused");
            assert_eq!(refused.code(), "Runtime");
        }
        let second = installs.start("b".into()).expect("another one");
        installs.get("a").expect("under way").cancel();
        assert!(first.control.is_cancelled() && !second.control.is_cancelled());
        drop(first);
        assert!(installs.get("a").is_none() && installs.get("b").is_some());
        assert!(installs.start("a".into()).is_ok());
    }
}
