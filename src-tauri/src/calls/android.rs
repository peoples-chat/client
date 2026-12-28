// SPDX-License-Identifier: AGPL-3.0-only
// This app's own: White Noise has no calls. docs/calls.md, "Android start-up".
//! The JNI function `CallEngine.start` calls in the Android project. Kotlin finds it by name in the app's library, so it
//! is here and not in the crate pc-calls, whose `android::start_engine` does the work.

use jni::{
    JNIEnv,
    objects::{JClass, JObject},
    sys::jboolean,
};

/// `CallEngine.start(context)`: starts the engine the first time; answers whether it is started. Nothing unwinds into
/// Java.
#[unsafe(no_mangle)]
pub extern "system" fn Java_chat_peoples_calls_CallEngine_startEngine<'local>(
    mut env: JNIEnv<'local>,
    class: JClass<'local>,
    context: JObject<'local>,
) -> jboolean {
    jboolean::from(pc_calls::android::start_engine(&mut env, &class, &context))
}
