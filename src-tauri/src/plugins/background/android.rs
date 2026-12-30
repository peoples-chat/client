// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/core/MarmotClient.kt
// (MarmotAndroid.initialize with the application context before the runtime opens) and
// notifications/NotificationStreamForegroundService.kt (startNotificationRuntimeForTrigger)
//! The functions `BackgroundNative` (plugins/background) calls without Tauri. Nothing here may unwind into Java: a panic
//! ends as a failed start.

use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    path::PathBuf,
    sync::{OnceLock, PoisonError},
};

use jni::{
    JNIEnv,
    objects::{GlobalRef, JClass, JLongArray, JObject, JString},
    sys::{jboolean, jint, jlong},
};
use pc_domain::notify::background::{
    network::{Capabilities, NetworkEvent},
    supervisor::{self, RetryPolicy},
};
use pc_marmot::runtime::{RuntimeOwner, RuntimePhase};

use super::process::{self, ContextStep};
use crate::runtime::launch;

/// What the start answers when it could not even try.
const NOT_TRIED: jint = -1;

/// The application context the service gave the keystore. Kept for the life of the process, as tao keeps its own.
static GIVEN_CONTEXT: OnceLock<GlobalRef> = OnceLock::new();

fn guarded<T>(fallback: T, work: impl FnOnce() -> T) -> T {
    catch_unwind(AssertUnwindSafe(work)).unwrap_or(fallback)
}

/// Gives `ndk_context` the application context, unless tao has or will.
fn give_context(env: &mut JNIEnv<'_>, context: &JObject<'_>) -> bool {
    let mut owner = process::CONTEXT
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let before = *owner;
    if owner.background() != ContextStep::Initialize {
        return true;
    }
    let given = (|| {
        let application = env
            .call_method(
                context,
                "getApplicationContext",
                "()Landroid/content/Context;",
                &[],
            )
            .and_then(|value| value.l())
            .ok()?;
        let global = env.new_global_ref(application).ok()?;
        let vm = env.get_java_vm().ok()?;
        // SAFETY: both pointers stay valid for the life of the process: the VM's, and a global reference kept below.
        // Nobody gave the context before (`ContextOwner`), so `ndk_context` is not given it twice.
        unsafe {
            ndk_context::initialize_android_context(
                vm.get_java_vm_pointer().cast(),
                global.as_obj().as_raw().cast(),
            );
        }
        GIVEN_CONTEXT.set(global).ok()
    })();
    if given.is_none() {
        *owner = before;
        return false;
    }
    open_vault();
    true
}

/// Opens the keystore's vault while the context lock is held. The keystore reads `ndk_context` only when it opens a vault,
/// and keeps it for the life of the process, so afterwards nothing here reads `ndk_context` again: not while
/// `handOverContext` takes it back and tao gives it again, which `ndk_context` cannot do safely while another thread
/// reads it. It is the vault MDK's `initialize_keyring_store` opens (the default store). A failure leaves it to MDK.
fn open_vault() {
    let _ = android_native_keyring_store::Store::new();
}

/// What a process without an activity needs before its runtime starts: the keystore's context, the one runtime owner, the
/// network, and the notifications. The service and a push's job both start from here. None when it could not be done.
pub(crate) fn prepare_process(
    env: &mut JNIEnv<'_>,
    context: &JObject<'_>,
    data_dir: &JString<'_>,
) -> Option<pc_marmot::runtime::AppRuntime> {
    if !give_context(env, context) {
        return None;
    }
    let data_dir = env.get_string(data_dir).map(String::from).ok()?;
    crate::executor::install();
    let owner =
        process::owner(|| RuntimeOwner::new(launch::host_at(Some(PathBuf::from(data_dir)))));
    process::follow_network(owner.clone());
    // The notifications, without the page: shown from the process's own state, as White Noise's service has its
    // presenter started (`ensureNotificationRuntimeStarted`). A page in this process later takes them over.
    crate::plugins::notify::android::attach(env, context);
    crate::plugins::notify::process().follow_once(owner.clone());
    Some(owner)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_background_BackgroundNative_startRuntime<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass<'local>,
    context: JObject<'local>,
    data_dir: JString<'local>,
) -> jint {
    guarded(NOT_TRIED, || {
        let Some(owner) = prepare_process(&mut env, &context, &data_dir) else {
            return NOT_TRIED;
        };
        let outcome = tauri::async_runtime::block_on(supervisor::supervise(
            RetryPolicy::default(),
            process::wanted,
            || {
                let owner = owner.clone();
                async move {
                    owner
                        .start()
                        .await
                        .is_ok_and(|state| state.phase == RuntimePhase::Running)
                }
            },
            tokio::time::sleep,
        ));
        outcome.code()
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_background_BackgroundNative_setWanted<'local>(
    _env: JNIEnv<'local>,
    _class: JClass<'local>,
    wanted: jboolean,
) {
    process::set_wanted(wanted != 0);
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_background_BackgroundNative_handOverContext<'local>(
    _env: JNIEnv<'local>,
    _class: JClass<'local>,
) {
    guarded((), || {
        let mut owner = process::CONTEXT
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if owner.activity() == ContextStep::Release {
            // SAFETY: the service gave it (`ContextOwner::Background`), and tao gives the same context again in the
            // activity's onCreate, which follows on this thread. No other thread reads it meanwhile: the keystore's
            // vault was opened under this lock when the service gave it (`open_vault`), and nothing else reads it.
            unsafe { ndk_context::release_android_context() };
        }
    });
}

fn handle(value: jlong) -> Option<i64> {
    (value != 0).then_some(value)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_background_BackgroundNative_networkSeed<'local>(
    env: JNIEnv<'local>,
    _class: JClass<'local>,
    default_handle: jlong,
    default_capabilities: jint,
    validated: JLongArray<'local>,
) {
    guarded((), || {
        let length = env
            .get_array_length(&validated)
            .ok()
            .and_then(|length| usize::try_from(length).ok())
            .unwrap_or(0);
        let mut handles = vec![0; length];
        if env
            .get_long_array_region(&validated, 0, &mut handles)
            .is_err()
        {
            handles.clear();
        }
        process::network_event(NetworkEvent::Seed {
            default: handle(default_handle)
                .map(|handle| (handle, Capabilities::from_bits(default_capabilities))),
            validated: handles,
        });
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_background_BackgroundNative_defaultAvailable<'local>(
    _env: JNIEnv<'local>,
    _class: JClass<'local>,
    handle: jlong,
) {
    guarded((), || {
        process::network_event(NetworkEvent::DefaultAvailable { handle });
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_background_BackgroundNative_defaultCapabilities<'local>(
    _env: JNIEnv<'local>,
    _class: JClass<'local>,
    handle: jlong,
    capabilities: jint,
) {
    guarded((), || {
        process::network_event(NetworkEvent::DefaultCapabilities {
            handle,
            capabilities: Capabilities::from_bits(capabilities),
        });
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_background_BackgroundNative_defaultLost<'local>(
    _env: JNIEnv<'local>,
    _class: JClass<'local>,
    lost: jlong,
    replacement: jlong,
) {
    guarded((), || {
        process::network_event(NetworkEvent::DefaultLost {
            handle: lost,
            replacement: handle(replacement),
        });
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_background_BackgroundNative_validatedChanged<'local>(
    _env: JNIEnv<'local>,
    _class: JClass<'local>,
    handle: jlong,
    validated: jboolean,
) {
    guarded((), || {
        process::network_event(NetworkEvent::ValidatedChanged {
            handle,
            validated: validated != 0,
        });
    });
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_background_BackgroundNative_validatedLost<'local>(
    _env: JNIEnv<'local>,
    _class: JClass<'local>,
    handle: jlong,
) {
    guarded((), || {
        process::network_event(NetworkEvent::ValidatedLost { handle });
    });
}
