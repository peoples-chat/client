// SPDX-License-Identifier: AGPL-3.0-only
// After the earlier peoples.chat client's headline bench scenario (its issue #49, "one chat survives an outage"), on this
// app's radio path over MDK (src/radio/) and with the relay's return handled as src/network/connectivity/ handles the network's
// (translated from White Noise's connectivity recovery), or noticed by the apps (#1042). White Noise has no radio.
//! `npm run verify:radio -- --outage`: one direct chat through a relay outage, on the lab's first two USB radios
//! or the pair the command line chose (`--pair usb,ble`, `--radios R1,R3`).
//!
//! Every send is the app's own: MDK's `submit_text`, then the radio path's `after_submit`, which picks the relay, the
//! radio or waiting. The relay is the harness's own, on this computer; it goes offline and comes back.
//!
//! 1. Both online: a text goes by the relay only; no radio sends a text (command 2) meanwhile, by the frame log.
//! 2. The relay goes offline: Ada sends two texts; they reach Bea by radio, are confirmed, and are her timeline's rows,
//!    in order, marked as by radio.
//! 3. Bea answers by radio.
//! 5. While still offline, Ada sends a text with a mention: MDK's id for it has a `p` tag no packet carries, so it waits,
//!    and no radio sends anything.
//! 4. The relay is back: each app tells MDK, as on the network's return. The relay copies of the three radio texts arrive,
//!    and the waiting mention is sent and arrives. With `--outage-noticed` (#1042) the run tells MDK nothing: each app
//!    notices the relay in MDK's relay liveness and runs its recovery itself, and the copies arrive within 15 s. Each message is in each timeline once, at its sender's time; the radio
//!    texts keep their radio marks (docs/radio.md, #1030), the others have none.
//!
//! Step 5 runs before step 4, as its text must be sent while the relay is away.

use std::io::Write;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use cgka_traits::GroupId;
use marmot_app::{ConversationOpenQuery, ConversationOpenTarget, LocalSendStatus};
use pc_domain::conversation::{ConversationDiff, ConversationWindowUpdate};
use pc_domain::radio::view::RadioConfirmation;
use pc_domain::radio::{Reach, SendPath};
use tokio::time::Instant;

use crate::messages::{Bench, Side, exchange, now_seconds, within};
use pc_testkit::two_clients::TestRelay;

/// MeshCore's companion command that puts a text on the air.
const SEND_TEXT: u8 = 2;

const ONLINE: &str = "Outage 1: by the relay";
const FIRST: &str = "Outage 2: by radio, first";
const SECOND: &str = "Outage 3: by radio, second";
const REPLY: &str = "Outage 4: the reply, by radio";

/// How MDK learns that the relay is back.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Return {
    /// The run tells it, as the app does when the system reports the network back (`--outage`, #49).
    Told,
    /// Nobody tells it: the network stayed up, and each app notices the relay in MDK's relay liveness and runs its
    /// recovery (`--outage-noticed`, #1042).
    Noticed,
}

/// How soon after the relay's return the apps must have noticed it, when nobody tells them: MDK tries the relay again
/// every 5 seconds.
const NOTICED_WITHIN: Duration = Duration::from_secs(15);

/// The outage scenario, once both apps share a direct chat with their radios paired and the relay up.
pub async fn scenario(
    bench: &Bench,
    relay: &TestRelay,
    ada: &Side,
    bea: &Side,
    group: &GroupId,
    back_by: Return,
    out: &mut (dyn Write + Send),
) -> Result<(), String> {
    let waits = bench.waits;
    let chat = hex::encode(group.as_slice());
    let texts_on_air = || -> Result<usize, String> {
        Ok(bench.log.sent(&ada.label, SEND_TEXT)? + bench.log.sent(&bea.label, SEND_TEXT)?)
    };

    // 1. Both online: the relay only.
    for side in [ada, bea] {
        reach(waits.app, side, &chat, Reach::Internet).await?;
    }
    let on_air = texts_on_air()?;
    let started = Instant::now();
    let (online, went) = submit(ada, group, ONLINE).await?;
    if went != SendPath::Internet {
        return Err(format!("{ONLINE:?}: went {went:?}, not by the relay"));
    }
    // The relay has no confirmation of its own: MDK reports its sends as accepted, pending, also once they arrived.
    // Arriving is what counts.
    let arrived = within(
        waits.delivery,
        &format!("{ONLINE:?} by the relay"),
        async || has(bea, group, &online).then(|| started.elapsed()),
    )
    .await?;
    let transmissions = ada.path.transmissions().len() + bea.path.transmissions().len();
    if texts_on_air()? != on_air || transmissions != 0 {
        return Err(format!(
            "{ONLINE:?}: a radio sent a text while the relay was up ({transmissions} transmissions)"
        ));
    }
    let _ = writeln!(
        out,
        "ok step 1, online: {ONLINE:?} from {} to {}: by the relay only, arrived after {:.1} s; no text to \
         either radio in the frame log",
        ada.label,
        bea.label,
        arrived.as_secs_f32()
    );

    // 2. The relay goes away: two texts by radio, in order.
    relay.set_offline(true);
    let cut = Instant::now();
    for side in [ada, bea] {
        reach(waits.app, side, &chat, Reach::Radio).await?;
    }
    let _ = writeln!(
        out,
        "ok step 2, relay offline: both chats reachable by radio after {:.1} s",
        cut.elapsed().as_secs_f32()
    );
    let first = exchange(waits.delivery, ada, bea, group, FIRST, out).await?;
    // MDK orders a chat by the second; a later second keeps the two apart once the relay copies come.
    next_second().await;
    let second = exchange(waits.delivery, ada, bea, group, SECOND, out).await?;
    let shown = window(bea, group).await?;
    let at = |id: &str| position(&shown, id);
    match (at(&first)?, at(&second)?) {
        (first_at, second_at) if first_at < second_at => {}
        _ => {
            return Err(format!(
                "{}: the two radio texts are out of order",
                bea.label
            ));
        }
    }
    for (id, text) in [(&first, FIRST), (&second, SECOND)] {
        let row = row(&shown, id)?;
        let by_radio = row.radio.as_ref().is_some_and(|mark| !mark.outgoing);
        if !by_radio || row.timeline.plaintext != text || has(bea, group, id) {
            return Err(format!(
                "{}: {text:?} isn't a row of its own marked as received by radio",
                bea.label
            ));
        }
    }
    let _ = writeln!(
        out,
        "ok {}: both texts in the timeline once each, in order, marked as by radio",
        bea.label
    );

    // 3. The answer, by radio.
    let reply = exchange(waits.delivery, bea, ada, group, REPLY, out).await?;
    let shown = window(ada, group).await?;
    position(&shown, &reply)?;
    if !row(&shown, &reply)?
        .radio
        .as_ref()
        .is_some_and(|mark| !mark.outgoing)
    {
        return Err(format!("{}: {REPLY:?} isn't marked as by radio", ada.label));
    }
    let _ = writeln!(
        out,
        "ok {}: the reply in the timeline once, marked as by radio",
        ada.label
    );

    // 5. A text with a mention, still offline: it waits.
    let npub = marmot_app::npub_for_account_id(bea.account()).map_err(|error| error.to_string())?;
    let mention = format!("Outage 5: nostr:{npub} waits for the relay");
    let on_air = texts_on_air()?;
    let transmissions = ada.path.transmissions().len();
    let mention_sent = Instant::now();
    let (mentioned, went) = submit(ada, group, &mention).await?;
    if went != SendPath::Waits {
        return Err(format!(
            "the text with a mention went {went:?}, it didn't wait"
        ));
    }
    // Long enough for a packet to show in the log and to arrive, had one gone.
    tokio::time::sleep(Duration::from_secs(2)).await;
    if texts_on_air()? != on_air
        || ada.path.transmissions().len() != transmissions
        || bea.path.store().message(&mentioned).is_some()
    {
        return Err("the text with a mention went by radio".to_owned());
    }
    let _ = writeln!(
        out,
        "ok step 5, offline: a text with a mention from {} waits for the relay; no text to either radio",
        ada.label
    );

    // 4. The relay is back.
    // MDK first finishes its offline attempts: an edge that comes while a send is still queued is spent on the dead
    // connection, and that send then waits for a backed-off retry (tests/radio_sending.rs).
    for (side, token) in [
        (ada, FIRST),
        (ada, SECOND),
        (bea, REPLY),
        (ada, mention.as_str()),
    ] {
        within(waits.app, "MDK tries to publish offline", async || {
            matches!(
                send_status(side, group, token),
                Some(LocalSendStatus::Completed(_))
            )
            .then_some(())
        })
        .await?;
    }
    relay.set_offline(false);
    let back = Instant::now();
    for side in [ada, bea] {
        reach(waits.app, side, &chat, Reach::Internet).await?;
    }
    let online_again = back.elapsed();
    match back_by {
        // What the app does when the network returns (src/network/connectivity/): MDK is told, then the accounts catch up.
        Return::Told => {
            for side in [ada, bea] {
                let lease = side.client.lease();
                lease
                    .runtime
                    .notify_connectivity_restored()
                    .await
                    .map_err(|error| format!("{}: {error}", side.label))?;
                lease
                    .runtime
                    .catch_up_accounts()
                    .await
                    .map_err(|error| format!("{}: {error}", side.label))?;
            }
        }
        // Each app's path tells its recovery once the relay counts as connected again.
        Return::Noticed => {
            for side in [ada, bea] {
                let noticed = within(
                    NOTICED_WITHIN,
                    &format!("{}: the app notices the relay's return", side.label),
                    async || {
                        side.relays_back
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .iter()
                            .find(|at| **at >= back)
                            .copied()
                    },
                )
                .await?;
                let _ = writeln!(
                    out,
                    "ok {}: noticed the relay's return {:.1} s after it came back, with nothing told",
                    side.label,
                    noticed.duration_since(back).as_secs_f32()
                );
            }
        }
    }
    let copies = [
        (bea, &first, FIRST),
        (bea, &second, SECOND),
        (ada, &reply, REPLY),
        (bea, &mentioned, mention.as_str()),
    ];
    let mut came = [None; 4];
    // Noticed by the apps, the copies must come within the bound, counted from the relay's return.
    let copies_within = match back_by {
        Return::Told => waits.app,
        Return::Noticed => NOTICED_WITHIN.saturating_sub(back.elapsed()),
    };
    within(copies_within, "the relay copies", async || {
        for (index, (side, id, _)) in copies.iter().enumerate() {
            if came[index].is_none() && has(side, group, id) {
                came[index] = Some(back.elapsed());
            }
        }
        came.iter().all(Option::is_some).then_some(())
    })
    .await?;
    let _ = writeln!(
        out,
        "ok step 4, relay back: both chats reachable by the internet after {:.1} s",
        online_again.as_secs_f32()
    );
    for ((side, _, text), came) in copies.iter().zip(came) {
        let _ = writeln!(
            out,
            "ok {}: the relay copy of {text:?} arrived {:.1} s after the relay came back",
            side.label,
            came.unwrap_or_default().as_secs_f32()
        );
    }

    // Once each, at the sender's time, with the radio's marks kept.
    let bea_shown = window(bea, group).await?;
    let ada_shown = window(ada, group).await?;
    for (side, shown, sender, id, text, by_radio) in [
        (bea, &bea_shown, ada, &first, FIRST, true),
        (bea, &bea_shown, ada, &second, SECOND, true),
        (ada, &ada_shown, bea, &reply, REPLY, true),
        (bea, &bea_shown, ada, &mentioned, mention.as_str(), false),
        (bea, &bea_shown, ada, &online, ONLINE, false),
    ] {
        let fail = |what: &str| Err(format!("{}: {text:?} {what}", side.label));
        position(shown, id)?;
        let row = row(shown, id)?;
        if row.timeline.source_message_id_hex.is_none() {
            return fail("is still the radio's row, not MDK's");
        }
        if side.client.messages_from(&sender.client, group, text).len() != 1 {
            return fail("isn't stored once");
        }
        let sent_at = sender
            .client
            .messages_from(&sender.client, group, text)
            .first()
            .map(|message| message.recorded_at);
        if Some(row.timeline.timeline_at) != sent_at {
            return fail(&format!(
                "is at {}, the sender's time is {sent_at:?}",
                row.timeline.timeline_at
            ));
        }
        let mark = row.radio.as_ref();
        if by_radio != mark.is_some_and(|mark| !mark.outgoing) {
            return fail(&format!("has the radio mark {mark:?}"));
        }
        if by_radio
            && side
                .path
                .store()
                .message(id)
                .is_none_or(|kept| kept.text.is_some())
        {
            return fail("is still kept with its text in the radio store");
        }
    }
    for (id, text) in [(&first, FIRST), (&second, SECOND)] {
        let mark = row(&ada_shown, id)?.radio.clone();
        if !mark.is_some_and(|mark| {
            mark.outgoing && mark.confirmation == Some(RadioConfirmation::Confirmed)
        }) {
            return Err(format!(
                "{}: {text:?} lost its mark as sent and confirmed by radio",
                ada.label
            ));
        }
    }
    if position(&bea_shown, &first)? >= position(&bea_shown, &second)? {
        return Err(format!(
            "{}: the two radio texts are out of order",
            bea.label
        ));
    }
    let _ = writeln!(
        out,
        "ok step 4: each message once in both timelines, at its sender's time; the radio marks kept, none on the others"
    );
    let _ = writeln!(
        out,
        "ok step 5: the text with a mention went by the relay, {:.1} s after it was sent",
        mention_sent.elapsed().as_secs_f32()
    );
    Ok(())
}

/// `from` sends `text` as the app does: MDK takes it, then the radio path picks the way. Gives MDK's id and the way.
async fn submit(from: &Side, group: &GroupId, text: &str) -> Result<(String, SendPath), String> {
    let chat = hex::encode(group.as_slice());
    let before = now_seconds();
    let accepted = from
        .client
        .lease()
        .runtime
        .submit_text(from.account(), group, text.to_owned(), text.to_owned())
        .await
        .map_err(|error| format!("{text:?}: MDK didn't take it: {error}"))?;
    let id = accepted.message_id_hex;
    let went = from
        .path
        .after_submit(&chat, &id, text, before..=now_seconds())
        .await;
    Ok((id, went))
}

/// Waits until `side`'s chat is reached by `expected`.
async fn reach(wait: Duration, side: &Side, chat: &str, expected: Reach) -> Result<(), String> {
    within(
        wait,
        &format!("{}: the chat reached by {expected:?}", side.label),
        async || (side.path.chat_reach(chat).await.reach == expected).then_some(()),
    )
    .await
}

/// Whether `side`'s MDK has the message: it came over the relay, or was sent from here.
fn has(side: &Side, group: &GroupId, id: &str) -> bool {
    side.client
        .messages(group)
        .iter()
        .any(|message| message.message_id_hex == id)
}

fn send_status(side: &Side, group: &GroupId, token: &str) -> Option<LocalSendStatus> {
    side.client
        .lease()
        .runtime
        .local_send_status(side.account(), group, token)
        .ok()
        .flatten()
}

/// `side`'s conversation window for the chat, as the app sends it: MDK's rows with the radio's laid over them.
async fn window(side: &Side, group: &GroupId) -> Result<ConversationWindowUpdate, String> {
    let lease = side.client.lease();
    let window = lease
        .runtime
        .open_conversation_window(
            side.account(),
            group,
            ConversationOpenQuery {
                target: ConversationOpenTarget::Latest,
                limit: 50,
            },
        )
        .await
        .map_err(|error| format!("{}: the conversation window: {error}", side.label))?;
    let chat = hex::encode(group.as_slice());
    Ok(ConversationDiff::default().update_with(
        window.snapshot.clone(),
        &side.overlay.chat(&chat),
        &Default::default(),
        &Default::default(),
        &[],
        &Default::default(),
    ))
}

/// Where the message is in the window, which must hold it exactly once.
fn position(shown: &ConversationWindowUpdate, id: &str) -> Result<usize, String> {
    let mut found = shown
        .order
        .iter()
        .enumerate()
        .filter(|(_, known)| *known == id);
    match (found.next(), found.next()) {
        (Some((at, _)), None) => Ok(at),
        (None, _) => Err(format!("{id} isn't in the timeline")),
        (Some(_), Some(_)) => Err(format!("{id} is in the timeline twice")),
    }
}

fn row<'a>(
    shown: &'a ConversationWindowUpdate,
    id: &str,
) -> Result<&'a pc_domain::conversation::ConversationMessage, String> {
    shown
        .upserts
        .iter()
        .find(|message| message.timeline.message_id_hex == id)
        .ok_or_else(|| format!("{id}: no row in the timeline"))
}

/// Sleeps into the next whole second.
async fn next_second() {
    let into = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.subsec_millis());
    tokio::time::sleep(Duration::from_millis(u64::from(1_000 - into) + 20)).await;
}
