// SPDX-License-Identifier: AGPL-3.0-only
//! The scenarios: each fills an empty world through the core's own commands, so a world can only be in a state the
//! app can be in (docs/core-split/dev-host.md).

mod new;

use super::world::Empty;

/// The scenario a page gets when it asks for none.
pub(crate) const DEFAULT: &str = "new";

pub(crate) async fn fill(scenario: &str, world: &mut Empty) -> Result<(), String> {
    match scenario {
        "new" => new::fill(world).await,
        other => Err(format!("there is no scenario \"{other}\"")),
    }
}
