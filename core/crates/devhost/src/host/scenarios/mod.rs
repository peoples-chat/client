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

/// How a step's failure begins when MDK made a group without somebody it was asked for, because their relays did not
/// answer in time (`steps.rs`, `Person::group`). Nothing is wrong with the scenario then, and the same steps give its
/// world the next time.
pub(crate) const LEFT_OUT: &str = "not in time: ";

/// How often a world is begun before its failure is the answer.
const BEGUN: usize = 3;

/// A world that `begin` builds, begun again from nothing when MDK left somebody out of a group. A world that was
/// mended instead, by inviting them again, would not be the scenario's.
pub(crate) async fn begun_again<World, Building>(
    begin: impl Fn() -> Building,
) -> Result<World, String>
where
    Building: Future<Output = Result<World, String>>,
{
    let mut begun = 1;
    loop {
        match begin().await {
            Err(why) if why.starts_with(LEFT_OUT) && begun < BEGUN => begun += 1,
            built => return built,
        }
    }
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
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    /// A build that fails as `fails` says each time it is begun, but for the last of them.
    async fn built(fails: &[&str]) -> (Result<usize, String>, usize) {
        let begun = AtomicUsize::new(0);
        let world = begun_again(|| async {
            let at = begun.fetch_add(1, Ordering::SeqCst);
            match fails.get(at) {
                Some(why) => Err((*why).to_owned()),
                None => Ok(at),
            }
        })
        .await;
        (world, begun.load(Ordering::SeqCst))
    }

    #[tokio::test]
    async fn a_world_is_begun_again_when_somebody_was_left_out_of_a_group() {
        let left_out = format!("{LEFT_OUT}Carla was left out");
        assert_eq!(built(&[]).await, (Ok(0), 1));
        assert_eq!(built(&[&left_out, &left_out]).await, (Ok(2), 3));
        // Not for ever, and not after any other failure.
        let (world, begun) = built(&[&left_out, &left_out, &left_out]).await;
        assert_eq!((world, begun), (Err(left_out.clone()), 3));
        let (world, begun) = built(&["Ava's invitation did not happen in time"]).await;
        assert!(world.is_err());
        assert_eq!(begun, 1);
    }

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
