// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/updates/AppUpdateRepository.kt
// (shouldCheck: 24 hours after a success, 15 minutes after a failure) and AppUpdateAdmission.kt (updateIntervalElapsed);
// whitenoise-linux/app/appimage_update_client.c and docs/install.md (no check while a SOCKS5 proxy is set).
//! When an automatic check is due, and whether any check may go out at all.

use std::time::Duration;

/// After a check that worked, the next automatic one waits a day (White Noise Android's `CHECK_INTERVAL_MS`).
pub const CHECK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
/// After one that failed, a quarter of an hour (`FAILURE_COOLDOWN_MS`).
pub const FAILURE_COOLDOWN: Duration = Duration::from_secs(15 * 60);
/// The automatic checker looks again at least this often, so that a computer that slept or a clock that moved does not
/// leave it waiting for the old time.
pub const LONGEST_WAIT: Duration = Duration::from_secs(60 * 60);

/// Whether `interval` has passed since `last` (Unix seconds; `None` for never). A clock set back before `last` counts as
/// passed: a correction must not strand a check in the future (White Noise's `updateIntervalElapsed`).
pub fn elapsed(now: u64, last: Option<u64>, interval: Duration) -> bool {
    match last {
        None | Some(0) => true,
        Some(last) => now < last || now - last >= interval.as_secs(),
    }
}

/// Whether an automatic check is due: a day after the last success and a quarter of an hour after the last failure.
pub fn should_check(now: u64, last_success: Option<u64>, last_failure: Option<u64>) -> bool {
    elapsed(now, last_success, CHECK_INTERVAL) && elapsed(now, last_failure, FAILURE_COOLDOWN)
}

/// How long the automatic checker sleeps before it looks again.
pub fn wait(now: u64, last_success: Option<u64>, last_failure: Option<u64>) -> Duration {
    let until = |last: Option<u64>, interval: Duration| match last {
        Some(last) if last > 0 && now >= last => {
            interval.saturating_sub(Duration::from_secs(now - last))
        }
        _ => Duration::ZERO,
    };
    until(last_success, CHECK_INTERVAL)
        .max(until(last_failure, FAILURE_COOLDOWN))
        .clamp(Duration::from_secs(1), LONGEST_WAIT)
}

/// The app's proxy, as MDK reads it once for the whole process (`network_proxy::socks5_proxy`): set, or set wrongly.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProxySetting {
    None,
    Set,
    Invalid,
}

/// No check while the app has a proxy that the updater would not go through, or one set wrongly: "Never silently leak a
/// request outside the configured app proxy" (White Noise's desktop app). This holds for "Check now" too.
pub fn proxy_allows(proxy: ProxySetting) -> bool {
    proxy == ProxySetting::None
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000;
    const HOUR: u64 = 60 * 60;

    #[test]
    fn the_first_check_is_due_at_once() {
        assert!(should_check(NOW, None, None));
        assert!(should_check(NOW, Some(0), Some(0)));
    }

    #[test]
    fn after_a_success_the_next_waits_a_day() {
        assert!(!should_check(NOW, Some(NOW - 23 * HOUR), None));
        assert!(!should_check(NOW, Some(NOW - 24 * HOUR + 1), None));
        assert!(should_check(NOW, Some(NOW - 24 * HOUR), None));
    }

    #[test]
    fn after_a_failure_the_next_waits_a_quarter_of_an_hour() {
        assert!(!should_check(NOW, None, Some(NOW - 14 * 60)));
        assert!(should_check(NOW, None, Some(NOW - 15 * 60)));
        // Both rules hold together.
        assert!(!should_check(NOW, Some(NOW - HOUR), Some(NOW - 20 * 60)));
    }

    #[test]
    fn a_clock_set_back_does_not_strand_the_check() {
        assert!(should_check(NOW, Some(NOW + HOUR), None));
        assert!(should_check(NOW, None, Some(NOW + 60)));
    }

    #[test]
    fn the_checker_sleeps_until_the_next_is_due_but_never_long() {
        assert_eq!(wait(NOW, None, None), Duration::from_secs(1));
        assert_eq!(
            wait(NOW, None, Some(NOW - 5 * 60)),
            Duration::from_secs(10 * 60)
        );
        assert_eq!(wait(NOW, Some(NOW - HOUR), None), LONGEST_WAIT);
        assert_eq!(
            wait(NOW, Some(NOW - 24 * HOUR + 30), None),
            Duration::from_secs(30)
        );
        assert_eq!(wait(NOW, Some(NOW + HOUR), None), Duration::from_secs(1));
    }

    #[test]
    fn no_check_goes_out_beside_a_proxy() {
        assert!(proxy_allows(ProxySetting::None));
        assert!(!proxy_allows(ProxySetting::Set));
        assert!(!proxy_allows(ProxySetting::Invalid));
    }
}
