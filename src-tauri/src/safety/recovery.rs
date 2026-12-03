// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Features/Safety/AccountRecoveryStatusViewModel.swift and
// HistoryNoticesViewModel.swift (reading again)
//! The live recovery status: what is still being fetched, and the notices.

use std::{collections::HashMap, future::Future, time::Duration};

use marmot_app::{
    AccountRecoveryStatus, AppError, MarmotAppEvent, MarmotAppRuntime, RuntimeEventsSubscription,
};
use tokio::time::{Instant, sleep_until};

use crate::{
    scope::ScopeAccount,
    subscriptions::{Received, SubscriptionSource},
};

/// How long a chat or the inbox must be catching up before it is shown. MDK fetches for a moment all the time.
const SHOW_DELAY: Duration = Duration::from_secs(2);

#[derive(Clone, PartialEq, Eq, Hash)]
enum Unit {
    Inbox,
    Group(String),
}

/// When each unit that MDK fetches for began to be fetched for without a break.
#[derive(Default)]
struct CatchingUp {
    since: HashMap<Unit, Instant>,
}

impl CatchingUp {
    /// Takes over what MDK says now. A unit that ended waits from the start when it comes again.
    fn install(&mut self, status: &AccountRecoveryStatus, now: Instant) {
        let inbox = status.inbox_catching_up.then_some(Unit::Inbox);
        let groups = status.catching_up_group_ids_hex.iter().cloned();
        let units: Vec<Unit> = inbox.into_iter().chain(groups.map(Unit::Group)).collect();
        self.since.retain(|unit, _| units.contains(unit));
        for unit in units {
            self.since.entry(unit).or_insert(now);
        }
    }

    /// The part of MDK's status that is shown now, and when there may be more of it.
    fn shown(
        &self,
        status: &AccountRecoveryStatus,
        now: Instant,
    ) -> (AccountRecoveryStatus, Option<Instant>) {
        let lasted = |unit: &Unit| {
            self.since
                .get(unit)
                .is_some_and(|since| *since + SHOW_DELAY <= now)
        };
        let groups = status.catching_up_group_ids_hex.iter();
        let shown = AccountRecoveryStatus {
            catching_up_group_ids_hex: groups
                .filter(|id| lasted(&Unit::Group((*id).clone())))
                .cloned()
                .collect(),
            inbox_catching_up: lasted(&Unit::Inbox),
            notices: status.notices.clone(),
        };
        let due = self.since.values().map(|since| *since + SHOW_DELAY);
        (shown, due.filter(|due| *due > now).min())
    }
}

/// Whether an event asks for the status of this account to be read again.
fn concerns(event: &MarmotAppEvent, account: &ScopeAccount) -> bool {
    match event {
        MarmotAppEvent::RecoveryStatusChanged { account_id_hex, .. }
        | MarmotAppEvent::HistoryNoticesChanged { account_id_hex, .. } => {
            account_id_hex.eq_ignore_ascii_case(&account.account_id_hex)
        }
        _ => false,
    }
}

/// What MDK says and answers.
pub(crate) trait Recovery: Send + 'static {
    fn event(&mut self) -> impl Future<Output = Option<MarmotAppEvent>> + Send;
    fn read(
        &mut self,
        account_ref: &str,
    ) -> impl Future<Output = Result<AccountRecoveryStatus, AppError>> + Send;
}

pub(crate) struct Live {
    events: RuntimeEventsSubscription,
    runtime: MarmotAppRuntime,
}

impl Recovery for Live {
    async fn event(&mut self) -> Option<MarmotAppEvent> {
        self.events.recv().await
    }

    async fn read(&mut self, account_ref: &str) -> Result<AccountRecoveryStatus, AppError> {
        self.runtime.account_recovery_status(account_ref).await
    }
}

pub(crate) struct RecoverySource<R = Live> {
    recovery: R,
    account: ScopeAccount,
    /// MDK's, as last read.
    status: AccountRecoveryStatus,
    /// It changed since it was read.
    stale: bool,
    catching_up: CatchingUp,
    shown: AccountRecoveryStatus,
}

impl RecoverySource {
    /// Subscribes before the first read, so that a change between the two is not missed. Gives what is shown at first.
    pub(crate) async fn open(
        runtime: MarmotAppRuntime,
        account: ScopeAccount,
    ) -> Result<(Self, AccountRecoveryStatus), AppError> {
        let events = runtime.subscribe_events();
        Self::follow(Live { events, runtime }, account).await
    }
}

impl<R: Recovery> RecoverySource<R> {
    async fn follow(
        mut recovery: R,
        account: ScopeAccount,
    ) -> Result<(Self, AccountRecoveryStatus), AppError> {
        let status = recovery.read(&account.account_ref).await?;
        let now = Instant::now();
        let mut catching_up = CatchingUp::default();
        catching_up.install(&status, now);
        let (shown, _) = catching_up.shown(&status, now);
        let source = Self {
            recovery,
            account,
            status,
            stale: false,
            catching_up,
            shown: shown.clone(),
        };
        Ok((source, shown))
    }
}

impl<R: Recovery> SubscriptionSource for RecoverySource<R> {
    type Item = AccountRecoveryStatus;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<AccountRecoveryStatus> {
        loop {
            if self.stale {
                let account = &self.account.account_ref;
                let read = self.recovery.read(account).await;
                self.stale = false;
                // One that cannot be read says nothing about what ended: the last one stays.
                if let Ok(status) = read {
                    self.status = status;
                    self.catching_up.install(&self.status, Instant::now());
                }
            }
            let (shown, due) = self.catching_up.shown(&self.status, Instant::now());
            if shown != self.shown {
                self.shown = shown.clone();
                // Until the page takes it, nothing drains MDK's events, and MDK skips those it had to drop without a
                // word: the one that ended a catch-up could be among them. So the next call reads again.
                self.stale = true;
                return Received::Item(shown);
            }
            let wait = async {
                match due {
                    Some(due) => sleep_until(due).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                event = self.recovery.event() => match event {
                    None => return Received::Ended(None),
                    Some(event) => self.stale = concerns(&event, &self.account),
                },
                () = wait => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use tokio::sync::mpsc;

    use super::*;

    fn status(groups: &[&str], inbox: bool) -> AccountRecoveryStatus {
        AccountRecoveryStatus {
            catching_up_group_ids_hex: groups.iter().map(|id| (*id).to_owned()).collect(),
            inbox_catching_up: inbox,
            notices: Vec::new(),
        }
    }

    impl CatchingUp {
        fn told(
            &mut self,
            status: &AccountRecoveryStatus,
            now: Instant,
        ) -> (AccountRecoveryStatus, Option<Instant>) {
            self.install(status, now);
            self.shown(status, now)
        }
    }

    #[test]
    fn what_lasts_two_seconds_is_shown_and_what_ends_is_gone_at_once() {
        let mut catching_up = CatchingUp::default();
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let (shown, due) = catching_up.told(&status(&["a"], true), start);
        assert_eq!((shown, due), (status(&[], false), Some(at(2_000))));
        // Another one waits for itself.
        let (shown, due) = catching_up.told(&status(&["a", "b"], true), at(1_500));
        assert_eq!((shown, due), (status(&[], false), Some(at(2_000))));
        let (shown, due) = catching_up.shown(&status(&["a", "b"], true), at(2_000));
        assert_eq!((shown, due), (status(&["a"], true), Some(at(3_500))));
        let (shown, due) = catching_up.told(&status(&["b"], false), at(2_001));
        assert_eq!((shown, due), (status(&[], false), Some(at(3_500))));
        let (shown, due) = catching_up.shown(&status(&["b"], false), at(3_500));
        assert_eq!((shown, due), (status(&["b"], false), None));
    }

    #[test]
    fn a_break_starts_the_wait_again() {
        let mut catching_up = CatchingUp::default();
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        catching_up.told(&status(&["a"], false), start);
        catching_up.told(&status(&[], false), at(1_900));
        let (shown, due) = catching_up.told(&status(&["a"], false), at(2_000));
        assert_eq!((shown, due), (status(&[], false), Some(at(4_000))));
    }

    #[test]
    fn notices_are_shown_without_a_wait() {
        let mut status = status(&["a"], false);
        status.notices.push(notice());
        let (shown, _) = CatchingUp::default().told(&status, Instant::now());
        assert_eq!(shown.notices, status.notices);
        assert!(shown.catching_up_group_ids_hex.is_empty());
    }

    fn notice() -> marmot_app::HistoryNotice {
        marmot_app::HistoryNotice {
            notice_id: "id".to_owned(),
            cause: marmot_app::HistoryNoticeCause::BeforeRejoin,
            group_id_hex: Some("a".to_owned()),
            parked_at_ms: None,
        }
    }

    fn alice() -> ScopeAccount {
        ScopeAccount {
            account_ref: "alice".to_owned(),
            account_id_hex: "aa".to_owned(),
        }
    }

    fn changed(id: &str) -> MarmotAppEvent {
        MarmotAppEvent::RecoveryStatusChanged {
            account_id_hex: id.to_owned(),
            account_label: "alice".to_owned(),
        }
    }

    /// Events as they are sent to it, and an answer for each read it is expected to make. Any other panics.
    struct Script {
        events: mpsc::UnboundedReceiver<MarmotAppEvent>,
        answers: VecDeque<Result<AccountRecoveryStatus, AppError>>,
    }

    impl Recovery for Script {
        async fn event(&mut self) -> Option<MarmotAppEvent> {
            self.events.recv().await
        }

        async fn read(&mut self, account_ref: &str) -> Result<AccountRecoveryStatus, AppError> {
            assert_eq!(account_ref, "alice");
            self.answers.pop_front().expect("a read the test expects")
        }
    }

    /// The events' sender, the source, and what it shows at first.
    async fn follow(
        answers: Vec<Result<AccountRecoveryStatus, AppError>>,
    ) -> (
        mpsc::UnboundedSender<MarmotAppEvent>,
        RecoverySource<Script>,
        AccountRecoveryStatus,
    ) {
        let (sender, events) = mpsc::unbounded_channel();
        let script = Script {
            events,
            answers: answers.into(),
        };
        let opened = RecoverySource::follow(script, alice()).await;
        let (source, shown) = opened.expect("open");
        (sender, source, shown)
    }

    async fn update(source: &mut RecoverySource<Script>) -> AccountRecoveryStatus {
        match source.recv().await {
            Received::Item(status) => status,
            _ => panic!("not an update"),
        }
    }

    /// Nothing comes for longer than anything waits.
    async fn silent(source: &mut RecoverySource<Script>) {
        let update = tokio::time::timeout(SHOW_DELAY * 5, source.recv());
        assert!(update.await.is_err(), "an update");
    }

    #[tokio::test(start_paused = true)]
    async fn an_event_is_read_again_and_its_notice_sent() {
        let mut with_notice = status(&[], false);
        with_notice.notices.push(notice());
        let answers = vec![
            Ok(status(&[], false)),
            Ok(with_notice.clone()),
            // The read after an update, and the one for the event that came meanwhile.
            Ok(status(&[], false)),
            Ok(status(&[], false)),
            Ok(status(&[], false)),
        ];
        let (events, mut source, shown) = follow(answers).await;
        assert_eq!(shown, status(&[], false));
        events.send(changed("aa")).expect("send");
        assert_eq!(update(&mut source).await, with_notice);
        events.send(changed("aa")).expect("send");
        assert_eq!(update(&mut source).await, status(&[], false));
        drop(events);
        assert!(matches!(source.recv().await, Received::Ended(None)));
        assert!(source.recovery.answers.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_change_whose_event_was_lost_is_read_after_an_update() {
        let answers = vec![Ok(status(&["a"], true)), Ok(status(&[], false))];
        let (_events, mut source, _) = follow(answers).await;
        assert_eq!(update(&mut source).await, status(&["a"], true));
        // While the page held that update, MDK finished, and the event that said so was dropped: none comes.
        assert_eq!(update(&mut source).await, status(&[], false));
        assert!(source.recovery.answers.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn another_accounts_event_is_not_read() {
        // A second read would panic: there is no answer for it.
        let (events, mut source, _) = follow(vec![Ok(status(&[], false))]).await;
        events.send(changed("bb")).expect("send");
        silent(&mut source).await;
        assert!(source.recovery.events.is_empty(), "it was taken");
    }

    #[tokio::test(start_paused = true)]
    async fn a_failed_read_keeps_the_last_status() {
        let mut with_notice = status(&["a"], false);
        with_notice.notices.push(notice());
        let answers = vec![
            Ok(with_notice.clone()),
            Err(AppError::Hex(hex::FromHexError::OddLength)),
            // The read after the update.
            Ok(with_notice.clone()),
            Ok(status(&[], false)),
        ];
        let (events, mut source, shown) = follow(answers).await;
        assert_eq!(shown.notices, with_notice.notices);
        events.send(changed("aa")).expect("send");
        // The chat still appears when its time is up, and the notice stays.
        assert_eq!(update(&mut source).await, with_notice);
        assert_eq!(source.recovery.answers.len(), 2, "the failed read was made");
        silent(&mut source).await;
        events.send(changed("aa")).expect("send");
        assert_eq!(update(&mut source).await, status(&[], false));
    }

    #[tokio::test(start_paused = true)]
    async fn an_update_comes_when_the_two_seconds_are_up() {
        let start = Instant::now();
        let first = Ok(status(&["a"], true));
        let after_the_update = Ok(status(&["a"], true));
        let (_events, mut source, shown) = follow(vec![first, after_the_update]).await;
        assert_eq!(shown, status(&[], false));
        assert_eq!(update(&mut source).await, status(&["a"], true));
        assert_eq!(start.elapsed(), SHOW_DELAY);
        silent(&mut source).await;
    }

    #[test]
    fn only_the_accounts_own_changes_are_read_again() {
        let account = alice();
        let label = || "alice".to_owned();
        assert!(concerns(&changed("AA"), &account));
        assert!(!concerns(&changed("bb"), &account));
        let notices = MarmotAppEvent::HistoryNoticesChanged {
            account_id_hex: "aa".to_owned(),
            account_label: label(),
        };
        assert!(concerns(&notices, &account));
        let devices = MarmotAppEvent::LinkedDevicesChanged {
            account_id_hex: "aa".to_owned(),
            account_label: label(),
        };
        assert!(!concerns(&devices, &account));
    }
}
