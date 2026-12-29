// SPDX-License-Identifier: AGPL-3.0-only
//! A new install: the page has no account. One other person is there, Ana, so that there is somebody to start a chat
//! with once the page has signed up.

use super::Empty;

pub(super) async fn fill(world: &mut Empty) -> Result<(), String> {
    world.person("Ana").await?.sign_up().await
}
