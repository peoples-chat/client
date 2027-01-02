// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/ConversationWindowIntentTests.swift
//! The navigator over a window that answers as it is told.

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

use tokio::sync::oneshot;

use super::*;

/// What the window answers to the next command.
enum Answer {
    /// It moves, and then shows these messages.
    Moves(Vec<&'static str>),
    Refuses(CommandError),
    /// Another state is shown first, and the command was for an older one.
    Overtaken,
    /// It answers once this is sent, as `Moves`.
    Held(oneshot::Receiver<()>, Vec<&'static str>),
}

struct Window {
    navigator: Arc<Navigator>,
    answers: Mutex<VecDeque<Answer>>,
    calls: Mutex<Vec<(Action, u64)>>,
}

impl Window {
    fn new(following: bool, order: &[&str], has_more_after: bool) -> Arc<Self> {
        let navigator = Navigator::new(following);
        navigator.observe(seen(1, order, has_more_after));
        Arc::new(Self {
            navigator,
            answers: Mutex::new(VecDeque::new()),
            calls: Mutex::new(Vec::new()),
        })
    }

    fn answer(&self, answer: Answer) {
        self.answers.lock().expect("answers").push_back(answer);
    }

    fn calls(&self) -> Vec<(Action, u64)> {
        self.calls.lock().expect("calls").clone()
    }

    fn sequence(&self) -> u64 {
        self.navigator.seen.borrow().sequence
    }

    /// Shows `order`, as the window sends a state.
    fn show(&self, order: &[&str]) -> u64 {
        let sequence = self.sequence() + 1;
        self.navigator.observe(seen(sequence, order, false));
        sequence
    }

    async fn execute(&self, action: Action, asked: u64) -> Result<u64, CommandError> {
        self.calls.lock().expect("calls").push((action, asked));
        let answer = self
            .answers
            .lock()
            .expect("answers")
            .pop_front()
            .unwrap_or(Answer::Moves(Vec::new()));
        match answer {
            Answer::Moves(order) => Ok(self.moved(order)),
            Answer::Refuses(error) => Err(error),
            Answer::Overtaken => {
                let order = self.navigator.seen.borrow().order.clone();
                let order: Vec<&str> = order.iter().map(String::as_str).collect();
                self.show(&order);
                Err(CommandError::ConversationWindowStale)
            }
            Answer::Held(release, order) => {
                let _ = release.await;
                Ok(self.moved(order))
            }
        }
    }

    fn moved(&self, order: Vec<&str>) -> u64 {
        let order = if order.is_empty() {
            let known = self.navigator.seen.borrow().order.clone();
            return self.show(&known.iter().map(String::as_str).collect::<Vec<_>>());
        } else {
            order
        };
        self.show(&order)
    }
}

fn busy() -> CommandError {
    CommandError::StorageBusy {
        details: String::new(),
    }
}

fn seen(sequence: u64, order: &[&str], has_more_after: bool) -> Seen {
    Seen {
        sequence,
        order: order.iter().map(|id| (*id).to_owned()).collect(),
        anchor: order.last().map(|id| (*id).to_owned()),
        has_more_after,
    }
}

macro_rules! run {
    ($window:expr) => {{
        let window = Arc::clone(&$window);
        move |action, asked| {
            let window = Arc::clone(&window);
            async move { window.execute(action, asked).await }
        }
    }};
}

#[tokio::test]
async fn a_command_another_state_overtook_is_tried_with_the_next_three_times_at_most() {
    let window = Window::new(true, &["a", "b"], false);
    window.answer(Answer::Overtaken);
    window.answer(Answer::Overtaken);
    let page = window
        .navigator
        .page(ConversationPageDirection::Older, None, run!(window))
        .await;
    assert_eq!(page, Ok(WindowPage::Added));
    let asked: Vec<u64> = window.calls().iter().map(|(_, asked)| *asked).collect();
    assert_eq!(asked, vec![1, 2, 3], "each with the newest state");

    for _ in 0..3 {
        window.answer(Answer::Overtaken);
    }
    let page = window
        .navigator
        .page(ConversationPageDirection::Older, None, run!(window))
        .await;
    assert_eq!(page, Err(CommandError::ConversationWindowStale));
    assert_eq!(window.calls().len(), 6);
}

#[tokio::test]
async fn a_page_that_timed_out_holds_back_the_next_until_the_window_moved_past_it() {
    let window = Window::new(true, &["a", "b"], false);
    window.answer(Answer::Refuses(CommandError::ConversationWindowTimedOut));
    let page = |window: &Arc<Window>| {
        let window = Arc::clone(window);
        async move {
            window
                .navigator
                .page(ConversationPageDirection::Older, None, run!(window))
                .await
        }
    };
    assert_eq!(page(&window).await, Ok(WindowPage::Waiting));
    assert!(window.navigator.awaiting_page());
    assert_eq!(page(&window).await, Ok(WindowPage::Waiting));
    assert_eq!(window.calls().len(), 1, "nothing asked meanwhile");

    window.show(&["z", "a", "b"]);
    assert!(!window.navigator.awaiting_page());
    assert_eq!(page(&window).await, Ok(WindowPage::Added));
    assert_eq!(window.calls().len(), 2);

    // Not ready yet is the same.
    window.answer(Answer::Refuses(CommandError::ConversationWindowNotReady));
    assert_eq!(page(&window).await, Ok(WindowPage::Waiting));
    assert!(window.navigator.awaiting_page());
}

#[tokio::test]
async fn a_page_moves_the_window_to_what_the_reader_sees_first() {
    let window = Window::new(true, &["a", "b", "c"], false);
    let page = window
        .navigator
        .page(
            ConversationPageDirection::Older,
            Some("a".to_owned()),
            run!(window),
        )
        .await;
    assert_eq!(page, Ok(WindowPage::Added));
    let actions: Vec<Action> = window
        .calls()
        .into_iter()
        .map(|(action, _)| action)
        .collect();
    assert_eq!(
        actions,
        vec![
            Action::Anchor("a".to_owned()),
            Action::Page(ConversationPageDirection::Older)
        ]
    );
    // It follows the latest no more until it is asked to.
    assert!(!window.navigator.is_following_latest());
}

#[tokio::test]
async fn the_latest_is_asked_for_only_when_the_window_does_not_follow_it() {
    let window = Window::new(true, &["a", "b"], false);
    assert!(window.navigator.is_following_latest());
    window.navigator.latest(run!(window)).await.expect("latest");
    assert!(window.calls().is_empty());

    // Opened at a message, newer ones to load, or an anchor on its way.
    for (following, more) in [(false, false), (true, true)] {
        let window = Window::new(following, &["a", "b"], more);
        window.navigator.latest(run!(window)).await.expect("latest");
        assert_eq!(window.calls()[0].0, Action::Latest);
        assert!(window.navigator.is_following_latest() || more);
    }
    window.navigator.anchor("a".to_owned(), &run!(window)).await;
    window.navigator.latest(run!(window)).await.expect("latest");
    let actions: Vec<Action> = window
        .calls()
        .into_iter()
        .map(|(action, _)| action)
        .collect();
    assert_eq!(
        actions,
        vec![Action::Anchor("a".to_owned()), Action::Latest]
    );

    // One that was refused is asked for again.
    let window = Window::new(false, &["a", "b"], false);
    window.answer(Answer::Refuses(busy()));
    let refused = window.navigator.latest(run!(window)).await;
    assert_eq!(refused, Err(busy()));
    assert!(!window.navigator.is_following_latest());
    window.navigator.latest(run!(window)).await.expect("latest");
    assert_eq!(window.calls().len(), 2);
    assert!(window.navigator.is_following_latest());
}

#[tokio::test]
async fn an_anchor_is_told_once_and_only_while_the_window_has_it() {
    let window = Window::new(false, &["a", "b", "c"], false);
    // The window is around it already.
    window.navigator.anchor("c".to_owned(), &run!(window)).await;
    // Not in the window.
    window.navigator.anchor("x".to_owned(), &run!(window)).await;
    assert!(window.calls().is_empty());
    window.navigator.anchor("a".to_owned(), &run!(window)).await;
    window.navigator.anchor("a".to_owned(), &run!(window)).await;
    assert_eq!(window.calls().len(), 1);
}

#[tokio::test]
async fn a_jump_lands_finds_nothing_or_fails() {
    // The window has it: only an anchor.
    let window = Window::new(true, &["a", "b"], false);
    let jump = window.navigator.jump("a".to_owned(), run!(window)).await;
    assert_eq!(jump, Ok(WindowJump::Landed));
    assert_eq!(window.calls()[0].0, Action::Anchor("a".to_owned()));

    window.answer(Answer::Moves(vec!["x", "y"]));
    let jump = window.navigator.jump("y".to_owned(), run!(window)).await;
    assert_eq!(jump, Ok(WindowJump::Landed));
    assert_eq!(window.calls()[1].0, Action::Jump("y".to_owned()));

    // MDK moved, and the message is not there after all.
    let jump = window.navigator.jump("q".to_owned(), run!(window)).await;
    assert_eq!(jump, Ok(WindowJump::NotFound));

    window.answer(Answer::Refuses(
        CommandError::ConversationWindowMessageNotRetained,
    ));
    let jump = window.navigator.jump("r".to_owned(), run!(window)).await;
    assert_eq!(jump, Ok(WindowJump::NotFound));
    assert!(!window.navigator.is_following_latest());

    window.answer(Answer::Refuses(busy()));
    let jump = window.navigator.jump("s".to_owned(), run!(window)).await;
    assert_eq!(jump, Err(busy()));
}

#[tokio::test]
async fn what_waits_behind_a_command_is_dropped_once_the_reader_moved_on() {
    let window = Window::new(false, &["a", "b", "c"], false);
    let (release, held) = oneshot::channel();
    window.answer(Answer::Held(held, vec!["a", "b", "c"]));
    let first = tokio::spawn({
        let window = Arc::clone(&window);
        async move {
            window
                .navigator
                .page(ConversationPageDirection::Older, None, run!(window))
                .await
        }
    });
    tokio::task::yield_now().await;
    let behind = tokio::spawn({
        let window = Arc::clone(&window);
        async move {
            window
                .navigator
                .page(ConversationPageDirection::Newer, None, run!(window))
                .await
        }
    });
    tokio::task::yield_now().await;
    let latest = tokio::spawn({
        let window = Arc::clone(&window);
        async move { window.navigator.latest(run!(window)).await }
    });
    tokio::task::yield_now().await;
    release.send(()).expect("released");
    assert_eq!(first.await.expect("first"), Ok(WindowPage::Added));
    assert_eq!(behind.await.expect("behind"), Ok(WindowPage::Superseded));
    latest.await.expect("latest").expect("latest");
    let actions: Vec<Action> = window
        .calls()
        .into_iter()
        .map(|(action, _)| action)
        .collect();
    assert_eq!(
        actions,
        vec![
            Action::Page(ConversationPageDirection::Older),
            Action::Latest
        ]
    );
}
