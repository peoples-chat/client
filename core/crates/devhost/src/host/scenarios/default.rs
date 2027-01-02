// SPDX-License-Identifier: AGPL-3.0-only
//! The app as somebody has used it for a while, with the chats the fake starts with (`src/backend/fake/chats.ts`): the
//! page's person is Ava, who has a chat with Ana, one with Ben, and groups with the two and Carla. Each chat is in one
//! of the states a chat list shows. Her device has a second profile, Bo Marsh's, which has nothing in it.

use serde_json::json;

use super::{Empty, steps::a_second_later};

pub(super) async fn fill(world: &mut Empty) -> Result<(), String> {
    for name in ["Ana", "Ben", "Carla"] {
        world.person(name).await?.sign_up().await?;
    }
    // The device has a profile to switch to, as the fake's has.
    "Ava".clone_into(&mut world.page.name);
    world.page.sign_up_beside("Bo Marsh").await?;
    let (ava, others) = world.everybody();
    let [ana, ben, carla] = others else {
        return Err("the scenario has three other people".to_owned());
    };
    let friends = [ana, ben, carla];
    let me = [ava, ben, carla];

    // The chats, the one whose latest message is oldest first. A group Ava made is hers to manage, with Ana where the
    // fake has a second admin.
    let running = ana.group("Running group", &me).await?;
    let old_flat = ava.group("Old flat", &friends).await?;
    let weekend = ava.group("Weekend trip", &friends).await?;
    let neighbours = ava.group("Neighbours", &friends).await?;
    let book_club = ana.group("Book club", &me).await?;
    for chat in [&running, &book_club] {
        ava.accept(chat).await?;
    }
    // She has looked into it: MDK counts as unread only what comes to a chat after it was first opened.
    ava.in_chat(&book_club, "initialize_chat_read_state", json!({}))
        .await?;
    // Everybody is in every group: each of them could say something in it.
    for chat in [&running, &old_flat, &weekend, &neighbours, &book_club] {
        ben.accept(chat).await?;
        carla.accept(chat).await?;
    }
    for chat in [&old_flat, &weekend, &neighbours] {
        ana.accept(chat).await?;
    }
    for chat in [&old_flat, &neighbours] {
        let ana_s = json!({ "memberRef": ana.npub()? });
        ava.in_chat(chat, "promote_admin", ana_s).await?;
    }

    // She left this one. Ana, who manages it, let her go, which is the last that happened in it.
    carla.say(&running, "Tomorrow at seven").await?;
    ava.reads(&running, "Tomorrow at seven").await?;
    ava.leaves(&running).await?;

    // This one she archived.
    carla.say(&old_flat, "Thanks for everything").await?;
    ava.reads(&old_flat, "Thanks for everything").await?;
    let archived = json!({ "archived": true });
    ava.in_chat(&old_flat, "set_group_archived", archived)
        .await?;

    // Pinned, so it is first whatever comes later.
    carla.say(&weekend, "Who brings the tent?").await?;
    ava.reads(&weekend, "Who brings the tent?").await?;
    ava.in_chat(&weekend, "set_chat_pinned", json!({ "pinned": true }))
        .await?;

    // An invitation she has not answered.
    a_second_later().await;
    let choir = ana.group("Choir", &me).await?;
    ava.invited(&choir).await?;

    // Muted, with no end.
    a_second_later().await;
    carla.say(&neighbours, "The lift works again").await?;
    ava.reads(&neighbours, "The lift works again").await?;
    let muted = json!({ "duration": "indefinitely" });
    ava.in_chat(&neighbours, "set_chat_muted", muted).await?;

    // Ben, to whom she began an answer.
    a_second_later().await;
    let with_ben = ava.chat_with(ben).await?;
    ben.say(&with_ben, "On my way").await?;
    ava.reads(&with_ben, "On my way").await?;
    let draft = ava
        .in_chat(&with_ben, "selected_message_draft", json!({}))
        .await?;
    let begun = json!({
        "scopeId": ava.scope().await?,
        "revision": draft["revision"],
        "content": "I will be a bit",
        "replyToMessageIdHex": null,
        "mediaAttachments": [],
    });
    ava.ask("save_message_draft_inputs_if_revision", begun)
        .await?;

    // Three she has not read, one of which names her.
    a_second_later().await;
    let names_her = format!("nostr:{} have you read it yet?", ava.npub()?);
    for text in [
        "I finished the book last night",
        &names_her,
        "The next one is on Friday",
    ] {
        carla.say(&book_club, text).await?;
    }
    ava.hears(&book_club, "The next one is on Friday").await?;

    // Ana, with two she has not read.
    a_second_later().await;
    let with_ana = ana.chat_with(ava).await?;
    ava.in_chat(&with_ana, "initialize_chat_read_state", json!({}))
        .await?;
    ana.say(&with_ana, "Are you coming tonight?").await?;
    ana.say(&with_ana, "See you at eight").await?;
    ava.hears(&with_ana, "See you at eight").await?;
    Ok(())
}
