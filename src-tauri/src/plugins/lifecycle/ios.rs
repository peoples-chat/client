// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift and
// whitenoise-ios/Shared/AppContainerConfig.swift
//! UIKit and Foundation. tao's `Suspended` event comes when the app turns inactive, which is too early, and nothing in
//! Tauri begins a background task.

use std::{path::PathBuf, ptr::NonNull};

use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::MainThreadMarker;
use objc2_foundation::{
    NSBundle, NSFileManager, NSNotification, NSNotificationCenter, NSNotificationName, NSString,
};
use objc2_ui_kit::{
    UIApplication, UIApplicationDidBecomeActiveNotification,
    UIApplicationDidEnterBackgroundNotification, UIApplicationState,
    UIApplicationWillResignActiveNotification, UIBackgroundTaskInvalid,
};
use tauri::{AppHandle, Manager};

use super::{
    background_task::{BackgroundTasks, ExpirationHandler},
    scene::{Lifecycle, ScenePhase},
};
use pc_marmot::runtime::{AppRuntime, MarmotHost};

/// The App Group of this build: the `AppGroupIdentifier` key of its Info.plist.
pub(super) fn app_group_identifier() -> Option<String> {
    NSBundle::mainBundle()
        .objectForInfoDictionaryKey(&NSString::from_str("AppGroupIdentifier"))?
        .downcast_ref::<NSString>()
        .map(NSString::to_string)
}

/// `None` when the app has no entitlement for the group.
pub(super) fn group_container(identifier: &str) -> Option<PathBuf> {
    let url = NSFileManager::defaultManager()
        .containerURLForSecurityApplicationGroupIdentifier(&NSString::from_str(identifier))?;
    Some(PathBuf::from(url.path()?.to_string()))
}

struct UiKit;

impl BackgroundTasks for UiKit {
    fn begin(&self, name: &'static str, expired: ExpirationHandler) -> Option<usize> {
        let application = UIApplication::sharedApplication(MainThreadMarker::new()?);
        let handler = RcBlock::new(expired);
        let id = application.beginBackgroundTaskWithName_expirationHandler(
            Some(&NSString::from_str(name)),
            Some(&handler),
        );
        // SAFETY: a constant of UIKit.
        (id != unsafe { UIBackgroundTaskInvalid }).then_some(id)
    }

    fn end(&self, id: usize) {
        // At once on the main thread: the time is over when the expiration handler returns.
        match MainThreadMarker::new() {
            Some(main) => UIApplication::sharedApplication(main).endBackgroundTask(id),
            None => DispatchQueue::main().exec_async(move || {
                if let Some(main) = MainThreadMarker::new() {
                    UIApplication::sharedApplication(main).endBackgroundTask(id);
                }
            }),
        }
    }

    fn on_main(&self, work: Box<dyn FnOnce() + Send>) {
        DispatchQueue::main().exec_async(work);
    }
}

pub(super) fn launch(app: &AppHandle) {
    let owner = app.state::<AppRuntime>().inner().clone();
    let executor = tauri::async_runtime::handle().inner().clone();
    // A call that rings in CallKit or goes on keeps the runtime open in the background (#1065). While a radio carries
    // the messages, it stays open too, for as long as iOS gives time (#1069).
    let core = app.state::<pc_domain::Core>();
    let calls = core.phone_calls().held();
    let radio = core.carriers().any();
    let lifecycle = Lifecycle::new(owner, UiKit, calls, radio, executor);

    // SAFETY: constants of UIKit.
    let notifications = unsafe {
        [
            (UIApplicationDidBecomeActiveNotification, ScenePhase::Active),
            (
                UIApplicationWillResignActiveNotification,
                ScenePhase::Inactive,
            ),
            (
                UIApplicationDidEnterBackgroundNotification,
                ScenePhase::Background,
            ),
        ]
    };
    for (name, phase) in notifications {
        observe(name, phase, lifecycle.clone());
    }

    if in_background() {
        lifecycle.handle(ScenePhase::Background);
    }
}

pub(super) fn in_background() -> bool {
    MainThreadMarker::new().is_some_and(|main| {
        UIApplication::sharedApplication(main).applicationState() == UIApplicationState::Background
    })
}

fn observe(name: &NSNotificationName, phase: ScenePhase, lifecycle: Lifecycle<MarmotHost, UiKit>) {
    let block = RcBlock::new(move |_: NonNull<NSNotification>| lifecycle.handle(phase));
    // SAFETY: any sender, and no queue, so the block runs where UIKit posts: on the main thread. What it captures can be
    // sent to other threads. The center keeps the observer for as long as the process lives.
    unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(name),
            None,
            None,
            &block,
        );
    }
}
