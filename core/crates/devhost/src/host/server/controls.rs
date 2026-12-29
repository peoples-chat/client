// SPDX-License-Identifier: AGPL-3.0-only
//! What a test has somebody else of a world do while its page is open: `POST /worlds/<id>/as/<name>` with
//! `{ "command": "send_text_with_client_token", "args": { … }, "chat": "Book club" }` is that command of that person's
//! core, as their app would call it. So what the page then shows is what a real peer causes
//! (docs/core-split/dev-host.md, "The other people").
//!
//! The answer is `{ "ok": … }` or `{ "error": … }`, with what the command answered or refused with, as on a page's
//! socket. The page's own person is not steered here: the page calls its commands itself.

use http_body_util::{BodyExt as _, Limited};
use hyper::{Request, StatusCode, body::Incoming};
use serde_json::{Value, json};

use super::{Answered, BODY_LIMIT, json_answer, refused};
use crate::host::world::World;

/// The part of a world's address that names who acts.
const AS: &str = "as/";

pub(super) async fn acted(world: &World, rest: &str, request: Request<Incoming>) -> Answered {
    let Some(name) = rest.strip_prefix(AS) else {
        return refused(StatusCode::NOT_FOUND, "the dev host has nothing there");
    };
    let person = match world.other(name) {
        Ok(person) => person,
        Err(why) => return refused(StatusCode::NOT_FOUND, &why),
    };
    let body = Limited::new(request.into_body(), BODY_LIMIT)
        .collect()
        .await;
    let Ok(body) = body.map(|body| body.to_bytes()) else {
        return refused(StatusCode::PAYLOAD_TOO_LARGE, "too much for one command");
    };
    let Ok(asked) = serde_json::from_slice::<Value>(&body) else {
        return refused(StatusCode::BAD_REQUEST, "what somebody does is JSON");
    };
    let Some(command) = asked["command"].as_str() else {
        return refused(StatusCode::BAD_REQUEST, "what somebody does is a command");
    };
    let chat = match &asked["chat"] {
        Value::Null => None,
        Value::String(title) => Some(title.as_str()),
        _ => return refused(StatusCode::BAD_REQUEST, "a chat is named by its title"),
    };
    match person.does(command, asked["args"].clone(), chat).await {
        Ok(Ok(answer)) => json_answer(StatusCode::OK, &json!({ "ok": answer })),
        Ok(Err(refusal)) => json_answer(StatusCode::OK, &json!({ "error": refusal })),
        // Not the command's answer: there is no such command, or no such chat, or the person has no account.
        Err(why) => refused(StatusCode::UNPROCESSABLE_ENTITY, &why),
    }
}
