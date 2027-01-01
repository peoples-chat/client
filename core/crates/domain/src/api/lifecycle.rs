// SPDX-License-Identifier: AGPL-3.0-only
//! Opening, suspending and closing the runtime, and where the app is (`session/root/`).

use async_trait::async_trait;

use crate::{
    Core,
    accounts::AccountList,
    api::{accounts, onboarding, subscriptions},
    identity::onboarding::{AccountOnboarding, setup::SetupRunning},
    ports::CoreEvent,
    scope::root::RootChanged,
};
pub use crate::{
    runtime::{RuntimeError, RuntimeState},
    scope::root::{RootAnswer, RootCommand, RootView},
    subscriptions::OpenError,
};

crate::api! { $ lifecycle as lifecycle_api;
    /// Where the runtime is in its life. `runtimeStateChanged` follows it.
    fn runtime_state(core) -> RuntimeState;

    /// Tries again to start the runtime after it failed. Answers with the state once it runs.
    async fn start_runtime(core) -> Result<RuntimeState, RuntimeError>;

    /// Where the app is: starting, onboarding, choosing a profile, in the chats or failed, the accounts that can be
    /// opened, the active one, and the setup the sign-in shows. `rootChanged` tells each change from the first call
    /// on. Nothing is read before it: what the web view kept is handed over first.
    async fn open_root(core) -> RootView;

    /// What the user does. `Refresh` answers its failure; the screens stay.
    async fn send_root(core, command: RootCommand) -> Result<RootAnswer, OpenError>;
}

pub fn runtime_state(core: &Core) -> RuntimeState {
    core.runtime().state()
}

pub async fn start_runtime(core: &Core) -> Result<RuntimeState, RuntimeError> {
    core.runtime().start().await
}

/// The rest of the core, as the root takes it.
#[derive(Clone)]
struct CoreSteps(Core);

#[async_trait]
impl crate::scope::root::RootSteps for CoreSteps {
    async fn list_accounts(&self) -> Result<AccountList, OpenError> {
        accounts::list_accounts(&self.0).await
    }

    async fn restore_sign_up(&self) -> Result<Option<String>, OpenError> {
        Ok(onboarding::restore_sign_up(&self.0).await?.held)
    }

    async fn list_onboarding(&self) -> Result<Vec<AccountOnboarding>, OpenError> {
        onboarding::list_onboarding(&self.0).await
    }

    async fn refresh_setup(&self, account_id_hex: &str) -> Result<bool, OpenError> {
        Ok(
            onboarding::refresh_account_setup(&self.0, account_id_hex.to_owned())
                .await?
                .is_some(),
        )
    }

    fn setup_cancelling(&self, account_id_hex: &str) -> bool {
        self.0
            .account_setups()
            .find(account_id_hex)
            .is_some_and(|setup| setup.view().running == Some(SetupRunning::Cancel))
    }

    fn setup_cancelled(&self, account_id_hex: &str) -> bool {
        self.0
            .account_setups()
            .find(account_id_hex)
            .is_some_and(|setup| setup.view().cancelled)
    }

    async fn start_runtime(&self) -> Result<RuntimeState, OpenError> {
        Ok(start_runtime(&self.0).await?)
    }

    async fn deactivate_scope(&self) {
        let _ = subscriptions::deactivate_account_scope(&self.0).await;
    }

    async fn sleep(&self, delay_ms: u64) {
        tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
    }
}

pub async fn open_root(core: &Core) -> RootView {
    let (_, mut changes) = core.root().follow();
    if core
        .root()
        .open(CoreSteps(core.clone()), core.runtime().subscribe())
    {
        let events = core.events();
        tokio::spawn(async move {
            while changes.changed().await.is_ok() {
                let view = changes.borrow_and_update().clone();
                events.tell(CoreEvent::RootChanged(Box::new(RootChanged { view })));
            }
        });
    }
    core.root().view()
}

pub async fn send_root(core: &Core, command: RootCommand) -> Result<RootAnswer, OpenError> {
    let root = std::sync::Arc::clone(core.root());
    let done = root.send(&CoreSteps(core.clone()), command).await?;
    Ok(RootAnswer {
        done,
        view: root.view(),
    })
}
