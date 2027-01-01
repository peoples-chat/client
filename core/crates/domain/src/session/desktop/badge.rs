// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/Notifications/DockBadgeController.swift, and
// whitenoise-linux/app/main.odin (the window's title) and app/shell.odin (tray_tick, the tray's tooltip)
//! The unread total where the system shows it: the Dock's badge on a Mac, the window's title elsewhere, and the tray's
//! tooltip.

use crate::accounts::{AccountAttention, AccountAttentionState};

/// What the badge shows for a total: nothing at zero, else the number without grouping.
pub fn label(count: u64) -> Option<String> {
    (count > 0).then(|| count.to_string())
}

/// Writes the badge only when it changes.
#[derive(Default)]
pub struct BadgeController {
    applied: Option<Option<String>>,
}

impl BadgeController {
    /// The label to write now, if any. `None` (not known now: an account MDK cannot total yet) leaves the badge as it is;
    /// zero clears it.
    pub fn apply(&mut self, count: Option<u64>) -> Option<Option<String>> {
        let label = label(count?);
        if self.applied.as_ref() == Some(&label) {
            return None;
        }
        self.applied = Some(label.clone());
        Some(label)
    }
}

/// The window's title with the total in front, as White Noise for Linux has it: "(3) peoples.chat".
// Used off macOS only; macOS shows the count on the Dock instead.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn window_title(app_name: &str, label: Option<&str>) -> String {
    match label {
        Some(label) => format!("({label}) {app_name}"),
        None => app_name.to_owned(),
    }
}

/// The unread messages of the active account, which the tray's tooltip names. None when they are not known.
pub fn active_unread(attention: &AccountAttention, active_account_id_hex: Option<&str>) -> u64 {
    let Some(active) = active_account_id_hex else {
        return 0;
    };
    attention
        .accounts
        .iter()
        .find(|entry| entry.account_id_hex.eq_ignore_ascii_case(active))
        .map_or(0, |entry| match entry.state {
            AccountAttentionState::Ready { unread_count, .. } => u64::from(unread_count),
            AccountAttentionState::Unavailable { .. } => 0,
        })
}

/// "peoples.chat" with nothing unread, else the words the page gave, with `{count}` filled in.
pub fn tray_tooltip(app_name: &str, unread_template: &str, unread: u64) -> String {
    if unread == 0 {
        return app_name.to_owned();
    }
    unread_template
        .replace("{app}", app_name)
        .replace("{count}", &unread.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts::AccountAttentionEntry;

    #[test]
    fn the_badge_is_written_when_it_changes_and_an_unknown_total_leaves_it() {
        let mut badge = BadgeController::default();
        assert_eq!(badge.apply(None), None);
        assert_eq!(badge.apply(Some(0)), Some(None));
        assert_eq!(badge.apply(Some(0)), None);
        assert_eq!(badge.apply(Some(1234)), Some(Some("1234".into())));
        assert_eq!(badge.apply(None), None);
        assert_eq!(badge.apply(Some(1234)), None);
        assert_eq!(badge.apply(Some(0)), Some(None));
    }

    #[test]
    fn the_title_and_the_tooltip_name_the_total() {
        assert_eq!(window_title("peoples.chat", Some("3")), "(3) peoples.chat");
        assert_eq!(window_title("peoples.chat", None), "peoples.chat");
        let template = "{app} · {count} unread";
        assert_eq!(tray_tooltip("peoples.chat", template, 0), "peoples.chat");
        assert_eq!(
            tray_tooltip("peoples.chat", template, 5),
            "peoples.chat · 5 unread"
        );
    }

    #[test]
    fn the_tooltip_counts_the_active_account_only() {
        let ready = |unread_count| AccountAttentionState::Ready {
            unread_count,
            unread_mention_count: 0,
            unread_conversations: 1,
            attention_only_conversations: 0,
            has_unread: true,
            badge_count: unread_count,
        };
        let attention = AccountAttention {
            accounts: vec![
                AccountAttentionEntry {
                    account_id_hex: "aa".into(),
                    state: ready(2),
                    row_count: Some(2),
                },
                AccountAttentionEntry {
                    account_id_hex: "bb".into(),
                    state: ready(7),
                    row_count: Some(7),
                },
            ],
            application_badge_count: Some(9),
            elsewhere: 9,
        };
        assert_eq!(active_unread(&attention, Some("BB")), 7);
        assert_eq!(active_unread(&attention, None), 0);
        assert_eq!(active_unread(&attention, Some("cc")), 0);
    }
}
