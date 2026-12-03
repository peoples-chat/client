// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-mac/whitenoise-macTests (GlobalMessageSearchEngine and ConversationSearch tests).
//! The search commands over a real runtime and a relay in this process: what goes on the wire, and what is refused.

use super::*;
use crate::{
    commands::search::{conversation_search_matches, search_messages},
    search::{ConversationSearchMatch, MessageSearchHit},
};

impl Kit {
    async fn search_all(
        &self,
        groups: &[String],
        words: &[&str],
    ) -> Result<Vec<MessageSearchHit>, OpenError> {
        let words = words.iter().map(|word| (*word).to_owned()).collect();
        search_messages(
            self.id(),
            groups.to_vec(),
            words,
            self.app.state(),
            self.app.state(),
        )
        .await
    }

    async fn search_in(
        &self,
        group: String,
        words: &[&str],
    ) -> Result<Vec<ConversationSearchMatch>, OpenError> {
        let words = words.iter().map(|word| (*word).to_owned()).collect();
        conversation_search_matches(self.id(), group, words, self.app.state(), self.app.state())
            .await
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn messages_are_searched_where_they_are_stored() {
    let kit = Kit::new(0).await;
    for text in ["Lunch at noon?", "other", "see you at **lunch**"] {
        kit.send_later(text).await;
    }
    let group = kit.group_hex();
    let found = kit
        .search_all(&[group.to_uppercase()], &["lunch"])
        .await
        .expect("found");
    let wire = serde_json::to_value(&found).expect("serialise");
    let me = &kit.scope.account().account_id_hex;
    assert_eq!(wire[0]["plaintext"], "see you at **lunch**");
    assert_eq!(wire[0]["groupIdHex"], group);
    assert_eq!(wire[0]["sender"], *me);
    assert!(wire[0]["timelineAt"].as_u64().is_some_and(|at| at > 0));
    assert_eq!(wire[0]["messageIdHex"].as_str().map(str::len), Some(64));
    assert_eq!(wire[1]["plaintext"], "Lunch at noon?");
    assert_eq!(wire.as_array().map(Vec::len), Some(2));
    // Every word, in order.
    let none = kit
        .search_all(std::slice::from_ref(&group), &["lunch", "noon", "see"])
        .await;
    assert_eq!(none.expect("none"), []);
    assert_eq!(kit.search_all(&[], &["lunch"]).await.expect("none"), []);

    let in_order = kit.search_in(group.clone(), &["at", "lunch"]).await;
    assert_eq!(
        in_order.expect("found").len(),
        1,
        "in the order of the words"
    );
    let matches = kit
        .search_in(group.clone(), &["lunch"])
        .await
        .expect("found");
    let wire = serde_json::to_value(&matches).expect("serialise");
    assert_eq!(wire.as_array().map(Vec::len), Some(2));
    assert_eq!(
        wire[1]["messageIdHex"], found[0].message_id_hex,
        "oldest first"
    );
    assert_eq!(wire[0]["messageIdHex"], found[1].message_id_hex);
    assert_eq!(wire[0]["sender"], *me);
    assert_eq!(kit.search_in(group.clone(), &[]).await.expect("none"), []);

    for bad in ["", "zz"] {
        assert_eq!(
            code(kit.search_all(&[bad.to_owned()], &["lunch"]).await),
            "InvalidHex"
        );
        assert_eq!(
            code(kit.search_in(bad.to_owned(), &["lunch"]).await),
            "InvalidHex"
        );
    }
    kit.app.state::<SessionState>().deactivate().await;
    assert_eq!(
        code(
            kit.search_all(std::slice::from_ref(&group), &["lunch"])
                .await
        ),
        "scopeClosed"
    );
    assert_eq!(code(kit.search_in(group, &["lunch"]).await), "scopeClosed");
    kit.owner.shut_down().await;
}
