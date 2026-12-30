// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Features/Devices/ProfileLinkRequestsMonitor.swift (what is read) and
// DeviceLinkPresentation.swift (needsAttention)
//! Requests to be linked, of every signed-in account and not just the active one. A screen switches to the account that
//! has one: it is compared and answered there.

use std::{collections::BTreeMap, sync::Arc};

use marmot_app::{DeviceLinkPromptState, DeviceLinkSnapshot};
use tokio::sync::Mutex;

use super::DeviceLinkRequests;
use crate::{error::CommandError, runtime::OpenRuntime};

/// The prompts that wait for the user.
fn pending(snapshot: &DeviceLinkSnapshot) -> Vec<String> {
    use DeviceLinkPromptState as State;
    let open = snapshot.prompts.iter().filter(|prompt| match prompt.state {
        State::Preparing
        | State::Comparing { .. }
        | State::CompetingRequests
        | State::RateLimited { .. }
        | State::CannotLink { .. }
        | State::UpdateNewDevice
        | State::UpdateThisDevice
        | State::TooManyDevices => true,
        State::Linking | State::Linked | State::AddedElsewhere { .. } | State::Ended { .. } => {
            false
        }
    });
    open.map(|prompt| prompt.prompt_id.clone()).collect()
}

/// What was read last, by account: an account that cannot be read keeps its requests. A handle: its copies are the
/// same state.
#[derive(Clone, Default)]
pub struct LinkRequests(Arc<Mutex<BTreeMap<String, Vec<String>>>>);

impl LinkRequests {
    /// One read at a time, so that an old one never replaces a newer one.
    pub async fn read(&self, open: &OpenRuntime) -> Result<Vec<DeviceLinkRequests>, CommandError> {
        let mut known = self.0.lock().await;
        let mut read = Vec::new();
        for account in crate::accounts::signed_in(open).await? {
            let snapshot = open.runtime.device_link_snapshot(&account.label).await;
            read.push((account.account_id_hex, snapshot.ok().as_ref().map(pending)));
        }
        Ok(install(&mut known, read))
    }
}

/// `read` has every signed-in account, with none for one that could not be read.
fn install(
    known: &mut BTreeMap<String, Vec<String>>,
    read: Vec<(String, Option<Vec<String>>)>,
) -> Vec<DeviceLinkRequests> {
    let mut before = std::mem::take(known);
    for (id, prompts) in read {
        let prompts = prompts.or_else(|| before.remove(&id)).unwrap_or_default();
        if !prompts.is_empty() {
            known.insert(id, prompts);
        }
    }
    known
        .iter()
        .map(|(id, prompts)| DeviceLinkRequests {
            account_id_hex: id.clone(),
            prompt_ids: prompts.clone(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use marmot_app::{DeviceLinkEndReason, DeviceLinkPrompt};

    use super::*;

    #[test]
    fn only_prompts_that_wait_for_the_user_are_pending() {
        use DeviceLinkPromptState as State;
        let reason = DeviceLinkEndReason::TimedOut;
        let states = [
            ("preparing", State::Preparing),
            ("comparing", State::Comparing { code: vec![] }),
            ("competing", State::CompetingRequests),
            ("limited", State::RateLimited { retry_at: 1 }),
            ("cannot", State::CannotLink { missing: vec![] }),
            ("many", State::TooManyDevices),
            ("linking", State::Linking),
            ("linked", State::Linked),
            (
                "elsewhere",
                State::AddedElsewhere {
                    device_label: String::new(),
                    added_by_label: String::new(),
                },
            ),
            ("ended", State::Ended { reason }),
        ];
        let prompts = states.map(|(id, state)| DeviceLinkPrompt {
            prompt_id: id.into(),
            slot_id_hex: None,
            requested_at: 1,
            state,
        });
        let snapshot = DeviceLinkSnapshot {
            prompts: prompts.to_vec(),
            ..DeviceLinkSnapshot::default()
        };
        let waiting = [
            "preparing",
            "comparing",
            "competing",
            "limited",
            "cannot",
            "many",
        ];
        assert_eq!(pending(&snapshot), waiting);
    }

    #[test]
    fn an_account_that_cannot_be_read_keeps_its_requests_and_one_that_is_gone_does_not() {
        let mut known = BTreeMap::new();
        let mut after = |read: &[(&str, Option<&[&str]>)]| -> Vec<(String, Vec<String>)> {
            let owned = |ids: &[&str]| ids.iter().map(|id| (*id).to_owned()).collect();
            let read = read
                .iter()
                .map(|(id, prompts)| ((*id).to_owned(), prompts.map(owned)))
                .collect();
            install(&mut known, read)
                .into_iter()
                .map(|request| (request.account_id_hex, request.prompt_ids))
                .collect()
        };
        let one = |id: &str, prompt: &str| (id.to_owned(), vec![prompt.to_owned()]);
        let first = after(&[("a", Some(&["1"])), ("b", Some(&["2"])), ("c", Some(&[]))]);
        assert_eq!(first, [one("a", "1"), one("b", "2")]);
        assert_eq!(after(&[("a", None), ("c", None)]), [one("a", "1")]);
        assert_eq!(after(&[("a", Some(&[])), ("b", None)]), []);
    }
}
