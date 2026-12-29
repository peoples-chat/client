// SPDX-License-Identifier: AGPL-3.0-only
//! The radio path of the active account: the radio and the hour's airtime, pairing a radio over USB, the contacts' radios,
//! how each chat can be reached, and the radio fields of the messages that travelled by radio. `openRadioChanges` says
//! when to ask again. Sending needs no command: the sends of the core (`api/messages.rs`) go by radio when the rules say
//! so. See docs/radio.md.

pub use pc_domain::api::radio::*;

pc_domain::radio_api!(table_commands $);

#[cfg(test)]
#[path = "../radio/command_tests.rs"]
mod command_tests;
