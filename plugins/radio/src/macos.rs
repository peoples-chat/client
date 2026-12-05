// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1045). White Noise has no radio.
//! The Mac's way to the Swift plugin (macos/Bridge/RadioBridge.swift): a command and its arguments as JSON go in, one answer
//! comes back, and a `connect` gives a channel for what the link brings. The same JSON as Tauri's mobile plugins carry.

use std::ffi::{CStr, CString, c_char, c_void};

use serde::Serialize;
use serde::de::DeserializeOwned;
use tauri::async_runtime::{Sender, channel};

use crate::{Error, LinkMessage};

type Reply = extern "C" fn(*mut c_void, bool, *const c_char);
type Event = extern "C" fn(*mut c_void, *const c_char);
type Release = extern "C" fn(*mut c_void);

unsafe extern "C" {
    fn peoples_chat_radio_invoke(
        command: *const c_char,
        args: *const c_char,
        reply: Reply,
        reply_context: *mut c_void,
        event: Option<Event>,
        event_context: *mut c_void,
        release: Option<Release>,
    );
}

/// What a call answered: resolved or not, and its JSON.
type Answered = (bool, Option<String>);

/// What a link's messages go to.
type OnMessage = Box<dyn Fn(LinkMessage) + Send + Sync>;

/// The argument a channel goes as, as Tauri writes one: Swift's `Channel` reads it.
pub(crate) const CHANNEL: &str = "__CHANNEL__:1";

/// Calls `command` with `args`, and reads its answer as `T`. `on_message`, for a `connect`, hears the link's messages.
pub(crate) async fn call<T: DeserializeOwned>(
    command: &str,
    args: impl Serialize,
    on_message: Option<OnMessage>,
) -> Result<T, Error> {
    let command = CString::new(command).map_err(|_| link("a command with a NUL"))?;
    let args = serde_json::to_string(&args).map_err(|error| link(&error.to_string()))?;
    let args = CString::new(args).map_err(|_| link("arguments with a NUL"))?;
    let (sender, mut answers) = channel::<Answered>(1);
    let reply_context = Box::into_raw(Box::new(sender)).cast::<c_void>();
    let (event, event_context, release): (Option<Event>, *mut c_void, Option<Release>) =
        match on_message {
            Some(on_message) => (
                Some(on_event),
                Box::into_raw(Box::new(on_message)).cast::<c_void>(),
                Some(on_release),
            ),
            None => (None, std::ptr::null_mut(), None),
        };
    // SAFETY: the strings live until the call returns, and Swift copies them. `on_reply` takes back `reply_context` once,
    // and `on_release` takes back `event_context` once, after the last `on_event`.
    unsafe {
        peoples_chat_radio_invoke(
            command.as_ptr(),
            args.as_ptr(),
            on_reply,
            reply_context,
            event,
            event_context,
            release,
        );
    }
    let (resolved, json) = answers
        .recv()
        .await
        .ok_or_else(|| link("the call ended without an answer"))?;
    answer(resolved, json.as_deref())
}

/// The answer as `T`, or the refusal it is.
pub(crate) fn answer<T: DeserializeOwned>(resolved: bool, json: Option<&str>) -> Result<T, Error> {
    if resolved {
        serde_json::from_str(json.unwrap_or("null")).map_err(|error| link(&error.to_string()))
    } else {
        #[derive(serde::Deserialize)]
        struct Rejected {
            message: Option<String>,
            code: Option<String>,
        }
        let rejected: Rejected = json
            .and_then(|json| serde_json::from_str(json).ok())
            .unwrap_or(Rejected {
                message: None,
                code: None,
            });
        Err(Error::Refused {
            code: rejected.code.unwrap_or_else(|| "link".to_owned()),
            message: rejected.message.unwrap_or_default(),
        })
    }
}

/// A link's message as the channel sends it, if it is one.
pub(crate) fn message(json: &str) -> Option<LinkMessage> {
    serde_json::from_str(json).ok()
}

fn link(message: &str) -> Error {
    Error::Refused {
        code: "link".to_owned(),
        message: message.to_owned(),
    }
}

/// Text from Swift, if any.
fn text(json: *const c_char) -> Option<String> {
    // SAFETY: Swift passes a NUL-terminated string that lives for the call, or null.
    (!json.is_null()).then(|| {
        unsafe { CStr::from_ptr(json) }
            .to_string_lossy()
            .into_owned()
    })
}

extern "C" fn on_reply(context: *mut c_void, resolved: bool, json: *const c_char) {
    // SAFETY: `call` made the context from this box, and Swift answers once.
    let sender = unsafe { Box::from_raw(context.cast::<Sender<Answered>>()) };
    let _ = sender.try_send((resolved, text(json)));
}

extern "C" fn on_event(context: *mut c_void, json: *const c_char) {
    // SAFETY: `call` made the context from this box; Swift sends on it only until it releases it.
    let on_message = unsafe { &*context.cast::<OnMessage>() };
    if let Some(message) = text(json).as_deref().and_then(message) {
        on_message(message);
    }
}

extern "C" fn on_release(context: *mut c_void) {
    // SAFETY: `call` made the context from this box, and Swift releases it once, after its last message.
    drop(unsafe { Box::from_raw(context.cast::<OnMessage>()) });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_resolved_answer_is_read_as_its_type() {
        #[derive(serde::Deserialize, Debug, PartialEq)]
        struct Mtu {
            mtu: u16,
        }
        assert_eq!(
            answer::<Mtu>(true, Some(r#"{"mtu":185}"#)),
            Ok(Mtu { mtu: 185 })
        );
        // `invoke.resolve()` sends nothing.
        assert!(answer::<serde::de::IgnoredAny>(true, None).is_ok());
    }

    #[test]
    fn a_rejection_keeps_its_code_and_words() {
        assert_eq!(
            answer::<serde::de::IgnoredAny>(
                false,
                Some(r#"{"message":"Bluetooth is off","code":"bluetoothOff"}"#)
            )
            .unwrap_err(),
            Error::Refused {
                code: "bluetoothOff".to_owned(),
                message: "Bluetooth is off".to_owned()
            }
        );
        assert_eq!(
            answer::<serde::de::IgnoredAny>(false, Some("not json")).unwrap_err(),
            Error::Refused {
                code: "link".to_owned(),
                message: String::new()
            }
        );
    }

    #[test]
    fn the_channel_carries_notifications_and_the_end_of_the_link() {
        assert_eq!(
            message(r#"{"type":"notified","value":[1,2,255]}"#),
            Some(LinkMessage::Notified {
                value: vec![1, 2, 255]
            })
        );
        assert_eq!(message(r#"{"type":"closed"}"#), Some(LinkMessage::Closed));
        assert_eq!(message(r#"{"type":"other"}"#), None);
    }
}
