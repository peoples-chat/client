// SPDX-License-Identifier: AGPL-3.0-only
//! The calls of the scenarios `call-incoming`, `call-answered` and `call-failed`: what the fake plays for
//! `?call=incoming`, `answered` and `failed` (src/backend/fake/areas/calls.ts), done by Ana's app and the page's
//! person's. It starts when the page follows its calls, as the fake's does, so that the page sees the call begin.

use std::time::Duration;

use serde_json::{Value, json};

use super::Part;
use crate::host::world::World;

/// How long a call rings at Ana's before she takes it: long enough for the page to show that it rings.
const TAKEN_AFTER: Duration = Duration::from_secs(1);

/// How long the call of `call-failed` is connected before its connection is lost.
const LOST_AFTER: Duration = Duration::from_secs(1);

/// Plays `part` in a world whose page follows its calls in `page_scope`.
pub(crate) async fn play(part: Part, world: &World, page_scope: Value) -> Result<(), String> {
    let ava = &world.page;
    let ana = world.other("Ana")?;
    let chat = ana.chat_of_two_with(ava).await?;
    if part == Part::AnaCalls {
        let voice = json!({ "video": false });
        ana.in_chat(&chat, "start_call", voice).await?;
        return Ok(());
    }
    // The fake starts the call for the page's person, without anybody pressing Call: so does this.
    let hers = ana.follows_calls().await?;
    let voice = json!({ "scopeId": page_scope, "groupIdHex": chat, "video": false });
    let placed = ava.ask("start_call", voice).await?;
    let id = placed["callId"].clone();
    let rings = |call: &Value| call["callId"] == id && call["state"]["type"] == "ringing";
    hers.until("the call rings at Ana's", rings).await?;
    tokio::time::sleep(TAKEN_AFTER).await;
    let taken = json!({ "scopeId": ana.scope().await?, "callId": id });
    ana.ask("accept_call", taken).await?;
    if part == Part::TheCallFails {
        let connected = |call: &Value| call["callId"] == id && call["media"] == "connected";
        hers.until("Ana is connected", connected).await?;
        tokio::time::sleep(LOST_AFTER).await;
        world.lose_calls();
    }
    Ok(())
}
