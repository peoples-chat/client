// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// PushWakeRecoveryCoordinator.kt (pushWakeCoordinator: the seams), PushWakeRecoveryScheduler.kt (schedule over WorkManager)
// and PushWakeRecoveryWorker.kt (doWork)
//! The functions `PushWakeNative` (plugins/push) calls, and the Kotlin they call back: `PushWake` carries out what the
//! decisions in `super` ask for. Nothing here may unwind into Java: a panic ends as the answer that starts nothing.

use std::{
    cell::RefCell,
    panic::{AssertUnwindSafe, catch_unwind},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

use jni::{
    JNIEnv,
    objects::{JClass, JObject, JString, JValue},
    sys::{JNI_FALSE, JNI_TRUE, jboolean, jint},
};

use super::{
    Dispatch, Priority, WorkResult,
    attempt::{self, ProcessRecovery},
    receive, schedule,
    store::WakeStore,
    work, work_request,
};
use crate::{
    plugins::{background, notify::LocalNotifications},
    runtime::{AppRuntime, RuntimePhase},
};

/// The Kotlin object the decisions call back.
const PUSH_WAKE: &str = "chat/peoples/push/PushWake";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

fn guarded<T>(fallback: T, work: impl FnOnce() -> T) -> T {
    catch_unwind(AssertUnwindSafe(work)).unwrap_or(fallback)
}

fn store(env: &mut JNIEnv<'_>, data_dir: &JString<'_>) -> Option<WakeStore> {
    let folder: String = env.get_string(data_dir).ok()?.into();
    Some(WakeStore::in_folder(&PathBuf::from(folder)))
}

fn flag(value: bool) -> jboolean {
    if value { JNI_TRUE } else { JNI_FALSE }
}

/// Calls `PushWake.<name>(context, …)`; a Java exception is cleared and counts as false.
fn call_bool(env: &mut JNIEnv<'_>, name: &str, signature: &str, args: &[JValue<'_, '_>]) -> bool {
    let answer = env
        .call_static_method(PUSH_WAKE, name, signature, args)
        .and_then(|value| value.z());
    if answer.is_err() {
        let _ = env.exception_clear();
    }
    answer.unwrap_or(false)
}

fn call_int(
    env: &mut JNIEnv<'_>,
    name: &str,
    signature: &str,
    args: &[JValue<'_, '_>],
) -> Option<i32> {
    let answer = env
        .call_static_method(PUSH_WAKE, name, signature, args)
        .and_then(|value| value.i());
    if answer.is_err() {
        let _ = env.exception_clear();
    }
    answer.ok()
}

/// The runtime of this process runs: the app's, or the one the service or a job started.
fn runtime_running() -> bool {
    background::process::current()
        .is_some_and(|runtime| runtime.state().phase == RuntimePhase::Running)
}

/// Queues the job over WorkManager, if a wake is owed and none waits.
fn schedule_work(
    env: &mut JNIEnv<'_>,
    context: &JObject<'_>,
    store: &WakeStore,
    expedited: bool,
    sdk: i32,
) -> bool {
    let env = RefCell::new(env);
    schedule(
        store,
        now_ms(),
        || match call_int(
            &mut env.borrow_mut(),
            "queued",
            "(Landroid/content/Context;)I",
            &[JValue::Object(context)],
        ) {
            Some(1) => Ok(true),
            Some(0) => Ok(false),
            _ => Err(()),
        },
        |delay_ms| {
            let request = work_request(expedited, sdk, delay_ms);
            let delay = i64::try_from(request.delay_ms).unwrap_or(i64::MAX);
            call_bool(
                &mut env.borrow_mut(),
                "enqueue",
                "(Landroid/content/Context;ZJ)Z",
                &[
                    JValue::Object(context),
                    JValue::Bool(flag(request.expedited)),
                    JValue::Long(delay),
                ],
            )
            .then_some(())
            .ok_or(())
        },
    )
}

/// One try in this process. Err when it failed.
fn try_once(runtime: AppRuntime, store: &WakeStore) -> Result<bool, attempt::Failed> {
    tauri::async_runtime::block_on(try_once_async(runtime, store))
}

/// A push came: `priority` is Firebase's, `deleted` for dropped pushes. Answers `Dispatch::code`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_push_PushWakeNative_receive<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    context: JObject<'local>,
    data_dir: JString<'local>,
    priority: jint,
    deleted: jboolean,
    sdk: jint,
) -> jint {
    guarded(Dispatch::PersistenceFailed.code(), || {
        let Some(store) = store(&mut env, &data_dir) else {
            return Dispatch::PersistenceFailed.code();
        };
        let env = RefCell::new(env);
        receive(
            &store,
            Priority::of_firebase(priority),
            deleted != 0,
            now_ms(),
            || {
                runtime_running()
                    && call_bool(
                        &mut env.borrow_mut(),
                        "acceptOwner",
                        "(Landroid/content/Context;)Z",
                        &[JValue::Object(&context)],
                    )
            },
            || {
                call_bool(
                    &mut env.borrow_mut(),
                    "startService",
                    "(Landroid/content/Context;)Z",
                    &[JValue::Object(&context)],
                )
            },
            |expedited| schedule_work(&mut env.borrow_mut(), &context, &store, expedited, sdk),
        )
        .code()
    })
}

/// One try, for the running app or the service. Blocks: call it off the main thread. False when it failed.
#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_push_PushWakeNative_attempt<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    context: JObject<'local>,
    data_dir: JString<'local>,
) -> jboolean {
    guarded(JNI_FALSE, || {
        let Some(store) = store(&mut env, &data_dir) else {
            return JNI_FALSE;
        };
        let Some(runtime) = background::android::prepare_process(&mut env, &context, &data_dir)
        else {
            return JNI_FALSE;
        };
        flag(try_once(runtime, &store).is_ok())
    })
}

/// Makes sure a job is queued for an owed wake. False when none could be.
#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_push_PushWakeNative_schedule<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    context: JObject<'local>,
    data_dir: JString<'local>,
    expedited: jboolean,
    sdk: jint,
) -> jboolean {
    guarded(JNI_FALSE, || {
        let Some(store) = store(&mut env, &data_dir) else {
            return JNI_FALSE;
        };
        flag(schedule_work(
            &mut env,
            &context,
            &store,
            expedited != 0,
            sdk,
        ))
    })
}

/// One run of the job. Answers `WorkResult::code`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_push_PushWakeNative_work<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    context: JObject<'local>,
    data_dir: JString<'local>,
    run_attempt_count: jint,
    sdk: jint,
) -> jint {
    guarded(WorkResult::Retry.code(), || {
        let store = store(&mut env, &data_dir);
        let env = RefCell::new(env);
        let runs = u32::try_from(run_attempt_count).unwrap_or(0);
        let outcome = tauri::async_runtime::block_on(work(
            runs,
            store.as_ref(),
            || true,
            || {
                let prepared = background::android::prepare_process(
                    &mut env.borrow_mut(),
                    &context,
                    &data_dir,
                );
                let store = store.as_ref();
                async move {
                    match (prepared, store) {
                        (Some(runtime), Some(store)) => {
                            try_once_async(runtime, store).await.map(|_| ())
                        }
                        _ => Err(attempt::Failed),
                    }
                }
            },
            || {
                store.as_ref().is_some_and(|store| {
                    schedule_work(&mut env.borrow_mut(), &context, store, false, sdk)
                })
            },
            now_ms,
        ));
        outcome.code()
    })
}

async fn try_once_async(runtime: AppRuntime, store: &WakeStore) -> Result<bool, attempt::Failed> {
    let recovery = ProcessRecovery {
        runtime,
        handled: LocalNotifications::process().handled(),
    };
    attempt::run(store, &recovery, now_ms).await
}
