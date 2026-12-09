// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation tokens (docs/invite-protocol.md, sections 2, 4 and 5).
//! The token of an invite link, the link itself, and the hidden message that carries the token.

use std::fmt;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};

/// The app's own inner kind for the token message. Never a row of a chat, its preview, its unread count or a
/// notification (section 7).
pub const KIND: u64 = 9910;

/// The link's address before the `npub`.
pub const LINK_PREFIX: &str = "https://on.peoples.chat/";

/// Characters of a token: 16 bytes in unpadded base64url.
pub const TOKEN_LENGTH: usize = 22;

/// Whether a message of this kind is a token message.
pub fn is_token_message(kind: u64) -> bool {
    kind == KIND
}

/// 16 random bytes, written as 22 characters of unpadded base64url.
#[derive(Clone, PartialEq, Eq)]
pub struct Token(String);
crate::ipc::redact!(Token);

impl Token {
    /// From the operating system's random source.
    pub fn random() -> Self {
        let mut bytes = [0_u8; 16];
        getrandom::fill(&mut bytes).expect("the system's randomness");
        Self(URL_SAFE_NO_PAD.encode(bytes))
    }

    /// A token only when it is exactly 22 characters of `A`–`Z`, `a`–`z`, `0`–`9`, `-` and `_` (section 2).
    pub fn parse(text: &str) -> Option<Self> {
        let valid = text.len() == TOKEN_LENGTH
            && text
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
        valid.then(|| Self(text.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for Token {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

/// `https://on.peoples.chat/<npub>#<token>`.
pub fn link(npub: &str, token: &str) -> String {
    format!("{LINK_PREFIX}{npub}#{token}")
}

/// Whether two tokens are the same, in a time that does not depend on where they differ.
pub fn same(left: &str, right: &str) -> bool {
    let (left, right) = (left.as_bytes(), right.as_bytes());
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0_u8, |differs, (a, b)| differs | (a ^ b))
        == 0
}

/// The content of a token message: `{"v":1,"token":"<22 characters>"}` (section 5).
#[derive(Serialize, Deserialize)]
struct Content {
    v: u64,
    token: String,
}

/// What a token message of the joiner's carries.
pub fn content(token: &Token) -> String {
    serde_json::to_string(&Content {
        v: 1,
        token: token.0.clone(),
    })
    .expect("a token message is JSON")
}

/// The token in a token message's content. Content that is not that JSON, a `v` other than 1, or a token of another form
/// carries none.
pub fn read_content(content: &str) -> Option<Token> {
    let content: Content = serde_json::from_str(content).ok()?;
    if content.v != 1 {
        return None;
    }
    Token::parse(&content.token)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_is_22_characters_of_base64url_and_new_each_time() {
        let first = Token::random();
        let second = Token::random();
        assert_eq!(first.as_str().len(), TOKEN_LENGTH);
        assert!(Token::parse(first.as_str()).is_some());
        assert_ne!(first, second);
        assert_eq!(
            URL_SAFE_NO_PAD
                .decode(first.as_str())
                .expect("base64url")
                .len(),
            16
        );
    }

    #[test]
    fn only_exactly_22_url_safe_characters_are_a_token() {
        assert!(Token::parse("AAAAAAAAAAAAAAAAAAAAAA").is_some());
        assert!(Token::parse("a-_Z09a-_Z09a-_Z09a-_Z").is_some());
        assert!(Token::parse("AAAAAAAAAAAAAAAAAAAAA").is_none(), "21");
        assert!(Token::parse("AAAAAAAAAAAAAAAAAAAAAAA").is_none(), "23");
        assert!(Token::parse("AAAAAAAAAAAAAAAAAAAAA=").is_none());
        assert!(Token::parse("AAAAAAAAAAAAAAAAAAAAA+").is_none());
        assert!(Token::parse("AAAAAAAAAAAAAAAAAAAAA/").is_none());
        assert!(Token::parse("").is_none());
    }

    #[test]
    fn the_message_carries_the_token_in_version_1_and_nothing_else_is_read() {
        let token = Token::random();
        let text = content(&token);
        assert_eq!(text, format!(r#"{{"v":1,"token":"{token}"}}"#));
        assert_eq!(read_content(&text), Some(token.clone()));
        assert_eq!(
            read_content(&format!(r#"{{"v":2,"token":"{token}"}}"#)),
            None
        );
        assert_eq!(read_content(r#"{"v":1,"token":"short"}"#), None);
        assert_eq!(read_content(token.as_str()), None, "not JSON");
        assert_eq!(read_content(r#"{"v":1}"#), None);
    }

    #[test]
    fn the_link_puts_the_token_after_the_hash() {
        assert_eq!(
            link("npub1abc", "AAAAAAAAAAAAAAAAAAAAAA"),
            "https://on.peoples.chat/npub1abc#AAAAAAAAAAAAAAAAAAAAAA"
        );
    }

    #[test]
    fn tokens_compare_whole() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "abcd"));
    }

    #[test]
    fn only_kind_9910_is_a_token_message() {
        assert!(is_token_message(9910));
        assert!(!is_token_message(9));
        assert!(!is_token_message(10));
        assert!(!is_token_message(9911));
    }
}
