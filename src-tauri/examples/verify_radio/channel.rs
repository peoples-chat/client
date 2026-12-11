// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#509). White Noise has no radio.
//! `npm run verify:radio -- --channel`: one message on MeshCore's "Public" channel each way between the pair's two radios,
//! as the app sends and receives channel messages (`src/radio/channels.rs`). Each radio's channels are read, never
//! changed; the message is plain group text that anyone on the channel hears, so it says only that it is a lab check.

use std::io::Write;

use peoples_chat_lib::radio::{Radio, RadioEvent, channel_sender};
use tokio::sync::broadcast::error::RecvError;

use crate::lab::Station;
use crate::messages::{Bench, now_seconds};

/// The channel the check sends on: the one every MeshCore radio comes with.
pub const CHANNEL: &str = "Public";

/// Sends one message on [`CHANNEL`] from the pair's first radio to its second, then one back, and waits for each.
pub async fn run(bench: &Bench, out: &mut (dyn Write + Send)) -> Result<(), String> {
    let [first, second] = bench.config.pair(&bench.pair)?;
    let _ = writeln!(
        out,
        "Channel {CHANNEL:?}: {} and {}",
        first.label, second.label
    );
    let lab = bench.lab();
    let connect = async |entry| {
        lab.connect(entry)
            .await
            .map_err(|trouble| trouble.message().to_owned())
    };
    let stations = [connect(first).await?, connect(second).await?];
    let result = both_ways(bench, &stations, out).await;
    for station in stations {
        // Lets go of the port before the lab lock is released.
        station.close().await;
    }
    result
}

async fn both_ways(
    bench: &Bench,
    stations: &[Station; 2],
    out: &mut (dyn Write + Send),
) -> Result<(), String> {
    let mut slots = Vec::new();
    for station in stations {
        let label = &station.entry.label;
        let channels = station
            .radio
            .channels()
            .await
            .map_err(|error| format!("{label}: could not read its channels: {error}"))?;
        let slot = channels
            .iter()
            .find(|channel| channel.name == CHANNEL)
            .map(|channel| channel.index)
            .ok_or_else(|| format!("{label}: has no channel {CHANNEL:?} (it has {channels:?})"))?;
        let _ = writeln!(
            out,
            "ok {label}: {} channels, {CHANNEL:?} in slot {slot}",
            channels.len()
        );
        slots.push(slot);
    }
    for (from, to) in [(0, 1), (1, 0)] {
        let (sender, receiver) = (&stations[from], &stations[to]);
        let mut events = receiver.radio.events();
        let text = format!("peoples.chat lab check {}", now_seconds());
        sender
            .radio
            .send_channel_text(slots[from], &text)
            .await
            .map_err(|error| {
                format!(
                    "{}: could not send on {CHANNEL:?}: {error}",
                    sender.entry.label
                )
            })?;
        let heard = tokio::time::timeout(bench.waits.delivery, async {
            loop {
                match events.recv().await {
                    Ok(RadioEvent::ChannelTextReceived {
                        channel,
                        text: heard,
                        ..
                    }) if channel == slots[to] && channel_sender(&heard).1 == text => {
                        return Ok(heard);
                    }
                    Ok(_) | Err(RecvError::Lagged(_)) => {}
                    Err(RecvError::Closed) => return Err("its link ended".to_owned()),
                }
            }
        })
        .await
        .map_err(|_| {
            format!(
                "{}: didn't hear {}'s message on {CHANNEL:?} within {} s",
                receiver.entry.label,
                sender.entry.label,
                bench.waits.delivery.as_secs()
            )
        })?
        .map_err(|error| format!("{}: {error}", receiver.entry.label))?;
        let _ = writeln!(
            out,
            "ok {}: heard {}'s channel message as {:?}",
            receiver.entry.label,
            sender.entry.label,
            channel_sender(&heard).0.unwrap_or("nobody")
        );
    }
    Ok(())
}
