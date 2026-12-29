// SPDX-License-Identifier: AGPL-3.0-only
// The cases of whitenoise-ios/whitenoise-iosTests/BackgroundRuntimeSuspensionTaskTests.swift and
// AppContainerConfigTests.swift, and the suspension rules of RuntimeLifecycle.swift.
//! The plugin's rules over a scripted system, and over the real runtime without relays.

use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use marmot_app::MarmotRootRuntimeLease;
use tokio::{
    runtime::Handle,
    sync::{Semaphore, watch},
};

use super::{
    app_group,
    background_task::{BackgroundTask, BackgroundTasks, ExpirationHandler},
    scene::{Lifecycle, ScenePhase, SceneRuntimeAction},
};
use crate::runtime::{
    MarmotHost, RuntimeError, RuntimeErrorCode, RuntimeHost, RuntimeOwner, RuntimePhase,
    testing::{self, MemorySecretStore},
};

/// What happened, in order, in the system and in the runtime's host.
type Log = Arc<Mutex<Vec<String>>>;

fn lines(log: &Log) -> Vec<String> {
    log.lock().unwrap().clone()
}

fn count(log: &Log, start: &str) -> usize {
    lines(log).iter().filter(|l| l.starts_with(start)).count()
}

/// A task's expiration handler, as the fake system keeps it.
type Expiring = Arc<dyn Fn() + Send + Sync>;

#[derive(Clone, Default)]
struct FakeSystem {
    log: Log,
    refuses: bool,
    expires_at_once: bool,
    handlers: Arc<Mutex<Vec<Expiring>>>,
    /// A storage root that must be free when a task ends.
    root: Option<PathBuf>,
    /// How many tasks have ended, for tests that wait for it.
    ends: watch::Sender<usize>,
    /// The main thread: one piece of work at a time, as on iOS. On a runtime with several threads, work sent from two
    /// of them would otherwise run at once, which no phone does (#496).
    main: Arc<Mutex<()>>,
}

impl FakeSystem {
    /// On the main thread, as iOS calls expiration handlers. Not under the handlers' lock: a handler can begin another
    /// task.
    fn expire(&self, task: usize) {
        let handler = self.handlers.lock().unwrap()[task].clone();
        self.main(handler.as_ref());
    }

    /// Runs `work` on the main thread, for what the app does there (`Lifecycle::handle`).
    fn main<T>(&self, work: impl FnOnce() -> T) -> T {
        let _main = self.main.lock().unwrap_or_else(PoisonError::into_inner);
        work()
    }
}

impl BackgroundTasks for FakeSystem {
    fn begin(&self, name: &'static str, expired: ExpirationHandler) -> Option<usize> {
        if self.refuses {
            self.log.lock().unwrap().push("refused".to_owned());
            return None;
        }
        if self.expires_at_once {
            expired();
        }
        let mut handlers = self.handlers.lock().unwrap();
        handlers.push(Arc::from(expired));
        let id = handlers.len();
        self.log.lock().unwrap().push(format!("begin {id} {name}"));
        Some(id)
    }

    fn end(&self, id: usize) {
        let locked = match &self.root {
            Some(root) if MarmotRootRuntimeLease::try_acquire(root).is_err() => " locked",
            _ => "",
        };
        self.log.lock().unwrap().push(format!("end {id}{locked}"));
        self.ends.send_modify(|ends| *ends += 1);
    }

    /// At once, on the thread that asks, but one at a time.
    fn on_main(&self, work: Box<dyn FnOnce() + Send>) {
        self.main(work);
    }
}

#[derive(Clone)]
struct FakeHost {
    log: Log,
    fails: bool,
    start_gate: Arc<Semaphore>,
    close_gate: Arc<Semaphore>,
}

impl FakeHost {
    fn new(log: &Log) -> Self {
        Self {
            log: log.clone(),
            fails: false,
            start_gate: Arc::new(Semaphore::new(1_000)),
            close_gate: Arc::new(Semaphore::new(1_000)),
        }
    }
}

impl RuntimeHost for FakeHost {
    type Runtime = ();

    async fn open(&self) -> Result<(), RuntimeError> {
        self.log.lock().unwrap().push("open".to_owned());
        if self.fails {
            return Err(RuntimeErrorCode::Io.into());
        }
        Ok(())
    }

    async fn start(&self, _runtime: &()) -> Result<(), RuntimeError> {
        self.start_gate.acquire().await.expect("gate").forget();
        Ok(())
    }

    async fn close(&self, _runtime: ()) {
        self.close_gate.acquire().await.expect("gate").forget();
        self.log.lock().unwrap().push("close".to_owned());
    }
}

struct App {
    log: Log,
    system: FakeSystem,
    owner: RuntimeOwner<FakeHost>,
    lifecycle: Lifecycle<FakeHost, FakeSystem>,
    /// Whether the system holds a call (the core's `calls::phone`, `held`).
    calls: watch::Sender<bool>,
    /// Whether a radio carries the messages (`radio::background`).
    radio: watch::Sender<bool>,
}

fn app(host: FakeHost) -> App {
    let log = host.log.clone();
    let system = FakeSystem {
        log: log.clone(),
        ..FakeSystem::default()
    };
    with_system(host, system)
}

fn with_system(host: FakeHost, system: FakeSystem) -> App {
    let log = host.log.clone();
    let owner = RuntimeOwner::new(host);
    let calls = watch::Sender::new(false);
    let radio = watch::Sender::new(false);
    let lifecycle = Lifecycle::new(
        owner.clone(),
        system.clone(),
        calls.subscribe(),
        radio.subscribe(),
        Handle::current(),
    );
    App {
        log,
        system,
        owner,
        lifecycle,
        calls,
        radio,
    }
}

/// Lets every other task run until it waits.
async fn settle() {
    for _ in 0..50 {
        tokio::task::yield_now().await;
    }
}

const BEGIN: &str = "begin 1 Suspend Marmot runtime";

mod scenes {
    use super::*;

    #[test]
    fn only_the_background_suspends_and_only_activity_activates() {
        let resolve = |phase| SceneRuntimeAction::resolve(phase, false, false);
        assert_eq!(resolve(ScenePhase::Active), SceneRuntimeAction::Activate);
        assert_eq!(
            resolve(ScenePhase::Inactive),
            SceneRuntimeAction::RemainInactive
        );
        assert_eq!(resolve(ScenePhase::Background), SceneRuntimeAction::Suspend);
    }

    #[test]
    fn a_call_the_system_holds_keeps_the_runtime_in_the_background_only() {
        // With or without the radio: the call comes first.
        for radio_holds in [false, true] {
            let resolve = |phase| SceneRuntimeAction::resolve(phase, true, radio_holds);
            assert_eq!(resolve(ScenePhase::Active), SceneRuntimeAction::Activate);
            assert_eq!(
                resolve(ScenePhase::Inactive),
                SceneRuntimeAction::RemainInactive
            );
            assert_eq!(
                resolve(ScenePhase::Background),
                SceneRuntimeAction::KeepForCall
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_task_begins_before_the_close_and_ends_after_it() {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(lines(&app.log), ["open", BEGIN, "close", "end 1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn an_active_app_has_its_runtime_again_under_a_new_generation() {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        app.lifecycle.handle(ScenePhase::Inactive);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        let state = app.owner.state();
        assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 2));
    }

    #[tokio::test(start_paused = true)]
    async fn face_id_and_the_app_switcher_leave_the_runtime_open() {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        app.lifecycle.handle(ScenePhase::Inactive);
        settle().await;
        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        assert_eq!(lines(&app.log), ["open"]);
        assert_eq!(app.owner.state().generation, 1);
    }

    #[tokio::test(start_paused = true)]
    async fn the_first_active_phase_joins_the_start_of_the_launch() {
        let app = app(FakeHost::new(&Log::default()));
        let starting = tokio::spawn(app.owner.start());
        app.lifecycle.handle(ScenePhase::Active);
        starting.await.expect("join").expect("start");
        settle().await;
        assert_eq!(lines(&app.log), ["open"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_launch_into_the_background_opens_nothing_until_the_app_is_active() {
        let app = app(FakeHost::new(&Log::default()));
        let starting = tokio::spawn(app.owner.start());
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        assert!(starting.await.expect("join").is_err());
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(lines(&app.log), [BEGIN, "end 1"]);
        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
    }

    #[tokio::test(start_paused = true)]
    async fn leaving_during_the_start_holds_the_task_until_what_it_opened_is_closed() {
        let host = FakeHost {
            start_gate: Arc::new(Semaphore::new(0)),
            ..FakeHost::new(&Log::default())
        };
        let gate = host.start_gate.clone();
        let app = app(host);
        let starting = tokio::spawn(app.owner.start());
        settle().await;
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        assert_eq!(lines(&app.log), ["open", BEGIN]);
        gate.add_permits(1);
        settle().await;
        assert!(starting.await.expect("join").is_err());
        assert_eq!(lines(&app.log), ["open", BEGIN, "close", "end 1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn work_under_way_delays_the_close_by_two_seconds_at_most() {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        let _lease = app.owner.lease().expect("lease");
        app.lifecycle.handle(ScenePhase::Background);
        // On the paused clock: these sleeps move Tokio's time when nothing else can run, however slow the machine is.
        tokio::time::sleep(Duration::from_millis(1_900)).await;
        assert_eq!(lines(&app.log), ["open", BEGIN]);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(lines(&app.log), ["open", BEGIN, "close", "end 1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn coming_back_while_work_drains_keeps_the_runtime_and_ends_the_task() {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        let _lease = app.owner.lease().expect("lease");
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
        assert_eq!(lines(&app.log), ["open", BEGIN, "end 1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_last_of_quick_switches_counts() {
        use ScenePhase::{Active, Background};
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        for phase in [Background, Active, Background, Active, Background] {
            app.lifecycle.handle(phase);
        }
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(count(&app.log, "open"), count(&app.log, "close"));
        assert_eq!(count(&app.log, "begin"), 3);
        assert_eq!(count(&app.log, "end"), 3);

        for phase in [Active, Background, Active] {
            app.lifecycle.handle(phase);
        }
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
        assert_eq!(count(&app.log, "open"), count(&app.log, "close") + 1);
        assert_eq!(count(&app.log, "begin"), count(&app.log, "end"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_failure_waits_for_the_user_through_background_and_foreground() {
        let app = app(FakeHost {
            fails: true,
            ..FakeHost::new(&Log::default())
        });
        app.owner.start().await.expect_err("fails");
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Failed);
        assert_eq!(lines(&app.log), ["open", BEGIN, "end 1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn what_the_page_opens_in_the_background_is_closed_again() {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        let _ = app.owner.lease_for_user().await;
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(count(&app.log, "open"), count(&app.log, "close"));
        assert!(count(&app.log, "begin") >= 2);
        assert_eq!(count(&app.log, "begin"), count(&app.log, "end"));

        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
    }

    /// The runtime never left `Running`, so no state was sent.
    #[tokio::test(start_paused = true)]
    async fn what_the_page_asks_for_before_the_suspension_runs_does_not_keep_it_open() {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        settle().await;
        app.lifecycle.handle(ScenePhase::Background);
        drop(app.owner.lease_for_user().await);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(count(&app.log, "open"), count(&app.log, "close"));
        assert_eq!(
            lines(&app.log),
            [
                "open",
                BEGIN,
                "begin 2 Suspend Marmot runtime",
                "end 1",
                "close",
                "end 2",
            ]
        );
        assert_eq!(count(&app.log, "begin"), count(&app.log, "end"));

        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
    }

    /// Asked for while the databases close: they open again only to be closed, with a task held throughout.
    #[tokio::test(start_paused = true)]
    async fn what_the_page_asks_for_during_the_close_never_runs_without_a_task() {
        let host = FakeHost {
            close_gate: Arc::new(Semaphore::new(0)),
            ..FakeHost::new(&Log::default())
        };
        let gate = host.close_gate.clone();
        let app = app(host);
        app.owner.start().await.expect("start");
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        let asking = tokio::spawn({
            let owner = app.owner.clone();
            async move { owner.lease_for_user().await.map(drop) }
        });
        settle().await;
        gate.add_permits(1_000);
        settle().await;
        let _ = asking.await.expect("join");
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(count(&app.log, "open"), count(&app.log, "close"));
        let (mut open, mut held) = (0, 0);
        for line in lines(&app.log) {
            match line.split(' ').next() {
                Some("open") => open += 1,
                Some("close") => open -= 1,
                Some("begin") => held += 1,
                Some("end") => {
                    held -= 1;
                    assert!(held > 0 || open == 0, "{:?}", lines(&app.log));
                }
                _ => {}
            }
        }
        assert_eq!(held, 0);
    }

    #[tokio::test(start_paused = true)]
    async fn the_runtime_is_closed_also_when_ios_gives_no_time() {
        let log = Log::default();
        let system = FakeSystem {
            log: log.clone(),
            refuses: true,
            ..FakeSystem::default()
        };
        let app = with_system(FakeHost::new(&log), system);
        app.owner.start().await.expect("start");
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        assert_eq!(lines(&app.log), ["open", "refused", "close"]);
    }

    /// #489: the lifecycle's own tasks run late, on a busy machine. The start's `Running` reaches `keep_closed` only
    /// after the app left, while the suspension is under way: that suspension closes the runtime, and no second task
    /// begins. Here the lifecycle runs on a runtime of its own that runs only when the test drives it.
    #[test]
    fn a_start_seen_late_after_the_app_left_begins_no_second_suspension() {
        let build = || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("runtime")
        };
        let (main, late) = (build(), build());
        let host = FakeHost::new(&Log::default());
        let log = host.log.clone();
        let system = FakeSystem {
            log: log.clone(),
            ..FakeSystem::default()
        };
        let owner = RuntimeOwner::new(host);
        let lifecycle = Lifecycle::new(
            owner.clone(),
            system,
            watch::Sender::new(false).subscribe(),
            watch::Sender::new(false).subscribe(),
            late.handle().clone(),
        );
        main.block_on(owner.start()).expect("start");
        lifecycle.handle(ScenePhase::Background);
        late.block_on(settle());
        assert_eq!(owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(lines(&log), ["open", BEGIN, "close", "end 1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn time_that_is_over_ends_the_task_once_while_the_close_goes_on() {
        let host = FakeHost {
            close_gate: Arc::new(Semaphore::new(0)),
            ..FakeHost::new(&Log::default())
        };
        let gate = host.close_gate.clone();
        let app = app(host);
        app.owner.start().await.expect("start");
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        app.system.expire(0);
        assert_eq!(lines(&app.log), ["open", BEGIN, "end 1"]);
        gate.add_permits(1);
        settle().await;
        assert_eq!(lines(&app.log), ["open", BEGIN, "end 1", "close"]);
    }
}

/// #1065: a call that rings in CallKit or goes on keeps the runtime open in the background, and its end suspends it.
mod calls {
    use super::*;

    const KEEP: &str = "begin 1 Keep Marmot runtime for a call";
    const SUSPEND_2: &str = "begin 2 Suspend Marmot runtime";

    async fn in_a_call_in_the_background() -> App {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        app.calls.send_replace(true);
        settle().await;
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        app
    }

    #[tokio::test(start_paused = true)]
    async fn the_runtime_stays_open_while_the_call_rings_or_goes_on_in_the_background() {
        let app = in_a_call_in_the_background().await;
        tokio::time::sleep(Duration::from_secs(60)).await;
        let state = app.owner.state();
        assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 1));
        assert_eq!(lines(&app.log), ["open", KEEP]);
    }

    /// The lock screen's Answer reaches the call as a command on the runtime (the core's `calls::phone`, `act`); the
    /// page's commands do the same. Neither is closed again while the call is held.
    #[tokio::test(start_paused = true)]
    async fn an_answer_from_the_lock_screen_finds_the_runtime_and_keeps_it() {
        let app = in_a_call_in_the_background().await;
        let lease = app.owner.lease_for_user().await.expect("a lease");
        drop(lease);
        settle().await;
        assert!(app.owner.lease().is_ok());
        let state = app.owner.state();
        assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 1));
        assert_eq!(count(&app.log, "close"), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn the_end_of_the_call_suspends_it_and_the_task_ends_after_the_close() {
        let app = in_a_call_in_the_background().await;
        app.calls.send_replace(false);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        // The suspension's task begins before the call's ends: the app has time until the root is free.
        assert_eq!(
            lines(&app.log),
            ["open", KEEP, SUSPEND_2, "end 1", "close", "end 2"]
        );

        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        let state = app.owner.state();
        assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 2));
    }

    #[tokio::test(start_paused = true)]
    async fn after_the_call_what_the_page_opens_in_the_background_is_closed_again() {
        let app = in_a_call_in_the_background().await;
        app.calls.send_replace(false);
        settle().await;
        let _ = app.owner.lease_for_user().await;
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(count(&app.log, "open"), count(&app.log, "close"));
        assert_eq!(count(&app.log, "begin"), count(&app.log, "end"));
    }

    #[tokio::test(start_paused = true)]
    async fn back_in_the_app_during_the_call_ends_the_task_and_the_call_s_end_changes_nothing() {
        let app = in_a_call_in_the_background().await;
        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        assert_eq!(lines(&app.log), ["open", KEEP, "end 1"]);
        app.calls.send_replace(false);
        settle().await;
        let state = app.owner.state();
        assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 1));
        assert_eq!(lines(&app.log), ["open", KEEP, "end 1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_call_held_after_the_app_left_does_not_bring_the_runtime_back() {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        app.calls.send_replace(true);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(lines(&app.log), ["open", BEGIN, "close", "end 1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_second_trip_to_the_background_during_the_call_holds_one_task() {
        use ScenePhase::{Active, Background};
        let app = in_a_call_in_the_background().await;
        for phase in [Active, Background, Active, Background] {
            app.lifecycle.handle(phase);
        }
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
        assert_eq!(count(&app.log, "begin"), count(&app.log, "end") + 1);
        app.calls.send_replace(false);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(count(&app.log, "begin"), count(&app.log, "end"));
        assert_eq!(count(&app.log, "open"), count(&app.log, "close"));
    }

    /// #496: launched in the background for a call that ends at once (a caller who hangs up). The start's `Running`
    /// reaches `keep_closed` only after the call ended, and its suspension reaches the main thread before the call's end
    /// does: the call's end finds the suspension asked for, and begins no second one. The lifecycle runs on a runtime of
    /// its own, polled only when the test drives it, so the order is the same on every machine.
    #[test]
    fn a_call_that_ends_after_a_late_start_begins_one_suspension() {
        let build = || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("runtime")
        };
        let (main, late) = (build(), build());
        let host = FakeHost::new(&Log::default());
        let log = host.log.clone();
        let system = FakeSystem {
            log: log.clone(),
            ..FakeSystem::default()
        };
        let owner = RuntimeOwner::new(host);
        let calls = watch::Sender::new(false);
        let lifecycle = Lifecycle::new(
            owner.clone(),
            system,
            calls.subscribe(),
            watch::Sender::new(false).subscribe(),
            late.handle().clone(),
        );
        main.block_on(owner.start()).expect("start");
        calls.send_replace(true);
        lifecycle.handle(ScenePhase::Background);
        calls.send_replace(false);
        // `keep_closed` was spawned first, so it runs first; the call's end comes after the close.
        late.block_on(settle());
        assert_eq!(owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(
            lines(&log),
            ["open", KEEP, SUSPEND_2, "close", "end 2", "end 1"]
        );
    }
}

/// A call and the radio in one background: the call keeps the runtime for as long as it lasts, the radio for as long as
/// iOS gives time, and the runtime is suspended when neither keeps it.
mod calls_and_radio {
    use super::*;

    const CALL: &str = "begin 1 Keep Marmot runtime for a call";
    const RADIO: &str = "begin 2 Keep Marmot runtime for the radio";

    async fn in_a_call_with_the_radio() -> App {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        app.calls.send_replace(true);
        app.radio.send_replace(true);
        settle().await;
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        app
    }

    #[tokio::test(start_paused = true)]
    async fn the_end_of_the_call_keeps_the_runtime_for_the_radio_until_that_ends() {
        let app = in_a_call_with_the_radio().await;
        // The radio's time runs from the moment the app left.
        assert_eq!(lines(&app.log), ["open", CALL, RADIO]);
        app.calls.send_replace(false);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
        assert_eq!(lines(&app.log), ["open", CALL, RADIO, "end 1"]);

        app.radio.send_replace(false);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(
            lines(&app.log),
            [
                "open",
                CALL,
                RADIO,
                "end 1",
                "begin 3 Suspend Marmot runtime",
                "end 2",
                "close",
                "end 3",
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn the_end_of_the_call_after_the_radio_s_time_is_over_suspends_it() {
        let app = in_a_call_with_the_radio().await;
        app.system.expire(1);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
        assert_eq!(lines(&app.log), ["open", CALL, RADIO, "end 2"]);
        app.calls.send_replace(false);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(
            lines(&app.log),
            [
                "open",
                CALL,
                RADIO,
                "end 2",
                "begin 3 Suspend Marmot runtime",
                "end 1",
                "close",
                "end 3",
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_radio_that_stops_or_runs_out_of_time_during_a_call_leaves_the_runtime_open() {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        app.radio.send_replace(true);
        settle().await;
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        // A call rings after the app left with the radio: CallKit's Answer finds the runtime open.
        app.calls.send_replace(true);
        settle().await;
        app.system.expire(0);
        settle().await;
        drop(app.owner.lease_for_user().await.expect("a lease"));
        settle().await;
        let state = app.owner.state();
        assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 1));
        assert_eq!(count(&app.log, "close"), 0);

        // The call ends with nothing else to keep the runtime: it is suspended, and every task ends.
        app.calls.send_replace(false);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(count(&app.log, "open"), count(&app.log, "close"));
        assert_eq!(count(&app.log, "begin"), count(&app.log, "end"));
    }

    #[tokio::test(start_paused = true)]
    async fn the_radio_s_end_during_a_call_changes_nothing_until_the_call_ends() {
        let app = in_a_call_with_the_radio().await;
        app.radio.send_replace(false);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
        assert_eq!(lines(&app.log), ["open", CALL, RADIO, "end 2"]);
        app.calls.send_replace(false);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(count(&app.log, "begin"), count(&app.log, "end"));
    }
}

/// While a radio carries the messages (its link is up and no relay is reachable) the runtime stays open in the
/// background, within the time iOS gives (#1069).
mod radio {
    use super::*;

    const KEEP: &str = "begin 1 Keep Marmot runtime for the radio";
    const SUSPEND: &str = "begin 2 Suspend Marmot runtime";

    async fn kept() -> App {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        app.radio.send_replace(true);
        settle().await;
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        app
    }

    #[test]
    fn the_background_keeps_the_runtime_only_while_a_radio_carries_the_messages() {
        let resolve = |phase, radio_holds| SceneRuntimeAction::resolve(phase, false, radio_holds);
        assert_eq!(
            resolve(ScenePhase::Background, true),
            SceneRuntimeAction::KeepForRadio
        );
        assert_eq!(
            resolve(ScenePhase::Background, false),
            SceneRuntimeAction::Suspend
        );
        assert_eq!(
            resolve(ScenePhase::Active, true),
            SceneRuntimeAction::Activate
        );
        assert_eq!(
            resolve(ScenePhase::Inactive, true),
            SceneRuntimeAction::RemainInactive
        );
    }

    #[tokio::test(start_paused = true)]
    async fn leaving_while_a_radio_carries_the_messages_keeps_the_runtime_with_a_task() {
        let app = kept().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
        assert_eq!(lines(&app.log), ["open", KEEP]);
    }

    #[tokio::test(start_paused = true)]
    async fn what_the_page_asks_for_while_kept_stays_open() {
        let app = kept().await;
        drop(app.owner.lease_for_user().await.expect("lease"));
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
        assert_eq!(lines(&app.log), ["open", KEEP]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_relay_back_or_the_link_gone_suspends_before_the_task_ends() {
        let app = kept().await;
        app.radio.send_replace(false);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(
            lines(&app.log),
            ["open", KEEP, SUSPEND, "end 1", "close", "end 2"]
        );
    }

    /// iOS runs a `bluetooth-central` app only for moments, and kills one it suspends with the files locked.
    #[tokio::test(start_paused = true)]
    async fn when_ioss_time_is_over_the_runtime_is_suspended_before_the_task_ends() {
        let app = kept().await;
        app.system.expire(0);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(
            lines(&app.log),
            ["open", KEEP, SUSPEND, "end 1", "close", "end 2"]
        );

        // The radio still carries them, but the runtime stays closed until the app is active.
        drop(app.owner.lease_for_user().await);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(count(&app.log, "open"), count(&app.log, "close"));
        assert_eq!(count(&app.log, "begin"), count(&app.log, "end"));

        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
    }

    #[tokio::test(start_paused = true)]
    async fn without_time_from_ios_the_runtime_is_suspended_at_once() {
        let log = Log::default();
        let system = FakeSystem {
            log: log.clone(),
            refuses: true,
            ..FakeSystem::default()
        };
        let app = with_system(FakeHost::new(&log), system);
        app.owner.start().await.expect("start");
        app.radio.send_replace(true);
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(lines(&app.log), ["open", "refused", "refused", "close"]);
    }

    #[tokio::test(start_paused = true)]
    async fn coming_back_ends_the_task_and_keeps_the_same_runtime() {
        let app = kept().await;
        app.lifecycle.handle(ScenePhase::Inactive);
        app.lifecycle.handle(ScenePhase::Active);
        settle().await;
        let state = app.owner.state();
        assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 1));
        assert_eq!(lines(&app.log), ["open", KEEP, "end 1"]);

        // In front, the radio's word changes nothing.
        app.radio.send_replace(false);
        settle().await;
        assert_eq!(lines(&app.log), ["open", KEEP, "end 1"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_radio_that_starts_carrying_after_the_suspension_opens_nothing() {
        let app = app(FakeHost::new(&Log::default()));
        app.owner.start().await.expect("start");
        app.lifecycle.handle(ScenePhase::Background);
        settle().await;
        app.radio.send_replace(true);
        settle().await;
        drop(app.owner.lease_for_user().await);
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Suspended);
        assert_eq!(count(&app.log, "open"), count(&app.log, "close"));
        assert_eq!(count(&app.log, "begin"), count(&app.log, "end"));
        assert_eq!(count(&app.log, "begin 1 Keep"), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn leaving_again_keeps_again() {
        use ScenePhase::{Active, Background};
        let app = kept().await;
        for phase in [Active, Background, Active, Background] {
            app.lifecycle.handle(phase);
        }
        settle().await;
        assert_eq!(app.owner.state().phase, RuntimePhase::Running);
        assert_eq!(count(&app.log, "begin"), 3);
        assert_eq!(count(&app.log, "end"), 2);
        assert_eq!(count(&app.log, "close"), 0);
    }

    /// The real runtime: its App Group root stays locked while kept, and is free when the task ends.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_root_is_free_when_the_radios_task_ends() {
        let container = tempfile::tempdir().expect("temporary directory");
        let root = container.path().join("Marmot");
        let system = FakeSystem {
            root: Some(root.clone()),
            ..FakeSystem::default()
        };
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let owner = RuntimeOwner::new(MarmotHost::new(Some(container.path().to_owned()), config));
        let radio = watch::Sender::new(true);
        let lifecycle = Lifecycle::new(
            owner.clone(),
            system.clone(),
            watch::Sender::new(false).subscribe(),
            radio.subscribe(),
            Handle::current(),
        );
        owner.start().await.expect("start");

        // Kept or suspended is decided in `handle`, on the main thread: a suspension would be asked for by now.
        system.main(|| lifecycle.handle(ScenePhase::Background));
        assert!(owner.is_wanted());
        assert_eq!(owner.state().phase, RuntimePhase::Running);
        assert!(MarmotRootRuntimeLease::try_acquire(&root).is_err());

        system.expire(0);
        the_app_group::until(
            "both tasks end",
            system.ends.subscribe(),
            |ends| *ends >= 2,
            &system.log,
        )
        .await;
        // The radio's task ends on the main thread right after the suspension's begins, while the close runs on another
        // thread: the root is locked then, unless that thread got there first (#496). The suspension's task ends after
        // the close, on the main thread, with the root free.
        let log = lines(&system.log);
        assert_eq!(log.len(), 4, "{log:?}");
        assert_eq!(
            [
                log[0].as_str(),
                log[1].as_str(),
                log[2].trim_end_matches(" locked"),
                log[3].as_str(),
            ],
            [
                "begin 1 Keep Marmot runtime for the radio",
                "begin 2 Suspend Marmot runtime",
                "end 1",
                "end 2",
            ],
            "{log:?}"
        );
        owner.shut_down().await;
    }
}

mod background_tasks {
    use super::*;

    #[test]
    fn a_task_is_active_until_it_ends_and_ends_once() {
        let system = FakeSystem::default();
        let task = BackgroundTask::begin(Arc::new(system.clone()), "Valid");
        assert!(task.is_active());
        task.end_if_needed();
        assert!(!task.is_active());
        task.end_if_needed();
        system.expire(0);
        assert_eq!(lines(&system.log), ["begin 1 Valid", "end 1"]);
    }

    #[test]
    fn a_task_ios_refuses_is_not_active_and_is_not_ended() {
        let system = FakeSystem {
            refuses: true,
            ..FakeSystem::default()
        };
        let task = BackgroundTask::begin(Arc::new(system.clone()), "Invalid");
        assert!(!task.is_active());
        task.end_if_needed();
        assert_eq!(lines(&system.log), ["refused"]);
    }

    #[test]
    fn a_task_that_expires_before_its_id_is_known_is_ended() {
        let system = FakeSystem {
            expires_at_once: true,
            ..FakeSystem::default()
        };
        let task = BackgroundTask::begin(Arc::new(system.clone()), "Late");
        assert!(!task.is_active());
        assert_eq!(lines(&system.log), ["begin 1 Late", "end 1"]);
    }
}

mod the_app_group {
    use super::*;

    fn base(identifier: Option<&str>, container: Option<&Path>) -> Option<PathBuf> {
        app_group::app_data(identifier.map(str::to_owned), |asked| {
            assert_eq!(Some(asked), identifier);
            container.map(Path::to_owned)
        })
    }

    #[test]
    fn holds_a_folder_of_this_product() {
        let found = base(
            Some("group.dk.alexandra.peoples.chat"),
            Some(Path::new("/group")),
        );
        assert_eq!(found, Some(PathBuf::from("/group/peoples.chat")));
    }

    #[tokio::test]
    async fn without_a_container_nothing_is_opened_elsewhere() {
        let missing = [
            base(None, Some(Path::new("/group"))),
            base(Some(""), Some(Path::new("/group"))),
            base(Some("group.dk.alexandra.peoples.chat"), None),
        ];
        for app_data in missing {
            assert_eq!(app_data, None);
            let config = testing::config(Vec::new(), MemorySecretStore::default());
            let opened = MarmotHost::new(app_data, config).open().await.map(|_| ());
            assert_eq!(opened, Err(RuntimeErrorCode::StorageRootUnavailable.into()));
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn its_root_is_free_when_the_task_ends_and_opens_again() {
        let container = tempfile::tempdir().expect("temporary directory");
        let app_data = base(Some("group"), Some(container.path())).expect("a folder");
        let root = container.path().join("peoples.chat/Marmot");
        let system = FakeSystem {
            root: Some(root.clone()),
            ..FakeSystem::default()
        };
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data), config));
        let lifecycle = Lifecycle::new(
            owner.clone(),
            system.clone(),
            watch::Sender::new(false).subscribe(),
            watch::Sender::new(false).subscribe(),
            Handle::current(),
        );
        owner.start().await.expect("start");
        assert!(MarmotRootRuntimeLease::try_acquire(&root).is_err());
        let spent = owner.lease().expect("lease").clone();

        system.main(|| lifecycle.handle(ScenePhase::Background));
        until(
            "the task ends",
            system.ends.subscribe(),
            |ends| *ends >= 1,
            &system.log,
        )
        .await;
        assert_eq!(lines(&system.log), [BEGIN, "end 1"]);
        assert!(spent.runtime.storage_is_closed());

        system.main(|| lifecycle.handle(ScenePhase::Active));
        until(
            "the runtime runs again",
            owner.subscribe(),
            |state| state.phase == RuntimePhase::Running,
            &system.log,
        )
        .await;
        assert_eq!(owner.state().generation, 2);
        assert!(!owner.lease().expect("lease").runtime.storage_is_closed());
        owner.shut_down().await;
    }

    /// #1065: kept open for a call, the root is locked; when the call ends in the background it is free before the last
    /// task ends.
    #[tokio::test(flavor = "multi_thread")]
    async fn its_root_kept_for_a_call_is_free_when_the_task_after_the_call_ends() {
        let container = tempfile::tempdir().expect("temporary directory");
        let app_data = base(Some("group"), Some(container.path())).expect("a folder");
        let root = container.path().join("peoples.chat/Marmot");
        let system = FakeSystem {
            root: Some(root.clone()),
            ..FakeSystem::default()
        };
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data), config));
        let calls = watch::Sender::new(false);
        let lifecycle = Lifecycle::new(
            owner.clone(),
            system.clone(),
            calls.subscribe(),
            watch::Sender::new(false).subscribe(),
            Handle::current(),
        );
        owner.start().await.expect("start");
        calls.send_replace(true);

        // Kept or suspended is decided in `handle`, on the main thread: a suspension would be asked for by now.
        system.main(|| lifecycle.handle(ScenePhase::Background));
        assert!(owner.is_wanted());
        assert_eq!(owner.state().phase, RuntimePhase::Running);
        assert!(MarmotRootRuntimeLease::try_acquire(&root).is_err());

        calls.send_replace(false);
        until(
            "both tasks end",
            system.ends.subscribe(),
            |ends| *ends >= 2,
            &system.log,
        )
        .await;
        // One suspension, and the root is free when it ends and when the last task ends. Which task ends last depends on
        // which reaches the main thread first: the call's end, or the start's `Running` that `keep_closed` saw late (#496).
        let log = lines(&system.log);
        assert_eq!(count(&system.log, "begin"), 2, "{log:?}");
        assert_eq!(count(&system.log, "end"), 2, "{log:?}");
        assert!(log.contains(&"end 2".to_owned()), "{log:?}");
        assert!(
            log.last().is_some_and(|last| !last.ends_with("locked")),
            "{log:?}"
        );
        assert_eq!(owner.state().phase, RuntimePhase::Suspended);
        owner.shut_down().await;
    }

    /// In the container, as in the data directory, the root carries the flag that keeps it out of iCloud and device
    /// backups.
    #[cfg(target_os = "macos")]
    #[tokio::test(flavor = "multi_thread")]
    async fn its_root_is_kept_out_of_backups() {
        use objc2_foundation::{NSNumber, NSString, NSURL, NSURLIsExcludedFromBackupKey};
        let container = tempfile::tempdir().expect("temporary directory");
        let app_data = base(Some("group"), Some(container.path()));
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let host = MarmotHost::new(app_data, config);
        let open = host.open().await.expect("open");
        let root = container.path().join("peoples.chat/Marmot");
        let url = NSURL::fileURLWithPath(&NSString::from_str(root.to_str().expect("utf-8")));
        let mut value = None;
        // SAFETY: the key is a constant of Foundation, and the value is read as the type it documents.
        unsafe {
            url.getResourceValue_forKey_error(&mut value, NSURLIsExcludedFromBackupKey)
                .expect("read the backup flag");
        }
        let excluded = value.expect("a value");
        assert!(
            excluded
                .downcast_ref::<NSNumber>()
                .expect("a number")
                .as_bool()
        );
        host.close(open).await;
    }

    /// Waits until what `values` holds is `ready`, looking again each time it changes: a count that passes the awaited
    /// value is not missed, as it was between two looks of a poll (#489). The deadline is only a safety net, far above the
    /// fraction of a second these take, and one that never comes fails naming what and the log.
    pub(super) async fn until<T>(
        what: &str,
        mut values: watch::Receiver<T>,
        ready: impl FnMut(&T) -> bool,
        log: &Log,
    ) {
        let waited = tokio::time::timeout(Duration::from_secs(120), values.wait_for(ready)).await;
        assert!(
            matches!(waited, Ok(Ok(_))),
            "never came: {what}; {:?}",
            lines(log)
        );
    }
}
