// SPDX-License-Identifier: AGPL-3.0-only
// This app's own: White Noise has no calls. LiveKit's libwebrtc 0.4.2 `android.rs` (`initialize_android_context`) and
// webrtc-sys 0.3.55 `src/android.cpp` say what the engine needs; docs/calls.md, "Android start-up".
//! Google's libwebrtc on Android. The engine needs the JVM and the app's context before its first factory, and finds
//! the Java side of its audio device (`libwebrtc.jar`, `livekit.org.webrtc.*`) with the class loader of the thread that
//! starts it: so the activity starts it (`CallEngine.start` in the Android project), on its own thread, and not a
//! worker of the runtime, whose class loader is the system's. `CallEngine.beginCall`/`endCall` set the audio mode and
//! the audio focus for a call and back.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, OnceLock};

use jni::{
    JNIEnv, JavaVM,
    objects::{GlobalRef, JClass, JObject},
    sys::jboolean,
};

use super::engine_start::{CallAudio, EngineStart, StartedEngine};
use super::media::MediaEngine;

/// The engine's start, once for the process.
static START: EngineStart = EngineStart::new();

/// What the start kept for the life of the process: the VM, the class `CallEngine` and the application context.
struct Java {
    vm: JavaVM,
    class: GlobalRef,
    _context: GlobalRef,
}

static JAVA: OnceLock<Java> = OnceLock::new();

/// Whether the activity started the engine, so that calls can carry media.
pub fn started() -> bool {
    START.started()
}

/// The engine of this process: no factory before the activity started it.
pub fn engine(inner: Arc<dyn MediaEngine>) -> Arc<dyn MediaEngine> {
    Arc::new(StartedEngine::new(&START, inner, Arc::new(AndroidAudio)))
}

/// `CallEngine.start(context)`: starts the engine the first time; answers whether it is started. Nothing unwinds into
/// Java.
#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_calls_CallEngine_startEngine<'local>(
    mut env: JNIEnv<'local>,
    class: JClass<'local>,
    context: JObject<'local>,
) -> jboolean {
    let started = catch_unwind(AssertUnwindSafe(|| {
        START.start(|| initialize(&mut env, &class, &context).is_some())
    }))
    .unwrap_or(false);
    jboolean::from(started)
}

fn initialize(env: &mut JNIEnv<'_>, class: &JClass<'_>, context: &JObject<'_>) -> Option<()> {
    let application = env
        .call_method(
            context,
            "getApplicationContext",
            "()Landroid/content/Context;",
            &[],
        )
        .and_then(|value| value.l())
        .ok()?;
    let context = env.new_global_ref(application).ok()?;
    let class = env.new_global_ref(class).ok()?;
    let vm = env.get_java_vm().ok()?;
    if !libwebrtc::android::initialize_android_context(&vm, context.as_obj()) {
        log::warn!(
            "calls: libwebrtc could not take the app's context (is libwebrtc.jar in the app?)"
        );
        return None;
    }
    JAVA.set(Java {
        vm,
        class,
        _context: context,
    })
    .ok()
}

/// `CallEngine.beginCall()` and `endCall()`, from whichever thread the call service runs on.
struct AndroidAudio;

impl AndroidAudio {
    fn call<T>(
        name: &str,
        signature: &str,
        read: impl FnOnce(jni::objects::JValueOwned<'_>) -> jni::errors::Result<T>,
    ) -> Result<T, String> {
        let java = JAVA.get().ok_or(super::engine_start::NOT_STARTED)?;
        let mut env = java.vm.attach_current_thread().map_err(|e| e.to_string())?;
        let class = <&JClass>::from(java.class.as_obj());
        let answer = env
            .call_static_method(class, name, signature, &[])
            .and_then(read);
        if env.exception_check().unwrap_or(false) {
            let _ = env.exception_clear();
        }
        answer.map_err(|e| format!("CallEngine.{name}: {e}"))
    }
}

impl CallAudio for AndroidAudio {
    fn begin(&self) -> Result<(), String> {
        if Self::call("beginCall", "()Z", |value| value.z())? {
            Ok(())
        } else {
            Err("the microphone may not be used (RECORD_AUDIO)".to_owned())
        }
    }

    fn end(&self) {
        if let Err(why) = Self::call("endCall", "()V", |value| value.v()) {
            log::warn!("calls: the audio mode stays: {why}");
        }
    }
}
