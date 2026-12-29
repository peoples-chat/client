// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: tests of docs/spikes/474-join-by-scan.md section 2 ("The ends, with no emoji screen") and
// docs/device-linking-protocol.md 6.7 step 4 and 6.15, card 2 of the spike.
//! The step of 6.7 on both devices, over a real handover channel, with MDK scripted for three devices of one profile:
//! the new device, the old device that scanned, and a third device of the profile that is open somewhere. MDK lets every
//! device answer a request by itself, and the new device takes the first answer; here the script says, request by
//! request, which device answers first. The command tests run the same with three real installations, where MDK's race
//! decides.
//!
//! No fall-back to the user's comparison: when the third device answers first, the old device says so over the channel
//! and the new device asks again, three times at most; when the devices cannot check each other, both end.

use std::sync::{Arc, Mutex};

use super::*;
use crate::linking::{
    flow_a::{self, Showing, ShownCode},
    frame::Greeting,
    qr::QrCode,
    schedule::EphemeralKey,
    testing::{Bus, FakeRelays},
};

/// Who answers a request of the new device first.
#[derive(Clone, Copy, Debug)]
enum First {
    /// The old device: its prompt shows the emoji the new device shows.
    Old,
    /// The third device: the new device compares the emoji of the third device's session; the old device's prompt
    /// ends "answered elsewhere", as MDK ends it when the new device's Reveal names another slot.
    Third,
    /// The old device, but its prompt shows other emoji than the new device's (someone in the middle).
    OtherEmoji,
}

const NEW_SLOT: &str = "5107";

/// MDK on the three devices, as far as the step sees it.
#[derive(Default)]
struct World {
    script: Vec<First>,
    /// The new device's requests so far.
    requests: usize,
    /// Its own request, as MDK on it shows it.
    new_device: Option<app::NewDeviceLinkState>,
    /// The old device's prompts.
    prompts: Vec<app::DeviceLinkPrompt>,
    /// Requests the third device answered first.
    third_answered: usize,
    /// The emoji the new device confirmed.
    confirmed: Vec<Vec<app::DeviceLinkEmoji>>,
    /// The prompts the old device linked.
    linked: Vec<String>,
    cancels: usize,
}

/// Seven emoji of Matrix's table, from `first` on.
fn code(first: usize) -> Vec<app::DeviceLinkEmoji> {
    (first..first + 7)
        .map(|n| {
            let entry = &marmot_pairing::SAS_EMOJI[n % 64];
            app::DeviceLinkEmoji {
                emoji: entry.emoji.to_owned(),
                description: entry.description.to_owned(),
            }
        })
        .collect()
}

#[derive(Clone)]
struct Fake(Arc<Mutex<World>>);

impl Fake {
    fn new(script: &[First]) -> Self {
        Self(Arc::new(Mutex::new(World {
            script: script.to_vec(),
            ..World::default()
        })))
    }

    fn world(&self) -> std::sync::MutexGuard<'_, World> {
        self.0.lock().expect("the world")
    }

    /// The new device's request is live.
    fn live(&self) -> bool {
        matches!(
            self.world().new_device,
            Some(
                app::NewDeviceLinkState::WaitingForAnswer
                    | app::NewDeviceLinkState::Comparing { .. }
            )
        )
    }
}

impl LinkStep for Fake {
    async fn cancel(&self) {
        let mut world = self.world();
        world.cancels += 1;
        if matches!(
            world.new_device,
            Some(
                app::NewDeviceLinkState::WaitingForAnswer
                    | app::NewDeviceLinkState::Comparing { .. }
            )
        ) {
            world.new_device = Some(app::NewDeviceLinkState::Ended {
                reason: app::DeviceLinkEndReason::Cancelled,
            });
        }
    }

    async fn start(&self) -> Result<(), ()> {
        let mut world = self.world();
        let n = world.requests;
        world.requests += 1;
        let first = *world.script.get(n).ok_or(())?;
        let own = code(10 * n);
        let (prompt, seen) = match first {
            First::Old => (
                app::DeviceLinkPromptState::Comparing { code: own.clone() },
                own,
            ),
            First::OtherEmoji => (
                app::DeviceLinkPromptState::Comparing {
                    code: code(10 * n + 1),
                },
                own,
            ),
            First::Third => {
                world.third_answered += 1;
                (
                    app::DeviceLinkPromptState::Ended {
                        reason: app::DeviceLinkEndReason::AnsweredElsewhere,
                    },
                    // The third device's session has a secret of its own: other emoji.
                    code(10 * n + 5),
                )
            }
        };
        world.prompts.push(app::DeviceLinkPrompt {
            prompt_id: format!("prompt-{n}"),
            slot_id_hex: Some(NEW_SLOT.to_owned()),
            requested_at: unix_now(),
            state: prompt,
        });
        world.new_device = Some(app::NewDeviceLinkState::Comparing { code: seen });
        Ok(())
    }

    async fn own(&self) -> Option<app::NewDeviceLinkState> {
        let world = self.world();
        // Linked once it confirmed and the old device linked it.
        if !world.confirmed.is_empty() && !world.linked.is_empty() {
            return Some(app::NewDeviceLinkState::Linked);
        }
        world.new_device.clone()
    }

    async fn slot(&self) -> Option<String> {
        Some(NEW_SLOT.to_owned())
    }

    async fn confirm(&self) -> Result<(), ()> {
        let mut world = self.world();
        let Some(app::NewDeviceLinkState::Comparing { code }) = world.new_device.clone() else {
            return Err(());
        };
        world.confirmed.push(code);
        world.new_device = Some(app::NewDeviceLinkState::Joining);
        Ok(())
    }

    async fn prompts(&self) -> Option<Vec<app::DeviceLinkPrompt>> {
        Some(self.world().prompts.clone())
    }

    async fn link(&self, prompt_id: &str, _label: String) -> Result<(), ()> {
        let mut world = self.world();
        world.linked.push(prompt_id.to_owned());
        for prompt in &mut world.prompts {
            if prompt.prompt_id == prompt_id {
                prompt.state = app::DeviceLinkPromptState::Linked;
            }
        }
        Ok(())
    }
}

fn hello() -> Hello {
    Hello {
        app_version: "1.0.0".into(),
        platform: "iOS".into(),
        device_name: "Anna's phone".into(),
    }
}

/// A link that runs on one device.
fn run() -> Run {
    let links = Arc::new(CodeLinks::new(Arc::new(|_| {})));
    let (generation, live, actions) = links.begin();
    Run {
        links,
        generation,
        live,
        actions,
    }
}

/// Both devices through flow A's handshake: the new device's channel and the old device's.
async fn channels(bus: &Bus) -> (Channel<FakeRelays>, Channel<FakeRelays>) {
    let shown = ShownCode::from_parts(EphemeralKey::generate(), [0x5a; 16]);
    let scanned = QrCode::parse_for(Role::Source, &shown.text()).expect("a flow A code");
    let showing = Showing::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let greeting = Greeting::Key(hello());
    let (target, source) = tokio::join!(
        showing.answered(&greeting),
        flow_a::scan(bus.relays(), &scanned, Purpose::Link)
    );
    (
        target.expect("the new device's handshake"),
        source.expect("the old device's handshake").0,
    )
}

/// The step on both devices, with MDK scripted by `script`: the ends on the new device and on the old one.
async fn link(
    fake: &Fake,
) -> (
    Result<CodeLinkState, CodeLinkEndReason>,
    Result<CodeLinkState, CodeLinkEndReason>,
) {
    let bus = Bus::new();
    let (mut target, mut source) = channels(&bus).await;
    let (mut new_run, mut old_run) = (run(), run());
    let (profile, hello) = ("a".repeat(64), hello());
    let ends = tokio::join!(
        target_link_with(fake, &mut new_run, &mut target, &profile),
        source_link_with(fake, &mut old_run, &mut source, &profile, &hello)
    );
    target.close().await;
    source.close().await;
    ends
}

fn linked() -> Result<CodeLinkState, CodeLinkEndReason> {
    Ok(CodeLinkState::Linked {
        account_id_hex: "a".repeat(64),
    })
}

#[tokio::test]
async fn the_third_device_answers_first_so_the_new_device_asks_again_and_the_old_device_links_it() {
    let fake = Fake::new(&[First::Third, First::Old]);
    assert_eq!(link(&fake).await, (linked(), linked()));
    let world = fake.world();
    // Two requests on the same channel; the first one, which the third device answered, was cancelled before the second.
    assert_eq!(world.requests, 2);
    assert_eq!(world.third_answered, 1);
    assert!(world.cancels >= 2);
    // The new device confirmed only the emoji the old device vouched for: never those of the third device's session.
    assert_eq!(world.confirmed, [code(10)]);
    assert_eq!(world.linked, ["prompt-1"]);
}

#[tokio::test]
async fn the_third_try_is_the_last_and_still_links() {
    let fake = Fake::new(&[First::Third, First::Third, First::Old]);
    assert_eq!(link(&fake).await, (linked(), linked()));
    let world = fake.world();
    assert_eq!(world.requests, LINK_TRIES);
    assert_eq!(world.confirmed, [code(20)]);
    assert_eq!(world.linked, ["prompt-2"]);
}

#[tokio::test]
async fn when_the_third_device_answers_first_three_times_both_end_answered_elsewhere_and_nothing_is_linked()
 {
    // A fourth answer would link: the devices stop before it.
    let fake = Fake::new(&[First::Third, First::Third, First::Third, First::Old]);
    let ends = link(&fake).await;
    assert_eq!(
        ends,
        (
            Err(CodeLinkEndReason::AnsweredElsewhere),
            Err(CodeLinkEndReason::AnsweredElsewhere)
        )
    );
    assert_eq!(fake.world().requests, LINK_TRIES);
    assert_eq!(fake.world().third_answered, LINK_TRIES);
    assert!(fake.world().confirmed.is_empty());
    assert!(fake.world().linked.is_empty());
    // The last request is cancelled: nothing of the new device stays live for another device to answer.
    assert!(!fake.live());
}

#[tokio::test]
async fn emoji_that_differ_end_both_devices_not_verified_with_no_comparison_for_the_user() {
    // No prompt of the old device verifies the new device's tag: thirty seconds, then the end.
    let fake = Fake::new(&[First::OtherEmoji, First::Old]);
    let ends = link(&fake).await;
    assert_eq!(
        ends,
        (
            Err(CodeLinkEndReason::NotVerified),
            Err(CodeLinkEndReason::NotVerified)
        )
    );
    // Not asked again: only "answered elsewhere" is.
    assert_eq!(fake.world().requests, 1);
    assert!(fake.world().confirmed.is_empty());
    assert!(fake.world().linked.is_empty());
    assert!(!fake.live());
}

#[tokio::test]
async fn mdk_refusing_the_request_ends_both_link_failed() {
    // An empty script: MDK refuses the request (20 devices, a device that cannot join).
    let fake = Fake::new(&[]);
    let ends = link(&fake).await;
    assert_eq!(
        ends,
        (
            Err(CodeLinkEndReason::LinkFailed),
            Err(CodeLinkEndReason::LinkFailed)
        )
    );
    assert!(fake.world().linked.is_empty());
}
