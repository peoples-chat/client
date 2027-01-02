// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerFlow.kt (the pairing's steps, and signing in or pairing again at its end)
//! The pairing flow (O-8, `identity/nip46/flow.rs`) over the core's own pairing commands.

use async_trait::async_trait;

use super::{
    approve_remote_signer_pairing, complete_remote_signer_pairing_approval,
    connect_remote_signer_pairing, pair_remote_signer_again, remote_signer_pairing_offer,
    remote_signer_pairing_status, sign_in_with_remote_signer, start_remote_signer_pairing,
};
use crate::{
    Core,
    accounts::{self, SecretText},
    api::Sink,
    nip46::{
        Nip46Permissions, Nip46Status, RemoteSignerMethod, RemoteSignerPairing,
        flow::{
            PairedAccount, PairingAnswer, PairingChanges, PairingCommand, PairingSteps, PairingView,
        },
    },
    subscriptions::{OpenError, OpenedSubscription, Opening},
};

/// MDK's steps, through the core's own commands. It holds the core while a step runs.
#[derive(Clone)]
struct PairingCore(Core);

#[async_trait]
impl PairingSteps for PairingCore {
    async fn start(&self, method: RemoteSignerMethod) -> Result<RemoteSignerPairing, OpenError> {
        start_remote_signer_pairing(&self.0, method).await
    }

    async fn approve(
        &self,
        pairing_id: u32,
        permissions: Nip46Permissions,
    ) -> Result<(), OpenError> {
        approve_remote_signer_pairing(&self.0, pairing_id, permissions).await
    }

    async fn offer(&self, pairing_id: u32) -> Result<SecretText, OpenError> {
        remote_signer_pairing_offer(&self.0, pairing_id).await
    }

    async fn connect(&self, pairing_id: u32) -> Result<String, OpenError> {
        connect_remote_signer_pairing(&self.0, pairing_id).await
    }

    async fn status(&self, pairing_id: u32) -> Result<Nip46Status, OpenError> {
        remote_signer_pairing_status(&self.0, pairing_id).await
    }

    async fn complete_approval(&self, pairing_id: u32, request_id: String) {
        // The status the watch reads next shows what is current.
        let _ = complete_remote_signer_pairing_approval(&self.0, pairing_id, request_id).await;
    }

    fn cancel(&self, pairing_id: u32) {
        self.0.remote_signers().cancel(pairing_id);
    }

    async fn finish(
        &self,
        pairing_id: u32,
        repair: Option<&PairedAccount>,
    ) -> Result<PairedAccount, OpenError> {
        if let Some(repair) = repair {
            pair_remote_signer_again(&self.0, pairing_id, repair.account_ref.clone()).await?;
            return Ok(repair.clone());
        }
        let signed_in = sign_in_with_remote_signer(&self.0, pairing_id).await?;
        Ok(PairedAccount {
            account_ref: signed_in.account.label,
            account_id_hex: signed_in.account.account_id_hex,
        })
    }
}

pub async fn open_remote_signer_flow(
    core: &Core,
    repair: Option<String>,
    link: Option<String>,
    channel: Sink<PairingView>,
) -> Result<OpenedSubscription<PairingView>, OpenError> {
    let repair = match repair {
        Some(account_ref) => {
            let lease = core.runtime().lease()?;
            let account = accounts::resolve(&lease, &account_ref).await?;
            Some(PairedAccount {
                account_ref: account.label,
                account_id_hex: account.account_id_hex,
            })
        }
        None => None,
    };
    let ticket = core.registry().ticket(core.registry().app_scope())?;
    let steps = std::sync::Arc::new(PairingCore(core.clone()));
    let pairing = std::sync::Arc::clone(core.signer_pairing());
    let flow = pairing.begin(&steps, repair, link);
    let (snapshot, changes) = pairing.follow();
    core.registry().open(
        ticket,
        Opening {
            source: PairingChanges::new(changes, move || pairing.close(steps.as_ref(), flow)),
            snapshot,
            commands: (),
            convert: std::convert::identity,
            sink: channel,
        },
    )
}

pub async fn send_remote_signer_flow(core: &Core, command: PairingCommand) -> PairingAnswer {
    let steps = std::sync::Arc::new(PairingCore(core.clone()));
    core.signer_pairing().send(&steps, command).await
}
