// SPDX-License-Identifier: AGPL-3.0-only
//! The schemes `avatar` and `sticker` as Tauri asks for them: each takes the area's state out of Tauri's hands and
//! answers what the area answers. The scheme `attachment` is in media/read/serve.rs. What a scheme answers is the
//! area's (docs/core-split/README.md, D5).

use http::Request;
use tauri::{Manager, UriSchemeContext, UriSchemeResponder, Wry};

use crate::{
    people::{People, pictures},
    runtime::AppRuntime,
    scope::SessionState,
    stickers,
};

/// Serves pictures of people and groups to the web view.
pub(crate) fn avatar(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let response = match (
            app.try_state::<AppRuntime>(),
            app.try_state::<SessionState>(),
            app.try_state::<People>(),
        ) {
            (Some(runtime), Some(session), Some(people)) => {
                pictures::respond(request.uri().path(), &runtime, &session, &people).await
            }
            // The app is still starting.
            _ => pictures::not_found(),
        };
        responder.respond(response);
    });
}

/// Serves pictures of stickers and custom emoji to the web view.
pub(crate) fn sticker(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let session = context.app_handle().try_state::<SessionState>();
    responder.respond(stickers::pictures::respond(
        request.uri().path(),
        session.as_deref(),
    ));
}
