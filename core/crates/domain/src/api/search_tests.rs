// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-mac/whitenoise-macTests (GlobalMessageSearchEngine and ConversationSearch tests).
//! The search commands over a real runtime and a relay in this process: what goes on the wire, and what is refused.

use super::*;
use crate::api::search::{
    ConversationSearch, MessageSearch, conversation_search_matches, search_messages, shared_links,
};

impl Kit {
    async fn search_all(&self, query: &str) -> Result<MessageSearch, OpenError> {
        search_messages(self.core(), self.id(), query.to_owned()).await
    }

    async fn search_in(&self, group: String, query: &str) -> Result<ConversationSearch, OpenError> {
        conversation_search_matches(self.core(), self.id(), group, query.to_owned()).await
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn messages_are_searched_where_they_are_stored() {
    let kit = Kit::new(0).await;
    for text in [
        "Lunch at noon?",
        "other",
        "the menu: https://example.com/menu.",
        "see you at **lunch**",
    ] {
        kit.send_later(text).await;
    }
    let group = kit.group_hex();
    // The query as it was typed: the core cuts it into words.
    let found = kit.search_all("  LUNCH! ").await.expect("found");
    let wire = serde_json::to_value(&found).expect("serialise");
    let me = &kit.scope.account().account_id_hex;
    assert_eq!(wire["words"], json!(["lunch"]));
    let results = &wire["results"];
    assert_eq!(results.as_array().map(Vec::len), Some(2));
    assert_eq!(
        results[0]["snippet"],
        json!({ "leading": "see you at **", "match": "lunch", "trailing": "**" })
    );
    assert_eq!(results[0]["groupIdHex"], group);
    assert_eq!(results[0]["sender"], *me);
    assert!(results[0]["timelineAt"].as_u64().is_some_and(|at| at > 0));
    assert_eq!(results[0]["messageIdHex"].as_str().map(str::len), Some(64));
    // Its chat as the list draws it, for its title and picture.
    assert!(results[0]["chat"].is_object());
    assert_eq!(results[1]["snippet"]["match"], "Lunch");
    // Every word, in order.
    let none = kit.search_all("lunch noon see").await.expect("none");
    assert!(none.results.is_empty());
    // A query without a letter or a digit looks for nothing.
    let blank = kit.search_all("?! …").await.expect("none");
    assert!(blank.words.is_empty() && blank.results.is_empty());

    let in_order = kit.search_in(group.clone(), "at lunch").await;
    assert_eq!(
        in_order.expect("found").matches.len(),
        1,
        "in the order of the words"
    );
    let matches = kit.search_in(group.clone(), "Lunch").await.expect("found");
    assert_eq!(
        matches.words,
        ["lunch"],
        "to mark them where a match is shown"
    );
    let wire = serde_json::to_value(&matches.matches).expect("serialise");
    assert_eq!(wire.as_array().map(Vec::len), Some(2));
    assert_eq!(
        wire[1]["messageIdHex"], results[0]["messageIdHex"],
        "oldest first"
    );
    assert_eq!(wire[0]["messageIdHex"], results[1]["messageIdHex"]);
    assert_eq!(wire[0]["sender"], *me);
    let blank = kit.search_in(group.clone(), "").await.expect("none");
    assert!(blank.words.is_empty() && blank.matches.is_empty());

    // The links of the shared media library.
    let links = shared_links(kit.core(), kit.id(), group.clone()).await;
    let links = serde_json::to_value(links.expect("links")).expect("serialise");
    assert_eq!(links["links"][0]["url"], "https://example.com/menu");
    assert_eq!(links["links"].as_array().map(Vec::len), Some(1));
    assert_eq!(links["truncatedAt"], serde_json::Value::Null);

    for bad in ["", "zz"] {
        assert_eq!(
            code(kit.search_in(bad.to_owned(), "lunch").await),
            "InvalidHex"
        );
        let links = shared_links(kit.core(), kit.id(), bad.to_owned()).await;
        assert_eq!(code(links), "InvalidHex");
    }
    kit.core.session().deactivate().await;
    assert_eq!(code(kit.search_all("lunch").await), "scopeClosed");
    assert_eq!(
        code(kit.search_in(group.clone(), "lunch").await),
        "scopeClosed"
    );
    let links = shared_links(kit.core(), kit.id(), group).await;
    assert_eq!(code(links), "scopeClosed");
    kit.owner.shut_down().await;
}
