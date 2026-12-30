// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/mod.rs (counts, redaction).
//! What crosses a boundary and has no behaviour: the types and helpers every crate of the core may use to put data on the
//! wire. It names no crate of ours, no MDK and no Tauri (docs/core-split/README.md, 4.2).

pub mod problems;

use serde::{Deserialize, Deserializer, Serialize, Serializer, de::Error};
use specta::Type;

/// Gives a type a `Debug` that shows its name only. For types that hold text, keys, paths or bytes.
#[macro_export]
macro_rules! redact {
    ($type:ty) => {
        impl std::fmt::Debug for $type {
            fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter
                    .debug_struct(stringify!($type))
                    .finish_non_exhaustive()
            }
        }
    };
}

/// An enum that is the same in another crate, such as MDK, converted from it: the same variants, camelCase on the
/// wire. The crate that uses it names `serde` and `specta`.
#[macro_export]
macro_rules! from_native {
    ($(#[$meta:meta])* $name:ident from $native:path { $($(#[$variant_meta:meta])* $variant:ident),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, ::serde::Serialize, ::specta::Type)]
        #[serde(rename_all = "camelCase")]
        pub enum $name { $($(#[$variant_meta])* $variant),+ }

        impl From<$native> for $name {
            fn from(value: $native) -> Self {
                type Native = $native;
                match value { $(Native::$variant => Self::$variant),+ }
            }
        }
    };
}

/// A count that is only shown: the largest `u32` when it does not fit.
pub fn saturating_u32(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

/// A `u64` as decimal text, for epochs, sequences and revisions: JavaScript numbers are exact only up to 2^53.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Type)]
#[specta(transparent)]
pub struct U64Text(#[specta(type = String)] pub u64);

impl std::fmt::Display for U64Text {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(formatter)
    }
}

impl Serialize for U64Text {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for U64Text {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer)?
            .parse()
            .map(Self)
            .map_err(|_| D::Error::custom("expected a whole number as text"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_saturate_instead_of_wrapping() {
        assert_eq!(saturating_u32(1), 1);
        assert_eq!(saturating_u32(u32::MAX as usize), u32::MAX);
        assert_eq!(saturating_u32(usize::MAX), u32::MAX);
    }

    #[test]
    fn large_numbers_cross_as_text_and_come_back() {
        let text = serde_json::to_string(&U64Text(u64::MAX)).expect("serialise");
        assert_eq!(text, "\"18446744073709551615\"");
        assert_eq!(
            serde_json::from_str::<U64Text>(&text).expect("parse"),
            U64Text(u64::MAX)
        );
        for bad in ["\"-1\"", "\"1.5\"", "\"\"", "1", "\"18446744073709551616\""] {
            assert!(serde_json::from_str::<U64Text>(bad).is_err(), "{bad}");
        }
    }
}
