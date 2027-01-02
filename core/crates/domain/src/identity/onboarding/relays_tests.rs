// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupRelayRepairTests.swift,
// AccountSetupRelayDraftTests.swift and AccountSetupRelayStepPresentationTests.swift (isValidRelayProposal)

use super::*;

const RELAYS: OnboardingStep = OnboardingStep::Relays;
const INBOX: OnboardingStep = OnboardingStep::InboxRelays;

fn tag(fields: &[&str], role: OnboardingRelayTagRole) -> OnboardingRelayTag {
    tag_at(fields, role, fields.get(1).copied())
}

fn tag_at(
    fields: &[&str],
    role: OnboardingRelayTagRole,
    endpoint: Option<&str>,
) -> OnboardingRelayTag {
    OnboardingRelayTag {
        fields: fields.iter().map(|it| (*it).to_owned()).collect(),
        endpoint: endpoint.map(str::to_owned),
        role,
    }
}

fn change(
    disposition: OnboardingRelayTagDisposition,
    of: &OnboardingRelayTag,
    before_index: Option<u32>,
    after_index: Option<u32>,
) -> OnboardingRelayTagChange {
    OnboardingRelayTagChange {
        disposition,
        before_index,
        after_index,
        fields: of.fields.clone(),
        endpoint: of.endpoint.clone(),
        role: of.role,
        restores: OnboardingRelayCapability::None,
        removal_reason: OnboardingRelayRemovalReason::None,
    }
}

fn repaired(
    mode: OnboardingRelayRepairMode,
    before_tags: Vec<OnboardingRelayTag>,
    after_tags: Vec<OnboardingRelayTag>,
    changes: Vec<OnboardingRelayTagChange>,
) -> OnboardingRelayRepair {
    OnboardingRelayRepair::new(
        mode,
        Some("event".to_owned()),
        String::new(),
        String::new(),
        before_tags,
        after_tags,
        changes,
    )
}

fn manual_review(tags: Vec<OnboardingRelayTag>) -> OnboardingRelayRepair {
    let changes = (0u32..)
        .zip(&tags)
        .map(|(index, it)| change(Retained, it, Some(index), Some(index)))
        .collect();
    repaired(
        OnboardingRelayRepairMode::ManualReview,
        tags.clone(),
        tags,
        changes,
    )
}

/// One entry is kept and one is added.
fn additive(kept_address: &str) -> OnboardingRelayRepair {
    let kept = tag(&["r", kept_address], Unmarked);
    let added = tag(&["r", "wss://added.example.com"], Unmarked);
    let mut adds = change(Added, &added, None, Some(1));
    adds.restores = OnboardingRelayCapability::ReadAndWrite;
    repaired(
        OnboardingRelayRepairMode::Additive,
        vec![kept.clone()],
        vec![kept.clone(), added],
        vec![change(Retained, &kept, Some(0), Some(0)), adds],
    )
}

fn strings(list: &[&str]) -> Vec<String> {
    list.iter().map(|it| (*it).to_owned()).collect()
}

fn entry(address: &str, reads: bool, writes: bool) -> RelayDraftEntry {
    RelayDraftEntry {
        address: address.to_owned(),
        reads,
        writes,
    }
}

fn entries(draft: Vec<DraftRelay>) -> Vec<RelayDraftEntry> {
    draft
        .into_iter()
        .map(|it| entry(&it.relay.address, it.reads, it.writes))
        .collect()
}

fn selection(reads: &[&str], writes: &[&str]) -> RelayDraftCheck {
    RelayDraftCheck::Selection {
        reads: strings(reads),
        writes: strings(writes),
    }
}

use OnboardingRelayTagDisposition::{Added, Removed, Retained};
use OnboardingRelayTagRole::{Other, Unmarked};

#[test]
fn a_repair_shows_each_change_in_its_order_with_what_it_makes_possible() {
    let read = tag(
        &["r", "wss://read.example.com", "read"],
        OnboardingRelayTagRole::Read,
    );
    let other = tag_at(&["alt", "relay list"], Other, None);
    let added = tag(
        &["r", "wss://default.example.com", "write"],
        OnboardingRelayTagRole::Write,
    );
    let mut adds = change(Added, &added, None, Some(2));
    adds.restores = OnboardingRelayCapability::Write;
    let given = repaired(
        OnboardingRelayRepairMode::Additive,
        vec![read.clone(), other.clone()],
        vec![read.clone(), other.clone(), added],
        vec![
            change(Retained, &read, Some(0), Some(0)),
            change(Retained, &other, Some(1), Some(1)),
            adds,
        ],
    );
    let rows = &given.rows;
    let kinds: Vec<RelayChange> = rows.iter().map(|it| it.change).collect();
    assert_eq!(
        kinds,
        [RelayChange::Kept, RelayChange::Kept, RelayChange::Added]
    );
    let uses: Vec<RelayUse> = rows.iter().map(|it| it.relay_use).collect();
    assert_eq!(uses, [RelayUse::Read, RelayUse::Other, RelayUse::Write]);
    let restores: Vec<OnboardingRelayCapability> = rows.iter().map(|it| it.restores).collect();
    assert_eq!(
        restores,
        [
            OnboardingRelayCapability::None,
            OnboardingRelayCapability::None,
            OnboardingRelayCapability::Write
        ]
    );
    assert_eq!(rows[1].text.as_deref(), Some("alt relay list"));
    assert_eq!(rows[2].host.as_deref(), Some("default.example.com"));
    assert!(given.approvable);
}

#[test]
fn a_repair_says_why_an_entry_goes_also_one_that_is_no_address_any_more() {
    let retired = tag(&["r", "ws://127.0.0.1"], Unmarked);
    let kept = tag(&["r", "wss://kept.example.com"], Unmarked);
    let mut removes = change(Removed, &retired, Some(0), None);
    removes.removal_reason = OnboardingRelayRemovalReason::Retired;
    let given = repaired(
        OnboardingRelayRepairMode::RemovalOnly,
        vec![retired, kept.clone()],
        vec![kept.clone()],
        vec![removes, change(Retained, &kept, Some(1), Some(0))],
    );
    assert_eq!(given.rows[0].change, RelayChange::Removed);
    assert_eq!(
        given.rows[0].removal_reason,
        OnboardingRelayRemovalReason::Retired
    );
    assert!(!given.rows[0].invalid);
    assert_eq!(
        given.rows[1].removal_reason,
        OnboardingRelayRemovalReason::None
    );
    assert!(given.approvable);
}

#[test]
fn a_repair_is_not_approved_with_an_unsafe_address_that_stays() {
    for address in [
        "wss://127.0.0.1",
        "ws://relay.example.onion",
        "wss://relay.example.com/\u{202E}path",
    ] {
        let given = additive(address);
        assert!(given.rows[0].invalid, "{address}");
        assert!(!given.approvable, "{address}");
    }
}

#[test]
fn a_repair_is_not_approved_when_its_changes_do_not_tell_of_every_tag_or_the_content_differs() {
    let given = additive("wss://kept.example.com");
    assert!(is_approvable(&given));
    let (kept, added) = (given.changes[0].clone(), given.changes[1].clone());
    let with = |changes: Vec<OnboardingRelayTagChange>| OnboardingRelayRepair {
        changes,
        ..given.clone()
    };
    let moved = |after_index: Option<u32>| OnboardingRelayTagChange {
        after_index,
        ..added.clone()
    };
    let unlike = [
        with(vec![kept.clone()]),
        with(vec![kept.clone(), moved(Some(0))]),
        with(vec![kept.clone(), moved(Some(7))]),
        with(vec![kept.clone(), moved(None)]),
        with(vec![
            kept.clone(),
            OnboardingRelayTagChange {
                fields: strings(&["r", "wss://other.example.com"]),
                ..added.clone()
            },
        ]),
        with(vec![
            kept.clone(),
            OnboardingRelayTagChange {
                disposition: Removed,
                ..added.clone()
            },
        ]),
        OnboardingRelayRepair {
            proposed_content: "changed".to_owned(),
            ..given.clone()
        },
    ];
    for (index, repair) in unlike.iter().enumerate() {
        assert!(!is_approvable(repair), "{index}");
    }
}

#[test]
fn a_manual_review_is_never_approved_and_is_edited_as_the_list_is() {
    let current = tag(&["r", "wss://current.example.com"], Unmarked);
    assert!(!manual_review(vec![current]).approvable);
    let given = manual_review(vec![
        tag(&["r", "wss://both.example.com"], Unmarked),
        tag(
            &["r", "wss://read.example.com", "READ"],
            OnboardingRelayTagRole::Read,
        ),
        tag(
            &["r", "WSS://Read.Example.com", "Write", "extra"],
            OnboardingRelayTagRole::Write,
        ),
        tag(&["r", "ws://onion.example.onion"], Unmarked),
        tag(&["r", "wss://unknown.example.com", "maybe"], Other),
        tag_at(&["alt", "relay list"], Other, None),
    ]);
    let addresses: Vec<&str> = given
        .draft
        .iter()
        .map(|it| it.relay.address.as_str())
        .collect();
    assert_eq!(
        addresses,
        [
            "wss://both.example.com",
            "wss://read.example.com",
            "ws://onion.example.onion"
        ]
    );
    assert!(given.draft.iter().all(|it| it.reads && it.writes));
    assert!(given.draft[2].relay.invalid);
    assert_eq!(
        given.draft[1].relay.name.as_deref(),
        Some("read.example.com")
    );
    assert_eq!(
        check_draft(&entries(given.draft), RELAYS),
        RelayDraftCheck::InvalidAddress { index: 2 }
    );
}

#[test]
fn the_defaults_are_offered_only_where_they_differ_also_in_their_uses() {
    let defaults = ["wss://one.example.com", "wss://two.example.com"];
    let one = tag(&["r", "WSS://ONE.example.com"], Unmarked);
    let two = tag(&["r", "wss://two.example.com"], Unmarked);
    let differs = |tags: &[OnboardingRelayTag], step| differs_from_defaults(tags, &defaults, step);
    assert!(!differs(&[one.clone(), two.clone()], RELAYS));
    assert!(differs(std::slice::from_ref(&one), RELAYS));
    let write = tag(
        &["r", "wss://two.example.com", "write"],
        OnboardingRelayTagRole::Write,
    );
    assert!(differs(&[one.clone(), write], RELAYS));
    assert!(!differs(&[one, two], INBOX));
    let same: Vec<OnboardingRelayTag> = deployment::ACCOUNT_RELAYS
        .iter()
        .map(|address| tag(&["r", address], Unmarked))
        .collect();
    assert!(!differs_from_step_defaults(&manual_review(same), RELAYS));
}

#[test]
fn a_draft_keeps_what_each_relay_is_for() {
    let draft = draft_of_proposal(
        &strings(&["wss://read.example.com", "wss://both.example.com"]),
        &strings(&["wss://both.example.com", "wss://write.example.com"]),
    );
    assert_eq!(draft.len(), 3);
    assert_eq!(
        check_draft(&entries(draft), RELAYS),
        selection(
            &["wss://read.example.com", "wss://both.example.com"],
            &["wss://both.example.com", "wss://write.example.com"]
        )
    );
}

#[test]
fn a_draft_keeps_an_invalid_address_to_correct_which_stops_the_whole_list() {
    let draft = draft_of_proposal(
        &strings(&["ws://127.0.0.1"]),
        &strings(&["wss://write.example.com"]),
    );
    assert_eq!(draft[0].relay.address, "ws://127.0.0.1");
    let mut sent = entries(draft);
    assert_eq!(
        check_draft(&sent, RELAYS),
        RelayDraftCheck::InvalidAddress { index: 0 }
    );
    sent[0].address = " wss://read.example.com ".to_owned();
    assert_eq!(
        check_draft(&sent, RELAYS),
        selection(&["wss://read.example.com"], &["wss://write.example.com"])
    );
}

#[test]
fn a_draft_joins_the_uses_of_an_address_that_is_there_twice() {
    let draft = [
        entry("WSS://RELAY.EXAMPLE.COM", true, false),
        entry("wss://relay.example.com", false, true),
    ];
    assert_eq!(
        check_draft(&draft, RELAYS),
        selection(&["wss://relay.example.com"], &["wss://relay.example.com"])
    );
}

#[test]
fn a_draft_needs_a_write_relay_and_a_use_for_each() {
    assert_eq!(
        check_draft(&[entry("wss://read.example.com", true, false)], RELAYS),
        RelayDraftCheck::MissingWriteRelay
    );
    let unused = [
        entry("wss://write.example.com", true, true),
        entry("wss://other.example.com", false, false),
    ];
    assert_eq!(
        check_draft(&unused, RELAYS),
        RelayDraftCheck::MissingRole { index: 1 }
    );
    assert_eq!(check_draft(&[], RELAYS), RelayDraftCheck::MissingWriteRelay);
}

#[test]
fn a_draft_of_inbox_relays_has_no_uses_and_is_not_empty() {
    let draft = [
        entry("WSS://INBOX.EXAMPLE.COM", true, false),
        entry("wss://inbox.example.com", true, false),
        entry("wss://other.example.com", true, true),
    ];
    assert_eq!(
        check_draft(&draft, INBOX),
        selection(&["wss://inbox.example.com", "wss://other.example.com"], &[])
    );
    assert_eq!(check_draft(&[], INBOX), RelayDraftCheck::MissingInboxRelay);
}

#[test]
fn a_draft_takes_sixteen_addresses_each_counted_once() {
    let numbered = |count: usize, writes: bool| -> Vec<RelayDraftEntry> {
        (0..count)
            .map(|index| entry(&format!("wss://relay{index}.example.com"), true, writes))
            .collect()
    };
    let count = |check: RelayDraftCheck| match check {
        RelayDraftCheck::Selection { reads, writes } => Some((reads.len(), writes.len())),
        _ => None,
    };
    assert_eq!(
        count(check_draft(&numbered(16, true), RELAYS)),
        Some((16, 16))
    );
    let mut again = numbered(16, true);
    again.push(entry("wss://relay0.example.com", true, true));
    assert_eq!(count(check_draft(&again, RELAYS)), Some((16, 16)));
    let mut overflow = numbered(16, true);
    overflow.push(entry("wss://overflow.example.com", true, false));
    assert_eq!(
        check_draft(&overflow, RELAYS),
        RelayDraftCheck::TooManyRelays
    );
    assert_eq!(
        count(check_draft(&numbered(16, false), INBOX)),
        Some((16, 0))
    );
    assert_eq!(
        check_draft(&numbered(17, false), INBOX),
        RelayDraftCheck::TooManyRelays
    );
}

#[test]
fn a_draft_is_stopped_by_what_is_not_one_public_address() {
    let long = format!("wss://{}", "a".repeat(2048));
    for address in [
        "wss://one.example.com\nwss://two.example.com",
        "wss://one.example.com/path wss://two.example.com",
        "wss://127.0.0.1",
        "wss://[::1]",
        "wss://user:password@relay.example.com",
        "wss://relay.example.com/\u{202E}path",
        long.as_str(),
    ] {
        let draft = [
            entry("wss://valid.example.com", true, true),
            entry(address, true, true),
        ];
        assert_eq!(
            check_draft(&draft, RELAYS),
            RelayDraftCheck::InvalidAddress { index: 1 },
            "{address}"
        );
    }
}

#[test]
fn a_draft_leaves_out_tags_that_name_no_relay() {
    let tags = [
        tag(&["r", " "], Unmarked),
        tag_at(&["r"], Unmarked, None),
        tag(&["x", "wss://a.example"], Other),
    ];
    assert!(draft_of_tags(&tags).is_empty());
}

#[test]
fn a_proposal_is_valid_only_when_all_of_it_can_be_shown_for_what_it_is() {
    let valid = |step, read: &[&str], write: &[&str]| {
        is_valid_relay_proposal(step, &strings(read), &strings(write), None)
    };
    let safe = "wss://safe.example";
    assert!(valid(RELAYS, &[], &[safe]));
    assert!(valid(INBOX, &[safe], &[]));
    for unsafe_one in [
        "ws://relay.example",
        "https://relay.example",
        "wss://user@relay.example",
        "wss://127.0.0.1",
        "wss://localhost",
        "wss://relay.example/\u{202E}host",
        "wss://relay.example/\n",
    ] {
        assert!(!valid(RELAYS, &[safe], &[safe, unsafe_one]), "{unsafe_one}");
    }
    assert!(!valid(RELAYS, &[safe], &[]));
    assert!(!valid(INBOX, &[safe], &[safe]));
    assert!(!valid(INBOX, &[], &[]));
    assert!(!valid(OnboardingStep::Profile, &[], &[safe]));
    let many: Vec<String> = (0..17)
        .map(|index| format!("wss://relay{index}.example"))
        .collect();
    let refs: Vec<&str> = many.iter().map(String::as_str).collect();
    assert!(valid(RELAYS, &refs[..16], &refs[..16]));
    assert!(!valid(RELAYS, &refs[..16], &refs[16..]));
    // A repair is valid as its changes are.
    let repair = additive("wss://kept.example.com");
    assert!(is_valid_relay_proposal(RELAYS, &[], &[], Some(&repair)));
    let unsafe_repair = additive("wss://127.0.0.1");
    assert!(!is_valid_relay_proposal(
        RELAYS,
        &[],
        &[],
        Some(&unsafe_repair)
    ));
}

#[test]
fn a_proposal_lists_each_relay_once_with_what_it_is_for() {
    let listed = proposed_relays(
        &strings(&["wss://read.example.com", "wss://both.example.com"]),
        &strings(&["wss://both.example.com", "ws://write.example.com"]),
    );
    let uses: Vec<(&str, bool, bool, bool)> = listed
        .iter()
        .map(|it| {
            (
                it.relay.address.as_str(),
                it.reads,
                it.writes,
                it.relay.invalid,
            )
        })
        .collect();
    assert_eq!(
        uses,
        [
            ("wss://read.example.com", true, false, false),
            ("wss://both.example.com", true, true, false),
            ("ws://write.example.com", false, true, true),
        ]
    );
}
