// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (the retry of a message
// that was not sent, DurableConvergenceRetryPolicy)
//! A message of MDK's that relays refused, tried again: up to six times, 2.5 seconds apart, until relays have it. MDK
//! keeps the message, so its text is not sent again; each attempt publishes what the group still owes. While it is tried
//! its row is sending, and once it was delivered it is sent until MDK's row says so too.

use std::{
    collections::HashMap,
    future::Future,
    sync::{Mutex, PoisonError},
    time::Duration,
};

use serde::Serialize;
use specta::Type;
use tokio::sync::broadcast;

use crate::{conversation::Delivery, error::CommandError, ipc::redact, subscriptions::OpenError};

/// How often it is tried, as White Noise's `DurableConvergenceRetryPolicy`.
pub const ATTEMPTS: usize = 6;
/// The time between two attempts.
pub const BETWEEN: Duration = Duration::from_millis(2_500);

/// What a retry came to.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum RetryOutcome {
    /// Relays have it.
    Delivered,
    /// It was not delivered: the last attempt's error, if it answered one.
    Failed { error: Option<CommandError> },
    /// It is gone: nothing is left that failed.
    Gone,
    /// It is being tried already, or it did not fail: nothing was done.
    Unchanged,
}
redact!(RetryOutcome);

/// The attempts. `status` reads the row's delivery (none: the row is gone), `converge` publishes what the group owes
/// and answers how many events went out. An error of the scope or the runtime ends them and is answered.
pub async fn attempts<Converge, Converged, Status, Read>(
    mut converge: Converge,
    mut status: Status,
) -> Result<RetryOutcome, OpenError>
where
    Converge: FnMut() -> Converged,
    Converged: Future<Output = Result<u32, OpenError>>,
    Status: FnMut() -> Read,
    Read: Future<Output = Result<Option<Delivery>, OpenError>>,
{
    let mut failure = None;
    for attempt in 0..ATTEMPTS {
        if attempt > 0 {
            tokio::time::sleep(BETWEEN).await;
        }
        if status().await? == Some(Delivery::Sent) {
            return Ok(RetryOutcome::Delivered);
        }
        match converge().await {
            // Relays have it, whatever the row says yet.
            Ok(published) if published > 0 => return Ok(RetryOutcome::Delivered),
            Ok(_) => failure = None,
            Err(OpenError::Command(error)) => {
                let hopeless =
                    matches!(error, CommandError::GroupUnrecoverableRepairRequired { .. });
                let timed_out = matches!(error, CommandError::AccountWorkerResponseTimedOut);
                failure = Some(error);
                // Another member has to let this device in again: trying cannot help.
                if hopeless {
                    break;
                }
                // It may have been done all the same.
                if timed_out && status().await? == Some(Delivery::Sent) {
                    return Ok(RetryOutcome::Delivered);
                }
            }
            Err(error) => return Err(error),
        }
    }
    Ok(match status().await? {
        Some(Delivery::Sent) => RetryOutcome::Delivered,
        None => RetryOutcome::Gone,
        Some(_) => RetryOutcome::Failed { error: failure },
    })
}

/// An account's messages of MDK's that are tried again, and those delivered whose row does not say so yet, by their id.
/// The open windows of their chat are told when one changes.
pub struct Retries {
    tried: Mutex<HashMap<String, Delivery>>,
    changes: broadcast::Sender<String>,
}

impl Default for Retries {
    fn default() -> Self {
        Self::new(broadcast::Sender::new(1))
    }
}

impl Retries {
    /// Tells the windows through `changes`, by the chat's id in lowercase hex.
    pub fn new(changes: broadcast::Sender<String>) -> Self {
        Self {
            tried: Mutex::default(),
            changes,
        }
    }

    /// The message is tried from now; false when it is already, or was delivered and its row does not say so yet.
    pub fn begin(&self, group_id_hex: &str, message_id_hex: &str) -> bool {
        let begun = {
            let mut tried = self.tried.lock().unwrap_or_else(PoisonError::into_inner);
            if tried.contains_key(message_id_hex) {
                false
            } else {
                tried.insert(message_id_hex.to_owned(), Delivery::Sending);
                true
            }
        };
        if begun {
            self.tell(group_id_hex);
        }
        begun
    }

    /// The attempts are over: a delivered one shows as sent until its row does, another as its row says.
    pub fn end(&self, group_id_hex: &str, message_id_hex: &str, delivered: bool) {
        {
            let mut tried = self.tried.lock().unwrap_or_else(PoisonError::into_inner);
            if delivered {
                tried.insert(message_id_hex.to_owned(), Delivery::Sent);
            } else {
                tried.remove(message_id_hex);
            }
        }
        self.tell(group_id_hex);
    }

    /// How a row of MDK's whose delivery is `delivery` shows, when not as it says.
    pub fn shown(&self, message_id_hex: &str, delivery: Delivery) -> Option<Delivery> {
        let mut tried = self.tried.lock().unwrap_or_else(PoisonError::into_inner);
        match tried.get(message_id_hex) {
            Some(Delivery::Sending) => Some(Delivery::Sending),
            Some(_) if delivery == Delivery::Sent => {
                tried.remove(message_id_hex);
                None
            }
            Some(shown) => Some(*shown),
            None => None,
        }
    }

    fn tell(&self, group_id_hex: &str) {
        // No window is open: nobody to tell.
        let _ = self.changes.send(group_id_hex.to_ascii_lowercase());
    }
}

#[cfg(test)]
#[path = "retry_tests.rs"]
mod tests;
