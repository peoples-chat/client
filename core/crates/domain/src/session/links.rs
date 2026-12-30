// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android's ui/InboundLinkEffect.kt and ui/ChatLinkRoute.kt (the account a chat
// opens in), and whitenoise-ios/whitenoise-ios/Core/AppState+Routing.swift (handle(url:)). One-time invite links are
// ours (docs/invite-protocol.md): White Noise has none.
//! What a link from outside the app means, and in which account a link to a chat opens it. What a link is made of is
//! `pc_rules::links`; the page does what this answers, and reads no link itself.

use pc_rules::links::{AppLink, parse_link};
use serde::Serialize;
use specta::Type;

/// What a link the system opened the app with, a scanned code or a pasted text names.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ResolvedLink {
    /// Somebody's profile.
    Profile { npub: String },
    /// A one-time invite: the chat with its person is started, and the token sent there. The token is a secret.
    Invite { npub: String, token: String },
    /// A chat, for those who are in it already.
    Chat { group_id_hex: String },
    /// It names a chat, but none that can be. It never opens another one.
    MalformedChat,
    /// Nothing of ours.
    Unsupported,
}
crate::ipc::redact!(ResolvedLink);

pub fn resolve(text: &str) -> ResolvedLink {
    match parse_link(text) {
        Some(AppLink::Profile {
            npub,
            token: Some(token),
        }) => ResolvedLink::Invite { npub, token },
        Some(AppLink::Profile { npub, token: None }) => ResolvedLink::Profile { npub },
        Some(AppLink::Chat { group_id_hex }) => ResolvedLink::Chat { group_id_hex },
        Some(AppLink::MalformedChat) => ResolvedLink::MalformedChat,
        None => ResolvedLink::Unsupported,
    }
}

/// Where a link to a chat leads.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChatDestination {
    /// No signed-in account has the chat.
    NotFound,
    Open {
        account_ref: String,
    },
    /// Several accounts have it, and the active one does not: the user says in which.
    Choose {
        account_refs: Vec<String>,
    },
}

/// The active account wins when it has the chat; one other account opens at once; several ask.
pub fn destination(mut holders: Vec<String>, active_account_ref: Option<&str>) -> ChatDestination {
    if let Some(active) = active_account_ref
        && holders.iter().any(|holder| holder == active)
    {
        return ChatDestination::Open {
            account_ref: active.to_owned(),
        };
    }
    match holders.len() {
        0 => ChatDestination::NotFound,
        1 => ChatDestination::Open {
            account_ref: holders.remove(0),
        },
        _ => ChatDestination::Choose {
            account_refs: holders,
        },
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const NPUB: &str = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
    const TOKEN: &str = "Ab-_0123456789abcdefgh";

    #[test]
    fn a_link_is_a_profile_an_invite_a_chat_or_nothing_of_ours() {
        let group = "0123456789abcdef0123456789abcdef";
        for (link, answer) in [
            (
                format!("https://on.peoples.chat/{NPUB}"),
                json!({ "type": "profile", "npub": NPUB }),
            ),
            (
                format!("https://on.peoples.chat/{NPUB}#{TOKEN}"),
                json!({ "type": "invite", "npub": NPUB, "token": TOKEN }),
            ),
            (
                format!("marmot://chat/{}", group.to_uppercase()),
                json!({ "type": "chat", "groupIdHex": group }),
            ),
            (
                "marmot://chat/nothing".to_owned(),
                json!({ "type": "malformedChat" }),
            ),
            (
                "peopleschat://settings".to_owned(),
                json!({ "type": "unsupported" }),
            ),
            (String::new(), json!({ "type": "unsupported" })),
        ] {
            assert_eq!(
                serde_json::to_value(resolve(&link)).expect("an answer"),
                answer,
                "{link}"
            );
        }
    }

    #[test]
    fn an_invite_s_token_is_not_logged() {
        let invite = resolve(&format!("https://on.peoples.chat/{NPUB}#{TOKEN}"));
        assert!(!format!("{invite:?}").contains(TOKEN));
    }

    #[test]
    fn the_link_of_an_invite_the_core_makes_is_read_as_that_invite() {
        let link = crate::invites::token::link(NPUB, TOKEN);
        assert!(
            resolve(&link)
                == ResolvedLink::Invite {
                    npub: NPUB.to_owned(),
                    token: TOKEN.to_owned()
                }
        );
    }

    fn accounts(names: &[&str]) -> Vec<String> {
        names.iter().map(|&name| name.to_owned()).collect()
    }

    fn open(account: &str) -> ChatDestination {
        ChatDestination::Open {
            account_ref: account.to_owned(),
        }
    }

    #[test]
    fn a_chat_nobody_has_is_not_found() {
        assert_eq!(
            destination(Vec::new(), Some("a")),
            ChatDestination::NotFound
        );
        assert_eq!(destination(Vec::new(), None), ChatDestination::NotFound);
    }

    #[test]
    fn a_chat_opens_in_the_active_account_when_it_has_it_also_among_others() {
        assert_eq!(
            destination(accounts(&["a", "b", "c"]), Some("b")),
            open("b")
        );
    }

    #[test]
    fn a_chat_opens_in_the_only_other_account() {
        assert_eq!(destination(accounts(&["a"]), Some("b")), open("a"));
        assert_eq!(destination(accounts(&["a"]), None), open("a"));
    }

    #[test]
    fn the_user_chooses_among_several_other_accounts() {
        assert_eq!(
            destination(accounts(&["a", "c"]), Some("b")),
            ChatDestination::Choose {
                account_refs: accounts(&["a", "c"])
            }
        );
    }
}
