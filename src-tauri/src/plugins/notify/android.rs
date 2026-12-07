// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/AppState.kt
// (ensureNotificationRuntimeStarted: the service starts the presenter on the process's own state) and
// notifications/LocalNotificationPresenter.kt (which posts with the application context alone)
//! Android's notifications in a process without the page: the background connection's service started it, so neither
//! Tauri nor the plugin runs. The back end calls `ProcessNotifications.show` (plugins/notify/android, `Posting.kt`)
//! over JNI with the application's context, which posts as the plugin does.

use std::sync::Arc;

use jni::{
    JNIEnv, JavaVM,
    objects::{GlobalRef, JClass, JObject, JValue},
};
use tauri_plugin_notify::LocalNotification;

use super::{LocalNotifications, PROCESS_SHOW_SIGNATURE as SHOW_SIGNATURE, ProcessPoster};

const CLASS: &str = "chat.peoples.notify.ProcessNotifications";

/// What it keeps for the life of the process: the VM, the class and the application context.
struct Poster {
    vm: JavaVM,
    class: GlobalRef,
    context: GlobalRef,
}

fn clear_exception(env: &mut JNIEnv<'_>) {
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
    }
}

/// Gives the process's notifications their poster, once. Call it on a thread Java started (the service's), whose class
/// loader is the app's: a thread Rust attaches later finds only the system's classes, so the class is found here.
pub(crate) fn attach(env: &mut JNIEnv<'_>, context: &JObject<'_>) {
    let found = find(env, context);
    clear_exception(env);
    if let Some(poster) = found {
        let _ = LocalNotifications::process().attach_process_poster(Arc::new(poster));
    }
}

fn find(env: &mut JNIEnv<'_>, context: &JObject<'_>) -> Option<Poster> {
    let application = env
        .call_method(
            context,
            "getApplicationContext",
            "()Landroid/content/Context;",
            &[],
        )
        .and_then(|value| value.l())
        .ok()?;
    let loader = env
        .call_method(
            &application,
            "getClassLoader",
            "()Ljava/lang/ClassLoader;",
            &[],
        )
        .and_then(|value| value.l())
        .ok()?;
    let name = env.new_string(CLASS).ok()?;
    let class = env
        .call_method(
            &loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[JValue::Object(&name)],
        )
        .and_then(|value| value.l())
        .ok()?;
    Some(Poster {
        vm: env.get_java_vm().ok()?,
        class: env.new_global_ref(class).ok()?,
        context: env.new_global_ref(application).ok()?,
    })
}

impl ProcessPoster for Poster {
    fn show(&self, notification: LocalNotification) -> bool {
        let Ok(mut env) = self.vm.attach_current_thread() else {
            return false;
        };
        // A frame of its own: a thread that stays attached would keep every local reference otherwise.
        let shown = env.with_local_frame(32, |env| {
            call_show(env, &self.class, &self.context, &notification)
        });
        clear_exception(&mut env);
        shown.unwrap_or(false)
    }
}

fn call_show(
    env: &mut JNIEnv<'_>,
    class: &GlobalRef,
    context: &GlobalRef,
    notification: &LocalNotification,
) -> jni::errors::Result<bool> {
    fn text<'local>(env: &mut JNIEnv<'local>, value: &str) -> jni::errors::Result<JObject<'local>> {
        env.new_string(value).map(JObject::from)
    }
    let id = text(env, &notification.id)?;
    let thread_id = text(env, &notification.thread_id)?;
    let title = text(env, &notification.title)?;
    let body = text(env, &notification.body)?;
    let account_ref = text(env, &notification.route.account_ref)?;
    let group_id_hex = text(env, &notification.route.group_id_hex)?;
    let notification_key = text(env, &notification.route.notification_key)?;
    let message_id_hex = match &notification.route.message_id_hex {
        Some(message) => text(env, message)?,
        None => JObject::null(),
    };
    let account_id_hex = text(env, &notification.account_id_hex)?;
    let public_title = text(env, &notification.public_title)?;
    let public_body = text(env, &notification.public_body)?;
    let channel_id = text(env, &notification.channel_id)?;
    let channel_name = text(env, &notification.channel_name)?;
    let flag = |value: bool| JValue::Bool(u8::from(value));
    let args = [
        JValue::Object(context.as_obj()),
        JValue::Object(&id),
        JValue::Object(&thread_id),
        JValue::Object(&title),
        JValue::Object(&body),
        JValue::Long(i64::from(notification.delay_ms)),
        JValue::Long(i64::try_from(notification.timestamp_ms).unwrap_or(i64::MAX)),
        JValue::Object(&account_ref),
        JValue::Object(&group_id_hex),
        JValue::Object(&notification_key),
        JValue::Object(&message_id_hex),
        JValue::Object(&account_id_hex),
        flag(notification.is_mention),
        flag(notification.is_message),
        flag(notification.is_action_failure),
        flag(notification.is_group_conversation),
        JValue::Object(&public_title),
        JValue::Object(&public_body),
        JValue::Object(&channel_id),
        JValue::Object(&channel_name),
    ];
    let class = <&JClass>::from(class.as_obj());
    env.call_static_method(class, "show", SHOW_SIGNATURE, &args)
        .and_then(|value| value.z())
}
