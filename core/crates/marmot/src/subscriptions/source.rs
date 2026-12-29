// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/SubscriptionDriver.swift, and the receive halves of MDK v0.19.0's
// crates/marmot-uniffi/src/subscriptions.rs, subscriptions/chat_window.rs and subscriptions/conversation_window.rs,
// and of commands/onboarding.rs (the account setup).
//! What a subscription reads from: `marmot-app`'s subscription types behind one trait.

use std::future::Future;

use marmot_app::{
    AccountAttentionSnapshot, AppGroupRecord, ChatListWindowSnapshot, ConversationWindowError,
    ConversationWindowSnapshot, MarmotAppEvent, NotificationUpdate, OnboardingSnapshot,
    OnboardingSubscription, PresentedChatListUpdate, RelayLiveness,
    RuntimeAccountAttentionSubscription, RuntimeChatListWindowSubscription,
    RuntimeConversationWindowSubscription, RuntimeEventsSubscription,
    RuntimeGroupStateSubscription, RuntimeNotificationsSubscription,
    RuntimePresentedChatListSubscription, RuntimeRelayLivenessSubscription,
};

use super::Revision;
use crate::error::CommandError;

/// What the native side gave.
pub enum Received<Item> {
    Item(Item),
    /// One read failed, and the stream goes on.
    Failed(CommandError),
    /// The stream is over; an error says why.
    Ended(Option<CommandError>),
}

/// Dropping a source closes the native subscription.
pub trait SubscriptionSource: Send + 'static {
    type Item: Send + 'static;

    /// How many updates may be on their way to the front end at once. Nothing more is received until it has handled
    /// one, so a slow front end leaves the rest to MDK, whose windows coalesce to the latest and whose streams are
    /// bounded.
    const IN_FLIGHT: usize;

    fn recv(&mut self) -> impl Future<Output = Received<Self::Item>> + Send;

    /// For windows: which replacement this is. Streams of single items have none.
    fn revision(_item: &Self::Item) -> Option<Revision> {
        None
    }
}

/// A window's next replacement is received once the last one is shown, as the view models of White Noise do.
const WINDOW_IN_FLIGHT: usize = 1;

fn next<Item>(item: Option<Item>) -> Received<Item> {
    item.map_or(Received::Ended(None), Received::Item)
}

/// For the windows that White Noise opens again after any error.
fn next_or_end<Item, Error: Into<CommandError>>(
    result: Result<Option<Item>, Error>,
) -> Received<Item> {
    match result {
        Ok(item) => next(item),
        Err(error) => Received::Ended(Some(error.into())),
    }
}

impl SubscriptionSource for RuntimeGroupStateSubscription {
    type Item = AppGroupRecord;
    const IN_FLIGHT: usize = 64;

    async fn recv(&mut self) -> Received<AppGroupRecord> {
        next(Self::recv(self).await)
    }
}

impl SubscriptionSource for RuntimeEventsSubscription {
    type Item = MarmotAppEvent;
    const IN_FLIGHT: usize = 256;

    async fn recv(&mut self) -> Received<MarmotAppEvent> {
        next(Self::recv(self).await)
    }
}

impl SubscriptionSource for RuntimeNotificationsSubscription {
    type Item = NotificationUpdate;
    const IN_FLIGHT: usize = 128;

    async fn recv(&mut self) -> Received<NotificationUpdate> {
        next(Self::recv(self).await)
    }
}

impl SubscriptionSource for RuntimeChatListWindowSubscription {
    type Item = ChatListWindowSnapshot;
    const IN_FLIGHT: usize = WINDOW_IN_FLIGHT;

    async fn recv(&mut self) -> Received<ChatListWindowSnapshot> {
        next_or_end(Self::recv(self).await)
    }

    fn revision(item: &ChatListWindowSnapshot) -> Option<Revision> {
        Some(Revision {
            generation: item.subscription_generation.clone(),
            sequence: item.sequence,
        })
    }
}

impl SubscriptionSource for RuntimePresentedChatListSubscription {
    type Item = PresentedChatListUpdate;
    const IN_FLIGHT: usize = WINDOW_IN_FLIGHT;

    async fn recv(&mut self) -> Received<PresentedChatListUpdate> {
        next_or_end(Self::recv(self).await)
    }

    fn revision(item: &PresentedChatListUpdate) -> Option<Revision> {
        Some(Revision {
            generation: item.subscription_generation.clone(),
            sequence: item.sequence,
        })
    }
}

impl SubscriptionSource for RuntimeAccountAttentionSubscription {
    type Item = AccountAttentionSnapshot;
    const IN_FLIGHT: usize = WINDOW_IN_FLIGHT;

    async fn recv(&mut self) -> Received<AccountAttentionSnapshot> {
        next_or_end(
            Self::recv(self)
                .await
                .map_err(|error| CommandError::from(error.as_ref())),
        )
    }

    fn revision(item: &AccountAttentionSnapshot) -> Option<Revision> {
        Some(Revision {
            generation: item.subscription_generation.clone(),
            sequence: item.sequence,
        })
    }
}

impl SubscriptionSource for RuntimeConversationWindowSubscription {
    type Item = ConversationWindowSnapshot;
    const IN_FLIGHT: usize = WINDOW_IN_FLIGHT;

    async fn recv(&mut self) -> Received<ConversationWindowSnapshot> {
        match Self::recv(self).await {
            Ok(item) => next(item),
            Err(ConversationWindowError::Closed) => Received::Ended(None),
            // A recoverable capture error leaves the receiver alive. A terminal one closes it, and the next receive
            // ends.
            Err(error) => Received::Failed(error.into()),
        }
    }

    fn revision(item: &ConversationWindowSnapshot) -> Option<Revision> {
        Some(Revision {
            generation: item.revision.generation.clone(),
            sequence: item.revision.sequence,
        })
    }
}

impl SubscriptionSource for RuntimeRelayLivenessSubscription {
    type Item = Vec<RelayLiveness>;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<Self::Item> {
        match Self::recv(self).await {
            Ok(Some(rows)) => Received::Item(rows),
            Ok(None) => Received::Ended(None),
            Err(error) => Received::Ended(Some(error.into())),
        }
    }
}

impl SubscriptionSource for OnboardingSubscription {
    type Item = OnboardingSnapshot;
    /// It is a window: MDK keeps the latest snapshot only.
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<OnboardingSnapshot> {
        Self::recv(self)
            .await
            .map_or(Received::Ended(None), Received::Item)
    }

    /// A revision means something within its recovery epoch only.
    fn revision(item: &OnboardingSnapshot) -> Option<Revision> {
        Some(Revision {
            generation: item.recovery_epoch.clone().unwrap_or_default(),
            sequence: item.revision,
        })
    }
}
