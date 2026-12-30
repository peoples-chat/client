// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (decodePunycodeLabel)
//! A label of a host as its letters, to show what an address in another script reads as before it is opened.

/// No more letters than are shown of a host.
const MAX_OUTPUT: usize = 96;
/// Past this a number is none the algorithm means: a label of 63 letters stays far below it.
const MAX_NUMBER: u64 = (1 << 53) - 1;

fn digit_of(letter: char) -> Option<u64> {
    match letter {
        '0'..='9' => Some(u64::from(letter) - 22),
        'A'..='Z' => Some(u64::from(letter) - 65),
        'a'..='z' => Some(u64::from(letter) - 97),
        _ => None,
    }
}

fn adapted(delta: u64, count: u64, first: bool) -> u64 {
    let mut rest = if first { delta / 700 } else { delta / 2 };
    rest += rest / count;
    let mut k = 0;
    while rest > 455 {
        rest /= 35;
        k += 36;
    }
    k + (36 * rest) / (rest + 38)
}

fn bounded(number: Option<u64>) -> Option<u64> {
    number.filter(|number| *number <= MAX_NUMBER)
}

/// A label without its `xn--` (RFC 3492). None when it is not valid, or longer than what is shown.
pub fn decode_label(input: &str) -> Option<String> {
    let (basic, encoded) = input.rsplit_once('-').unwrap_or(("", input));
    let mut output: Vec<char> = basic.chars().collect();
    if !basic.is_ascii() {
        return None;
    }
    let mut letters = encoded.chars();
    let (mut n, mut i, mut bias) = (128_u64, 0_u64, 72_u64);
    while !letters.as_str().is_empty() {
        let before = i;
        let mut weight = 1_u64;
        let mut k = 36_u64;
        loop {
            let digit = digit_of(letters.next()?)?;
            i = bounded(digit.checked_mul(weight)?.checked_add(i))?;
            let threshold = if k <= bias {
                1
            } else if k >= bias + 26 {
                26
            } else {
                k - bias
            };
            if digit < threshold {
                break;
            }
            weight = bounded(weight.checked_mul(36 - threshold))?;
            k += 36;
        }
        let count = output.len() + 1;
        if count > MAX_OUTPUT {
            return None;
        }
        let count = count as u64;
        bias = adapted(i - before, count, before == 0);
        n += i / count;
        // Not a letter: past the last one, or half of a pair.
        let letter = char::from_u32(u32::try_from(n).ok()?)?;
        output.insert(usize::try_from(i % count).ok()?, letter);
        i = i % count + 1;
    }
    Some(output.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_label_is_read_as_its_letters() {
        assert_eq!(decode_label("bcher-kva").as_deref(), Some("bücher"));
        assert_eq!(decode_label("mnchen-3ya").as_deref(), Some("münchen"));
        // Nothing but encoded letters, and nothing encoded.
        // Cyrillic letters that read as "apple".
        let apple = "\u{430}\u{440}\u{440}\u{4cf}\u{435}";
        assert_eq!(decode_label("80ak6aa92e").as_deref(), Some(apple));
        assert_eq!(decode_label("abc-").as_deref(), Some("abc"));
    }

    #[test]
    fn a_label_that_is_not_valid_is_none() {
        for bad in [
            "bcher-kv!",
            "hz767205604493046e",
            "ü-kva",
            "a-999999999999999999999999",
        ] {
            assert_eq!(decode_label(bad), None, "{bad}");
        }
        // Longer than what is shown of a host.
        assert_eq!(decode_label(&"a".repeat(7900)), None);
    }
}
