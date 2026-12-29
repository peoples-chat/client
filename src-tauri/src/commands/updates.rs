// SPDX-License-Identifier: AGPL-3.0-only
//! The updater of the direct downloads (docs/updates.md). Where there is none, the status says `off` and why, and the
//! commands that would act answer `off`.

pub use pc_domain::api::updates::*;

pc_domain::updates_api!(table_commands $);
