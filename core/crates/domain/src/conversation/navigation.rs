// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationWindowIntent.swift and
// ConversationViewModel.swift (the window's commands)
//! What the reader asks of an open window: a page, the message they look at, the latest messages, or another message.
//! One command at a time, each with the newest revision the window sent. MDK refuses a command whose revision another
//! state overtook: it is tried again with the next, up to three times. A command of an earlier move is dropped once the
//! reader moved on. A page that timed out may still come: no other is asked for until the window moved past it.

use std::{
    future::Future,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use serde::Serialize;
use specta::Type;
use tokio::sync::watch;

use super::{ConversationPageDirection, ConversationWindowUpdate};
use crate::error::CommandError;

/// Messages a page adds.
pub const PAGE: u32 = 50;
/// Tries of a command that another state overtook.
const ATTEMPTS: usize = 3;
/// How long a command that was overtaken waits for the state that overtook it.
const UPDATE_WAIT: Duration = Duration::from_millis(500);

/// What a page did.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WindowPage {
    /// Its messages are in the window the page was sent.
    Added,
    /// MDK is still making it: it comes with a later state, and no other page is asked for until then.
    Waiting,
    /// The reader moved on first.
    Superseded,
}

/// Where a jump ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WindowJump {
    /// The window has the message.
    Landed,
    /// MDK no longer has it; the window stays where it was.
    NotFound,
    /// The reader moved on first.
    Superseded,
}

/// A command for MDK, with the ids the window shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    Page(ConversationPageDirection),
    Anchor(String),
    Latest,
    Jump(String),
}

/// What the window showed last: what the commands are for.
#[derive(Clone, Debug, Default)]
pub struct Seen {
    pub sequence: u64,
    pub order: Vec<String>,
    /// The message the window is around.
    pub anchor: Option<String>,
    pub has_more_after: bool,
}

impl Seen {
    pub fn of(update: &ConversationWindowUpdate) -> Self {
        Self {
            sequence: update.revision.sequence.0,
            anchor: update
                .anchor
                .index
                .and_then(|index| update.order.get(index as usize).cloned()),
            order: update.order.clone(),
            has_more_after: update.has_more_after,
        }
    }

    fn holds(&self, id: &str) -> bool {
        self.order.iter().any(|known| known == id)
    }
}

#[derive(Debug, Default)]
struct State {
    /// Counts each move to the latest messages or to another message: what was asked before it is void.
    navigation: u64,
    /// The window follows new messages.
    following: bool,
    /// The message the reader looks at, until they move on.
    pending_anchor: Option<String>,
    /// The last move was refused.
    failed: bool,
    /// The state a page that may still come was asked for with.
    unresolved: Option<u64>,
}

/// How a command was tried.
enum Tried {
    Applied,
    Waiting(CommandError),
    Superseded,
    Refused(CommandError),
}

/// The commands of one open window.
pub struct Navigator {
    state: Mutex<State>,
    seen: watch::Sender<Seen>,
    /// One command at a time, in the order they were asked for.
    queue: tokio::sync::Mutex<()>,
}

impl Navigator {
    /// For a window that follows the latest messages, or one opened at a message. Its states come with `observe`.
    pub fn new(following: bool) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(State {
                following,
                ..State::default()
            }),
            seen: watch::Sender::new(Seen::default()),
            queue: tokio::sync::Mutex::new(()),
        })
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The window sent `seen` (`Seen::of` an update). Whether a page is still awaited.
    pub fn observe(&self, seen: Seen) -> bool {
        let sequence = seen.sequence;
        self.seen.send_if_modified(|last| {
            if sequence < last.sequence {
                return false;
            }
            *last = seen;
            true
        });
        let mut state = self.state();
        if state.unresolved.is_some_and(|asked| sequence > asked) {
            state.unresolved = None;
        }
        state.unresolved.is_some()
    }

    /// Whether a page is still awaited.
    pub fn awaiting_page(&self) -> bool {
        self.state().unresolved.is_some()
    }

    /// Whether the window follows the latest messages, with nothing asked that would move it.
    pub fn is_following_latest(&self) -> bool {
        let has_more_after = self.seen.borrow().has_more_after;
        let state = self.state();
        state.following && !has_more_after && state.pending_anchor.is_none() && !state.failed
    }

    /// Adds a page on one side, around `visible`, the message the reader looks at, which the window is moved to first.
    pub async fn page<E, F>(
        &self,
        direction: ConversationPageDirection,
        visible: Option<String>,
        execute: E,
    ) -> Result<WindowPage, CommandError>
    where
        E: Fn(Action, u64) -> F,
        F: Future<Output = Result<u64, CommandError>>,
    {
        if let Some(id) = visible {
            self.anchor(id, &execute).await;
        }
        let intended = self.state().navigation;
        let _turn = self.queue.lock().await;
        let action = Action::Page(direction);
        let current = || {
            let state = self.state();
            state.navigation == intended && state.unresolved.is_none()
        };
        if self.state().unresolved.is_some() {
            return Ok(WindowPage::Waiting);
        }
        match self.attempt(&action, current, &execute).await {
            Tried::Applied => Ok(WindowPage::Added),
            Tried::Superseded => Ok(WindowPage::Superseded),
            Tried::Waiting(_) => Ok(WindowPage::Waiting),
            Tried::Refused(error) => Err(error),
        }
    }

    /// The reader looks at `id`: the window stays around it. Nothing when it already is, or no longer has it.
    pub async fn anchor<E, F>(&self, id: String, execute: &E)
    where
        E: Fn(Action, u64) -> F,
        F: Future<Output = Result<u64, CommandError>>,
    {
        let intended = {
            let (holds, at) = {
                let seen = self.seen.borrow();
                (seen.holds(&id), seen.anchor.as_deref() == Some(id.as_str()))
            };
            if !holds {
                return;
            }
            let mut state = self.state();
            let unchanged = state.pending_anchor.as_deref() == Some(id.as_str()) || at;
            let was_following = std::mem::replace(&mut state.following, false);
            state.failed = false;
            if !was_following && unchanged {
                return;
            }
            state.pending_anchor = Some(id.clone());
            state.navigation
        };
        let _turn = self.queue.lock().await;
        let current = || {
            let holds = self.seen.borrow().holds(&id);
            let state = self.state();
            holds
                && state.navigation == intended
                && state.pending_anchor.as_deref() == Some(id.as_str())
        };
        // Only a hint: what it was refused for needs nobody.
        if let Tried::Refused(_) = self
            .attempt(&Action::Anchor(id.clone()), current, execute)
            .await
        {
            let mut state = self.state();
            if state.pending_anchor.as_deref() == Some(id.as_str()) {
                state.pending_anchor = None;
            }
        }
    }

    /// The window follows new messages again. Nothing when it does.
    pub async fn latest<E, F>(&self, execute: E) -> Result<(), CommandError>
    where
        E: Fn(Action, u64) -> F,
        F: Future<Output = Result<u64, CommandError>>,
    {
        if self.is_following_latest() {
            return Ok(());
        }
        let intended = self.moved(true);
        let _turn = self.queue.lock().await;
        let current = || self.state().navigation == intended;
        match self.attempt(&Action::Latest, current, &execute).await {
            Tried::Applied | Tried::Superseded => Ok(()),
            Tried::Waiting(error) | Tried::Refused(error) => {
                self.failed(intended);
                Err(error)
            }
        }
    }

    /// Moves the window to `id`, or only says where the reader is when the window has it.
    pub async fn jump<E, F>(&self, id: String, execute: E) -> Result<WindowJump, CommandError>
    where
        E: Fn(Action, u64) -> F,
        F: Future<Output = Result<u64, CommandError>>,
    {
        let intended = self.moved(false);
        if self.seen.borrow().holds(&id) {
            self.anchor(id, &execute).await;
            return Ok(WindowJump::Landed);
        }
        let _turn = self.queue.lock().await;
        let current = || self.state().navigation == intended;
        match self
            .attempt(&Action::Jump(id.clone()), current, &execute)
            .await
        {
            Tried::Applied if self.seen.borrow().holds(&id) => Ok(WindowJump::Landed),
            Tried::Applied => Ok(WindowJump::NotFound),
            Tried::Superseded => Ok(WindowJump::Superseded),
            Tried::Waiting(error) | Tried::Refused(error) => {
                self.failed(intended);
                if matches!(
                    error,
                    CommandError::ConversationWindowMessageNotRetained
                        | CommandError::ConversationWindowInvalidTarget
                ) {
                    Ok(WindowJump::NotFound)
                } else {
                    Err(error)
                }
            }
        }
    }

    /// The reader moved on: what was asked before is void. Its number.
    fn moved(&self, following: bool) -> u64 {
        let mut state = self.state();
        state.navigation += 1;
        state.following = following;
        state.pending_anchor = None;
        state.failed = false;
        state.navigation
    }

    fn failed(&self, navigation: u64) {
        let mut state = self.state();
        if state.navigation == navigation {
            state.failed = true;
        }
    }

    /// Tries `action` with the newest state while it is `current`, again after a state that overtook it.
    async fn attempt<E, F>(&self, action: &Action, current: impl Fn() -> bool, execute: &E) -> Tried
    where
        E: Fn(Action, u64) -> F,
        F: Future<Output = Result<u64, CommandError>>,
    {
        for attempt in 1..=ATTEMPTS {
            if !current() {
                return Tried::Superseded;
            }
            let asked = self.seen.borrow().sequence;
            match execute(action.clone(), asked).await {
                Ok(answer) => {
                    // Its messages come with the state it answered with.
                    let mut seen = self.seen.subscribe();
                    let _ = seen.wait_for(|seen| seen.sequence >= answer).await;
                    return if current() || matches!(action, Action::Page(_)) {
                        Tried::Applied
                    } else {
                        Tried::Superseded
                    };
                }
                Err(
                    error @ (CommandError::ConversationWindowTimedOut
                    | CommandError::ConversationWindowNotReady),
                ) => {
                    if let Action::Page(_) = action {
                        let passed = self.seen.borrow().sequence > asked;
                        if !passed {
                            self.state().unresolved = Some(asked);
                        }
                    }
                    return Tried::Waiting(error);
                }
                Err(CommandError::ConversationWindowStale) if attempt < ATTEMPTS => {
                    let mut seen = self.seen.subscribe();
                    let _ = tokio::time::timeout(
                        UPDATE_WAIT,
                        seen.wait_for(|seen| seen.sequence > asked),
                    )
                    .await;
                }
                Err(error) => return Tried::Refused(error),
            }
        }
        Tried::Refused(CommandError::ConversationWindowStale)
    }
}

#[cfg(test)]
#[path = "navigation_tests.rs"]
mod tests;
