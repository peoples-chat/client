// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Components/WNPhotoSourcePicker.swift, as the back end sees the picker
//! The Mac's way to the Photos picker (macos/Picker/PhotosPicker.swift, #1078): a limit goes in; what was chosen comes back
//! as soon as the user pressed Add, then one answer once the copies are made, in the JSON the iOS plugin answers with
//! (`follow_pick`, `chosen_from` and `picked_from_answer`, tested in src-tauri/src/commands/share.rs). The radio plugin's
//! src/macos.rs does the same for its commands.

use std::ffi::{CStr, c_char, c_void};

use tauri::async_runtime::{Sender, channel};

use crate::{Error, Heard, PickedMedia, PickingKind};

type Reply = extern "C" fn(*mut c_void, bool, *const c_char);
type Chosen = extern "C" fn(*mut c_void, *const c_char);

unsafe extern "C" {
    fn peoples_chat_share_can_pick_media() -> bool;
    fn peoples_chat_share_pick_media(
        limit: u32,
        pictures_only: bool,
        chosen: Chosen,
        reply: Reply,
        context: *mut c_void,
    );
    fn peoples_chat_share_copy_as_picked(
        paths: *const c_char,
        chosen: Chosen,
        reply: Reply,
        context: *mut c_void,
    );
}

/// The files at `paths` through the picker's own copies and answers, without its window (`crate::copy_as_picked`).
pub(crate) async fn copy_as_picked(
    paths: &[String],
    on_chosen: impl FnOnce(Vec<PickingKind>),
) -> Result<PickedMedia, Error> {
    let paths = std::ffi::CString::new(serde_json::to_string(paths).map_err(|_| Error::Native)?)
        .map_err(|_| Error::Native)?;
    let (sender, heard) = channel::<Heard>(2);
    let context = Box::into_raw(Box::new(sender)).cast::<c_void>();
    // SAFETY: as in `pick_media`; `paths` lives for the call, and Swift reads it before it returns.
    unsafe {
        peoples_chat_share_copy_as_picked(paths.as_ptr(), on_chosen_kinds, on_reply, context)
    };
    crate::follow_pick(heard, on_chosen).await
}

/// Whether this Mac has the Photos picker (macOS 13 and later).
pub(crate) fn can_pick_media() -> bool {
    // SAFETY: a function of the Swift package that takes nothing and only asks the system's version.
    unsafe { peoples_chat_share_can_pick_media() }
}

/// Opens the picker for at most `limit`, photos only when `pictures_only` (#1095), tells `on_chosen` what was chosen when
/// it closes, and answers once what was picked is copied.
pub(crate) async fn pick_media(
    limit: u32,
    pictures_only: bool,
    on_chosen: impl FnOnce(Vec<PickingKind>),
) -> Result<PickedMedia, Error> {
    let (sender, heard) = channel::<Heard>(2);
    let context = Box::into_raw(Box::new(sender)).cast::<c_void>();
    // SAFETY: `on_reply` takes back `context` once: Swift answers each call exactly once, also when it is let go of, and
    // calls `on_chosen` only before it answers.
    unsafe {
        peoples_chat_share_pick_media(limit, pictures_only, on_chosen_kinds, on_reply, context)
    };
    crate::follow_pick(heard, on_chosen).await
}

/// A NUL-terminated string Swift passes for the call, or null.
fn text(json: *const c_char) -> Option<String> {
    // SAFETY: Swift passes a NUL-terminated string that lives for the call, or null.
    (!json.is_null()).then(|| {
        unsafe { CStr::from_ptr(json) }
            .to_string_lossy()
            .into_owned()
    })
}

extern "C" fn on_chosen_kinds(context: *mut c_void, json: *const c_char) {
    // SAFETY: `pick_media` made the context from this box, and Swift tells what was chosen before it answers, which is
    // when `on_reply` frees it.
    let sender = unsafe { &*context.cast::<Sender<Heard>>() };
    let _ = sender.try_send(Heard::Chosen(crate::chosen_from(text(json).as_deref())));
}

extern "C" fn on_reply(context: *mut c_void, resolved: bool, json: *const c_char) {
    // SAFETY: `pick_media` made the context from this box, and Swift answers once.
    let sender = unsafe { Box::from_raw(context.cast::<Sender<Heard>>()) };
    let _ = sender.try_send(Heard::Answered(resolved, text(json)));
}
