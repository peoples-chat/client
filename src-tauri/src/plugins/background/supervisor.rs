// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/NotificationRuntimeSupervisor.kt
//! How the background connection starts the runtime: four attempts, one second apart at first and doubling to eight.
//! The runtime owner already retries what is transient within an attempt (docs/runtime.md); this outer loop is for a
//! process the system started without the app, where nobody would press "try again".

use std::{future::Future, time::Duration};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct RetryPolicy {
    pub(crate) max_attempts: u32,
    pub(crate) initial_delay: Duration,
    pub(crate) max_delay: Duration,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            max_attempts: 4,
            initial_delay: Duration::from_secs(1),
            max_delay: Duration::from_secs(8),
        }
    }
}

/// How a supervised start ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Supervised {
    Started {
        attempts: u32,
    },
    Exhausted {
        attempts: u32,
    },
    /// The background connection was turned off meanwhile: nothing more is tried.
    NoLongerWanted {
        attempts: u32,
    },
}

impl Supervised {
    /// The number the service gets back over JNI: attempts, negative when they were all used up, zero when stopped.
    pub(crate) fn code(self) -> i32 {
        let clamp = |attempts: u32| i32::try_from(attempts).unwrap_or(i32::MAX);
        match self {
            Self::Started { attempts } => clamp(attempts),
            Self::Exhausted { attempts } => -clamp(attempts),
            Self::NoLongerWanted { .. } => 0,
        }
    }
}

/// Starts the runtime with `start` until it runs, the attempts are used up, or `wanted` says to stop.
pub(crate) async fn supervise<S, SF, W, WF>(
    policy: RetryPolicy,
    wanted: impl Fn() -> bool,
    start: S,
    wait: W,
) -> Supervised
where
    S: Fn() -> SF,
    SF: Future<Output = bool>,
    W: Fn(Duration) -> WF,
    WF: Future<Output = ()>,
{
    let mut delay = policy.initial_delay;
    let mut attempt = 0;
    loop {
        attempt += 1;
        if !wanted() {
            return Supervised::NoLongerWanted {
                attempts: attempt - 1,
            };
        }
        let started = start().await;
        if !wanted() {
            return Supervised::NoLongerWanted { attempts: attempt };
        }
        if started {
            return Supervised::Started { attempts: attempt };
        }
        if attempt >= policy.max_attempts {
            return Supervised::Exhausted { attempts: attempt };
        }
        wait(delay).await;
        delay = (delay * 2).min(policy.max_delay);
    }
}

#[cfg(test)]
mod tests {
    use std::{
        cell::{Cell, RefCell},
        time::Duration,
    };

    use super::*;

    fn run(
        policy: RetryPolicy,
        results: &[bool],
        wanted_until: u32,
    ) -> (Supervised, Vec<Duration>) {
        let calls = Cell::new(0usize);
        let waits = RefCell::new(Vec::new());
        let checks = Cell::new(0u32);
        let current = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("a runtime");
        let outcome = current.block_on(supervise(
            policy,
            || {
                checks.set(checks.get() + 1);
                checks.get() <= wanted_until
            },
            || {
                let index = calls.get();
                calls.set(index + 1);
                let result = results.get(index).copied().unwrap_or(false);
                async move { result }
            },
            |delay| {
                waits.borrow_mut().push(delay);
                async {}
            },
        ));
        (outcome, waits.into_inner())
    }

    #[test]
    fn a_first_start_that_works_is_one_attempt() {
        let (outcome, waits) = run(RetryPolicy::default(), &[true], u32::MAX);
        assert_eq!(outcome, Supervised::Started { attempts: 1 });
        assert!(waits.is_empty());
    }

    #[test]
    fn failures_wait_one_two_and_four_seconds_and_the_fourth_failure_gives_up() {
        let (outcome, waits) = run(RetryPolicy::default(), &[false; 8], u32::MAX);
        assert_eq!(outcome, Supervised::Exhausted { attempts: 4 });
        assert_eq!(
            waits,
            [1, 2, 4].map(Duration::from_secs).to_vec(),
            "no wait after the last attempt"
        );
        assert_eq!(outcome.code(), -4);
    }

    #[test]
    fn the_pause_never_grows_past_eight_seconds() {
        let policy = RetryPolicy {
            max_attempts: 7,
            ..RetryPolicy::default()
        };
        let (_, waits) = run(policy, &[false; 8], u32::MAX);
        assert_eq!(waits, [1, 2, 4, 8, 8, 8].map(Duration::from_secs).to_vec());
    }

    #[test]
    fn a_start_after_failures_counts_its_attempts() {
        let (outcome, _) = run(RetryPolicy::default(), &[false, false, true], u32::MAX);
        assert_eq!(outcome, Supervised::Started { attempts: 3 });
        assert_eq!(outcome.code(), 3);
    }

    #[test]
    fn turning_the_connection_off_stops_the_attempts() {
        // Wanted for the first check only: the first attempt runs, and its result no longer matters.
        let (outcome, waits) = run(RetryPolicy::default(), &[false; 8], 1);
        assert_eq!(outcome, Supervised::NoLongerWanted { attempts: 1 });
        assert!(waits.is_empty());
        assert_eq!(outcome.code(), 0);
        let (outcome, _) = run(RetryPolicy::default(), &[true], 0);
        assert_eq!(outcome, Supervised::NoLongerWanted { attempts: 0 });
    }
}
