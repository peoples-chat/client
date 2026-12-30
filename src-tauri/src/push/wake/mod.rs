// SPDX-License-Identifier: AGPL-3.0-only
//! What an Android push starts is the core's (`pc_domain::notify::push::wake`): who takes the wake on, the tries and
//! their budget. Here are the functions Kotlin calls them through, and the Kotlin they call back (`android.rs`).

mod android;

use pc_domain::notify::push::wake::*;
