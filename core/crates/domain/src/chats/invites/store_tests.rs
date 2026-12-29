// SPDX-License-Identifier: AGPL-3.0-only
//! The invites file: made, listed, turned off and claimed, with every refusal of a token (docs/invite-protocol.md,
//! section 6, rules 4 and 5).

use super::*;

const INVITER: &str = "aa11";
const JOINER: &str = "bb22";
const SECOND: &str = "cc33";
const CHAT: &str = "c4a7";
const MADE: u64 = 1_000_000;

fn store() -> (tempfile::TempDir, InviteStore) {
    let folder = tempfile::tempdir().expect("folder");
    let store = InviteStore::in_folder(folder.path());
    (folder, store)
}

fn claim(store: &InviteStore, token: &str, by: &str, at: u64) -> Result<InviteRecord, Refusal> {
    store
        .claim(INVITER, token, by, CHAT, at)
        .expect("read the file")
}

#[test]
fn an_invite_is_kept_open_with_its_token_its_time_and_whom_it_is_for() {
    let (folder, store) = store();
    let made = store
        .make(INVITER, Some("  Emil ".to_owned()), MADE)
        .expect("write");
    assert_eq!(made.token.len(), 22);
    assert_eq!(made.made_at, MADE);
    assert_eq!(made.for_name.as_deref(), Some("Emil"));
    assert_eq!(made.state, RecordState::Open);
    let blank = store
        .make(INVITER, Some(" ".to_owned()), MADE + 1)
        .expect("write");
    assert_eq!(blank.for_name, None);

    let again = InviteStore::in_folder(folder.path()).list(" AA11 ");
    assert_eq!(again, [blank, made], "the newest first, whatever the case");
    assert!(store.list(JOINER).is_empty(), "only the account's own");
}

#[test]
fn a_token_that_holds_is_claimed_once_with_who_which_chat_and_when() {
    let (_folder, store) = store();
    let token = store.make(INVITER, None, MADE).expect("write").token;
    let claimed = claim(&store, &token, JOINER, MADE + 60).expect("claimed");
    assert_eq!(
        claimed.state,
        RecordState::Used {
            by_account_id_hex: JOINER.to_owned(),
            group_id_hex: CHAT.to_owned(),
            at: MADE + 60
        }
    );
    assert_eq!(store.list(INVITER)[0].state, claimed.state, "written");
}

#[test]
fn an_unknown_token_is_refused() {
    let (_folder, store) = store();
    assert_eq!(
        claim(&store, "AAAAAAAAAAAAAAAAAAAAAA", JOINER, MADE),
        Err(Refusal::Unknown)
    );
    let token = store.make(INVITER, None, MADE).expect("write").token;
    assert_eq!(
        store
            .claim(JOINER, &token, INVITER, CHAT, MADE)
            .expect("read"),
        Err(Refusal::Unknown),
        "another account's token"
    );
}

#[test]
fn a_used_token_is_refused_and_a_second_person_on_the_same_link_stays_a_request() {
    let (_folder, store) = store();
    let token = store.make(INVITER, None, MADE).expect("write").token;
    claim(&store, &token, JOINER, MADE + 1).expect("the first person");
    assert_eq!(claim(&store, &token, SECOND, MADE + 2), Err(Refusal::Used));
    assert_eq!(
        store
            .claim(INVITER, &token, JOINER, "another", MADE + 2)
            .expect("read"),
        Err(Refusal::Used),
        "the same person in another chat"
    );
}

#[test]
fn the_chat_that_used_a_token_finds_it_again_so_an_acceptance_cut_short_goes_on() {
    let (_folder, store) = store();
    let token = store.make(INVITER, None, MADE).expect("write").token;
    let first = claim(&store, &token, JOINER, MADE + 1).expect("claimed");
    assert_eq!(claim(&store, &token, JOINER, MADE + 1), Ok(first));
}

#[test]
fn a_token_7_days_old_or_older_is_refused_and_one_a_second_younger_is_not() {
    let (_folder, store) = store();
    let token = store.make(INVITER, None, MADE).expect("write").token;
    assert_eq!(
        claim(&store, &token, JOINER, MADE + LIFETIME_SECS),
        Err(Refusal::Expired)
    );
    assert_eq!(
        claim(&store, &token, JOINER, MADE - 1),
        Err(Refusal::Expired),
        "sent before it was made"
    );
    assert!(claim(&store, &token, JOINER, MADE + LIFETIME_SECS - 1).is_ok());
}

#[test]
fn a_turned_off_token_is_refused_and_a_used_one_cannot_be_turned_off() {
    let (_folder, store) = store();
    let token = store.make(INVITER, None, MADE).expect("write").token;
    let off = store
        .turn_off(INVITER, &token, MADE + 5)
        .expect("write")
        .expect("turned off");
    assert_eq!(off.state, RecordState::Off { at: MADE + 5 });
    assert_eq!(
        claim(&store, &token, JOINER, MADE + 6),
        Err(Refusal::TurnedOff)
    );
    assert_eq!(
        store.turn_off(INVITER, &token, MADE + 7).expect("write"),
        Ok(off),
        "off stays off, as it was"
    );

    let used = store.make(INVITER, None, MADE).expect("write").token;
    claim(&store, &used, JOINER, MADE + 1).expect("claimed");
    assert_eq!(
        store.turn_off(INVITER, &used, MADE + 2).expect("write"),
        Err(TurnOffRefusal::Used)
    );
    assert_eq!(
        store
            .turn_off(INVITER, "AAAAAAAAAAAAAAAAAAAAAA", MADE)
            .expect("write"),
        Err(TurnOffRefusal::Unknown)
    );
}

#[test]
fn an_invite_expires_7_days_after_it_was_made() {
    let (_folder, store) = store();
    let made = store.make(INVITER, None, MADE).expect("write");
    assert!(!made.expired_at(MADE + LIFETIME_SECS - 1));
    assert!(made.expired_at(MADE + LIFETIME_SECS));
}

#[test]
fn an_unreadable_file_claims_nothing_and_is_replaced_by_the_next_invite() {
    let (folder, store) = store();
    fs::write(folder.path().join(FILE_NAME), b"{ not json").expect("write");
    assert!(store.list(INVITER).is_empty());
    assert_eq!(
        claim(&store, "AAAAAAAAAAAAAAAAAAAAAA", JOINER, MADE),
        Err(Refusal::Unknown)
    );
    store.make(INVITER, None, MADE).expect("replace");
    assert_eq!(store.list(INVITER).len(), 1);
}

#[test]
fn signing_out_forgets_that_account_s_invites_only() {
    let (_folder, store) = store();
    store.make(INVITER, None, MADE).expect("write");
    store.make(JOINER, None, MADE).expect("write");
    store.clear_account("AA11").expect("clear");
    assert!(store.list(INVITER).is_empty());
    assert_eq!(store.list(JOINER).len(), 1);
    assert!(store.make(" ", None, MADE).is_err(), "no account");
}

#[test]
fn the_file_never_shows_a_token_in_a_log() {
    let (_folder, store) = store();
    let made = store.make(INVITER, None, MADE).expect("write");
    assert!(!format!("{made:?}").contains(&made.token));
}
