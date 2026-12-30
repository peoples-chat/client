// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! The own call screen of a world's phone. It takes every call it is told of, and nobody presses its buttons. Asked
//! for the loudspeaker it moves the sound and says where it went, as a phone's system does and the fake back end's
//! phone (src/backend/fake/areas/calls.ts): without that answer a world's page is never told where a call's sound is.

use std::sync::{Mutex, PoisonError};

use async_trait::async_trait;
use pc_domain::ports::{
    PhoneCallScreen,
    call_screen::{AudioRoute, HeardOnScreen, Report, ReportError, SystemEvent},
};

#[derive(Default)]
pub(super) struct CallScreen {
    /// Who is told what happens on it, once the core listens.
    heard: Mutex<Option<HeardOnScreen>>,
}

#[async_trait]
impl PhoneCallScreen for CallScreen {
    async fn report(&self, report: Report) -> Result<(), ReportError> {
        if let Report::Speaker { call_id, speaker } = report {
            // No headset is connected: off the loudspeaker is at the ear.
            let route = if speaker {
                AudioRoute::Speaker
            } else {
                AudioRoute::Earpiece
            };
            let heard = self.heard.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(heard) = heard.as_ref() {
                heard(SystemEvent::Route { call_id, route });
            }
        }
        Ok(())
    }

    async fn listen(&self, heard: HeardOnScreen) -> bool {
        *self.heard.lock().unwrap_or_else(PoisonError::into_inner) = Some(heard);
        true
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    #[test]
    fn it_takes_every_call_and_says_where_the_sound_went_when_the_loudspeaker_is_asked_for() {
        crate::host::testing::runtime().block_on(async {
            let screen = CallScreen::default();
            let call = || "call".to_owned();
            let speaker = |speaker| Report::Speaker {
                call_id: call(),
                speaker,
            };
            // Nobody listens yet: it is told all the same.
            assert_eq!(screen.report(speaker(true)).await, Ok(()));

            let said = Arc::new(Mutex::new(Vec::new()));
            let hearing = said.clone();
            let heard = move |event| hearing.lock().expect("said").push(event);
            assert!(screen.listen(Box::new(heard)).await);
            let ringing = Report::Incoming {
                call_id: call(),
                caller: "Ana".to_owned(),
                video: false,
            };
            assert_eq!(screen.report(ringing).await, Ok(()));
            assert!(said.lock().expect("said").is_empty());
            assert_eq!(screen.report(speaker(true)).await, Ok(()));
            assert_eq!(screen.report(speaker(false)).await, Ok(()));
            let route = |route| SystemEvent::Route {
                call_id: call(),
                route,
            };
            let went = [route(AudioRoute::Speaker), route(AudioRoute::Earpiece)];
            assert_eq!(*said.lock().expect("said"), went);
        });
    }
}
