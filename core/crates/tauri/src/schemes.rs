// SPDX-License-Identifier: AGPL-3.0-only
//! The schemes `avatar`, `sticker` and `attachment` as Tauri asks for them: each asks the core, which answers what the
//! area answers (docs/core-split/README.md, D5). While the app is still starting there is no core, and the answer is
//! the area's "not found".

use http::Request;
use pc_domain::{Core, chats::people::pictures, conversation::stickers, media::read::serve};
use tauri::{Manager, UriSchemeContext, UriSchemeResponder, Wry};

/// Serves pictures of people and groups to the web view.
pub(crate) fn avatar(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let response = match app.try_state::<Core>() {
            Some(core) => core.avatar(request.uri().path()).await,
            None => pictures::not_found(),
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
    let path = request.uri().path();
    responder.respond(match context.app_handle().try_state::<Core>() {
        Some(core) => core.sticker(path),
        None => stickers::pictures::respond(path, None),
    });
}

/// Serves attachments to the web view.
pub(crate) fn attachment(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let response = match app.try_state::<Core>() {
            Some(core) => core.attachment(&request).await,
            None => serve::not_found(),
        };
        responder.respond(response);
    });
}
