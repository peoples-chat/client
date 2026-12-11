// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#509). White Noise has no radio.
//! The connected radio's channels (docs/radio.md, "Channels"): MeshCore group text, such as on the "Public" channel with
//! its well-known key. Anyone with a channel's key reads what goes on it: it is not Marmot, it is not end-to-end
//! encrypted to anyone in particular, and nothing of it goes to the relays or into MDK.
//!
//! The path reads the channels the radio has, and never changes them: no adding, removing or re-keying. It keeps each
//! channel's messages in the account's radio store, the last [`CHANNEL_HISTORY`] of each, by the radio's public key and
//! the channel's index on it. A message sent to a channel counts against the same hourly airtime as a direct one
//! ([`super::HOURLY_AIRTIME`]).

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use specta::Type;

use super::*;
#[cfg(doc)]
use crate::radio::CHANNEL_HISTORY;
use crate::radio::airtime::channel_airtime;
use crate::radio::{ChannelMessage, RadioChannel, channel_sender, channel_text_limit};

/// Why a channel's list could not be read, or a message not sent to it. Nothing went on the air.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RadioChannelProblem {
    /// No MeshCore radio is paired, or its link is down.
    NoRadio,
    /// The radio has no channel with that index.
    UnknownChannel,
    /// The text is empty.
    Empty,
    /// The text, with the radio's name in front of it, is longer than one MeshCore message holds.
    TooLong,
    /// The text holds a character the radio can't send.
    InvalidText,
    /// It would take the last hour's airtime over the app's share.
    AirtimeUsed,
    /// The radio refused or didn't answer.
    Failed,
}

impl std::fmt::Display for RadioChannelProblem {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::NoRadio => "no radio is connected",
            Self::UnknownChannel => "the radio has no such channel",
            Self::Empty => "the text is empty",
            Self::TooLong => "the text is too long for a channel message",
            Self::InvalidText => "the text holds a character the radio can't send",
            Self::AirtimeUsed => "the hour's airtime is used",
            Self::Failed => "the radio failed",
        })
    }
}

impl RadioPath {
    /// The channels on the connected radio, by index: read from it the first time, then as read until the link is
    /// replaced. Fails with `noRadio` while no MeshCore radio is connected.
    pub async fn channels(&self) -> Result<Vec<RadioChannel>, RadioChannelProblem> {
        let (radio, info) = self.channel_radio()?;
        if let Some(read) = self.link().as_ref().and_then(|link| link.channels.clone()) {
            return Ok(read);
        }
        let channels = radio.channels().await.map_err(|error| {
            log::warn!("could not read the radio's channels: {error}");
            channel_problem(&error)
        })?;
        if let Some(link) = self.link().as_mut()
            && link.info.public_key == info.public_key
        {
            link.channels = Some(channels.clone());
        }
        Ok(channels)
    }

    /// The messages kept of the channel `channel` of the paired radio, oldest first, at most [`CHANNEL_HISTORY`]: also
    /// while its link is down. None without a radio.
    pub fn channel_messages(&self, channel: u8) -> Vec<ChannelMessage> {
        let radio = self
            .link()
            .as_ref()
            .map(|link| link.info.public_key.clone())
            .or_else(|| {
                self.store()
                    .pairing()
                    .map(|pairing| pairing.radio.addr.key().to_owned())
            });
        radio.map_or_else(Vec::new, |radio| {
            self.store().channel_messages(&radio, channel)
        })
    }

    /// Sends `text` to the channel `channel` of the connected radio, within the hour's airtime, as a direct message is
    /// ([`RadioPath::airtime_left`]); logs it as a transmission, keeps it, and tells [`RadioUpdate::Channel`]. Nobody
    /// confirms a channel message.
    pub async fn send_channel(
        &self,
        channel: u8,
        text: &str,
    ) -> Result<ChannelMessage, RadioChannelProblem> {
        if text.trim().is_empty() {
            return Err(RadioChannelProblem::Empty);
        }
        if text.contains('\0') {
            return Err(RadioChannelProblem::InvalidText);
        }
        let (radio, info) = self.channel_radio()?;
        if text.len() > channel_text_limit(&info.name) {
            return Err(RadioChannelProblem::TooLong);
        }
        if !self
            .channels()
            .await?
            .iter()
            .any(|known| known.index == channel)
        {
            return Err(RadioChannelProblem::UnknownChannel);
        }
        let (bytes, airtime) = channel_airtime(&info.settings, info.name.len(), text.len());
        let (used, _) = self.store().airtime_used(now_ms());
        if Duration::from_millis(used) + airtime > self.hourly_airtime() {
            log::info!("a channel message wasn't sent: the hour's airtime is used");
            return Err(RadioChannelProblem::AirtimeUsed);
        }
        radio
            .send_channel_text(channel, text)
            .await
            .map_err(|error| {
                log::warn!("the radio didn't send a channel message: {error}");
                channel_problem(&error)
            })?;
        self.log_transmission(bytes, airtime, TransmissionReason::Channel);
        let now = now_ms();
        let message = ChannelMessage {
            channel,
            sender: Some(info.name),
            text: text.to_owned(),
            // The radio stamps it in whole seconds.
            sent_at: now / 1000 * 1000,
            kept_at: now,
            outgoing: true,
            hops: None,
            snr_quarter_db: None,
        };
        self.keep_channel_message(&info.public_key, message.clone());
        Ok(message)
    }

    /// Keeps a message the radio received on its channel `channel`, as the radio gives it (`Name: text`).
    pub(super) fn channel_text_received(
        &self,
        channel: u8,
        text: &str,
        sent_at: u64,
        arrival: Arrival,
    ) {
        let Some(radio) = self
            .link()
            .as_ref()
            .map(|link| link.info.public_key.clone())
        else {
            return;
        };
        let (sender, text) = channel_sender(text);
        log::info!("kept a message of channel {channel}");
        self.keep_channel_message(
            &radio,
            ChannelMessage {
                channel,
                sender: sender.map(str::to_owned),
                text: text.to_owned(),
                sent_at,
                kept_at: now_ms(),
                outgoing: false,
                hops: arrival.hops,
                snr_quarter_db: arrival.snr_quarter_db,
            },
        );
    }

    fn keep_channel_message(&self, radio: &str, message: ChannelMessage) {
        let channel = message.channel;
        if let Err(error) = self.store().add_channel_message(radio, message) {
            log::warn!("could not keep a channel message: {error}");
        }
        self.tell(RadioUpdate::Channel {
            radio: radio.to_owned(),
            channel,
        });
    }

    /// The connected MeshCore radio, and what it reported of itself.
    fn channel_radio(&self) -> Result<(Arc<dyn Radio>, RadioInfo), RadioChannelProblem> {
        self.link()
            .as_ref()
            .filter(|link| link.connected && link.info.mesh == Mesh::MeshCore)
            .map(|link| (Arc::clone(&link.radio), link.info.clone()))
            .ok_or(RadioChannelProblem::NoRadio)
    }
}

fn channel_problem(error: &RadioError) -> RadioChannelProblem {
    match error {
        RadioError::NotConnected => RadioChannelProblem::NoRadio,
        RadioError::UnknownChannel(_) => RadioChannelProblem::UnknownChannel,
        RadioError::TooLong { .. } => RadioChannelProblem::TooLong,
        RadioError::InvalidText => RadioChannelProblem::InvalidText,
        _ => RadioChannelProblem::Failed,
    }
}

#[cfg(test)]
#[path = "channels_tests.rs"]
mod tests;
