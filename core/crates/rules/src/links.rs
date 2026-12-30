// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/main.odin (the link in the arguments) and
// whitenoise-mac/whitenoise-mac/Core/MarmotProfileLink.swift (inbound links are untrusted)
//! Links the computer opens the app with: as an argument of a launch, of a second launch that the running app takes over,
//! or from the system's own event on a Mac. What a link means is the page's (`src/features/lock/links.ts`): the scheme is
//! not this app's alone, so everything else is checked there.

/// The schemes the app registers on a computer.
pub const SCHEMES: [&str; 2] = ["peopleschat", "marmot"];
/// As the page: a longer one is no link of ours.
const MAX_LENGTH: usize = 4096;

/// Whether `text` is a link of one of the app's schemes.
pub fn is_app_link(text: &str) -> bool {
    let text = text.trim();
    if text.len() > MAX_LENGTH {
        return false;
    }
    text.split_once(':')
        .is_some_and(|(scheme, _)| SCHEMES.iter().any(|ours| scheme.eq_ignore_ascii_case(ours)))
}

/// The link among a launch's arguments: the last one, as a newer link replaces an older one. The program's own path is
/// never one.
pub fn link_in_args<S: AsRef<str>>(args: &[S]) -> Option<String> {
    args.iter()
        .skip(1)
        .map(AsRef::as_ref)
        .rfind(|arg| is_app_link(arg))
        .map(|link| link.trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_apps_schemes_are_links() {
        assert!(is_app_link("marmot://profile/npub1abc"));
        assert!(is_app_link("PeoplesChat://chat/abcd"));
        assert!(!is_app_link("https://on.peoples.chat/npub1abc"));
        assert!(!is_app_link("nostr:npub1abc"));
        assert!(!is_app_link("--hidden"));
        assert!(!is_app_link(&format!(
            "marmot://{}",
            "a".repeat(MAX_LENGTH)
        )));
    }

    #[test]
    fn the_last_link_of_a_launch_is_taken_and_the_program_is_skipped() {
        assert_eq!(link_in_args(&["marmot://profile/a"]), None);
        assert_eq!(
            link_in_args(&[
                "/app",
                "marmot://profile/a",
                "--x",
                " peopleschat://chat/bb "
            ])
            .as_deref(),
            Some("peopleschat://chat/bb")
        );
        assert_eq!(link_in_args(&["/app", "--flag"]), None);
    }
}
