// SPDX-License-Identifier: AGPL-3.0-only
//! Which chats a token may accept (docs/invite-protocol.md, section 6, rules 1 to 3). The token's own refusals are in
//! store_tests.rs; the whole path between two installations in tests/invites.rs.

use super::*;

const ME: &str = "aa11";
const JOINER: &str = "bb22";
const THIRD: &str = "cc33";

fn request() -> RequestFacts {
    RequestFacts {
        my_account_id_hex: ME.to_owned(),
        pending: true,
        member_ids_hex: vec![ME.to_owned(), JOINER.to_owned()],
        welcomer_account_id_hex: Some(JOINER.to_owned()),
        sender_hex: JOINER.to_owned(),
        sender_blocked: false,
    }
}

#[test]
fn a_request_of_two_from_the_other_person_who_sent_the_welcome_holds() {
    assert_eq!(request_refusal(&request()), None);
    let shouting = RequestFacts {
        my_account_id_hex: ME.to_uppercase(),
        sender_hex: JOINER.to_uppercase(),
        ..request()
    };
    assert_eq!(request_refusal(&shouting), None, "ids in any case");
}

#[test]
fn a_chat_that_is_no_request_is_refused() {
    let accepted = RequestFacts {
        pending: false,
        ..request()
    };
    assert_eq!(request_refusal(&accepted), Some(Refusal::NotARequest));
}

#[test]
fn a_token_from_someone_the_account_blocks_is_refused() {
    let blocked = RequestFacts {
        sender_blocked: true,
        ..request()
    };
    assert_eq!(request_refusal(&blocked), Some(Refusal::NotARequest));
}

#[test]
fn a_token_in_a_group_is_refused() {
    let group = RequestFacts {
        member_ids_hex: vec![ME.to_owned(), JOINER.to_owned(), THIRD.to_owned()],
        ..request()
    };
    assert_eq!(request_refusal(&group), Some(Refusal::InAGroup));
    let without_me = RequestFacts {
        member_ids_hex: vec![JOINER.to_owned(), THIRD.to_owned()],
        ..request()
    };
    assert_eq!(request_refusal(&without_me), Some(Refusal::InAGroup));
    let alone = RequestFacts {
        member_ids_hex: vec![ME.to_owned()],
        ..request()
    };
    assert_eq!(request_refusal(&alone), Some(Refusal::InAGroup));
}

#[test]
fn a_token_from_a_third_person_is_refused() {
    let third = RequestFacts {
        sender_hex: THIRD.to_owned(),
        ..request()
    };
    assert_eq!(request_refusal(&third), Some(Refusal::NotTheOtherPerson));
    let mine = RequestFacts {
        sender_hex: ME.to_owned(),
        ..request()
    };
    assert_eq!(
        request_refusal(&mine),
        Some(Refusal::NotTheOtherPerson),
        "the account's own"
    );
}

#[test]
fn a_token_in_a_chat_someone_else_started_is_refused() {
    let welcomed_by_another = RequestFacts {
        welcomer_account_id_hex: Some(THIRD.to_owned()),
        ..request()
    };
    assert_eq!(
        request_refusal(&welcomed_by_another),
        Some(Refusal::NotTheOtherPerson)
    );
    let unknown_welcomer = RequestFacts {
        welcomer_account_id_hex: None,
        ..request()
    };
    assert_eq!(
        request_refusal(&unknown_welcomer),
        Some(Refusal::NotTheOtherPerson)
    );
}
