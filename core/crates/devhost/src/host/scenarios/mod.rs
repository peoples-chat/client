// SPDX-License-Identifier: AGPL-3.0-only
//! The scenarios: each fills an empty world through the core's own commands, so a world can only be in a state the
//! app can be in (docs/core-split/dev-host.md). Some go on once the page is there: one of the people plays a part.

pub(super) mod calls;
mod default;
mod new;
mod steps;

use super::world::Empty;

/// The scenario a page gets when it asks for none.
pub(crate) const DEFAULT: &str = "new";

/// A new install and nobody else: the page has no account, and nobody is on its relay. The one scenario of a world
/// on the tests' relay, where the other people are other dev hosts' (docs/e2e.md).
pub(crate) const ALONE: &str = "alone";

/// What somebody of a scenario does once the page is there to see it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Part {
    /// Ana calls the page's person.
    AnaCalls,
    /// The page's person calls Ana, who answers.
    AnaAnswers,
    /// The same, and then the connection is lost.
    TheCallFails,
}

/// A scenario by its name: the state its people bring the world to, which is what a snapshot keeps, and the part
/// that is played in each world of it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Scenario {
    pub(crate) state: &'static str,
    pub(crate) part: Option<Part>,
}

pub(crate) fn named(name: &str) -> Result<Scenario, String> {
    let (state, part) = match name {
        "alone" => (ALONE, None),
        "default" => ("default", None),
        "new" => ("new", None),
        // The fake's `?call=incoming`, `answered` and `failed`, among the chats it starts with.
        "call-incoming" => ("default", Some(Part::AnaCalls)),
        "call-answered" => ("default", Some(Part::AnaAnswers)),
        "call-failed" => ("default", Some(Part::TheCallFails)),
        other => return Err(format!("there is no scenario \"{other}\"")),
    };
    Ok(Scenario { state, part })
}

/// Brings an empty world to a scenario's state.
pub(crate) async fn fill(state: &str, world: &mut Empty) -> Result<(), String> {
    match state {
        ALONE => Ok(()),
        "default" => default::fill(world).await,
        "new" => new::fill(world).await,
        other => Err(format!("there is no state \"{other}\"")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_s_scenario_is_the_default_state_with_a_part_to_play() {
        for name in ["alone", "default", "new"] {
            let scenario = named(name).expect("a scenario");
            assert_eq!((scenario.state, scenario.part), (name, None));
        }
        for (name, part) in [
            ("call-incoming", Part::AnaCalls),
            ("call-answered", Part::AnaAnswers),
            ("call-failed", Part::TheCallFails),
        ] {
            let scenario = named(name).expect("a scenario");
            assert_eq!((scenario.state, scenario.part), ("default", Some(part)));
        }
        let refused = named("call-video").expect_err("refused");
        assert_eq!(refused, "there is no scenario \"call-video\"");
    }
}
