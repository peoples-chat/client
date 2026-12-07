# SPDX-License-Identifier: AGPL-3.0-only
# Rust finds the plugin by its name.
-keep class chat.peoples.push.PushPlugin { *; }
# Rust's push wake binds the native functions by their class, and calls PushWake back by its name; the background
# plugin's service calls PushWake by its name too (src-tauri/src/push/wake/android.rs).
-keep class chat.peoples.push.PushWakeNative { *; }
-keep class chat.peoples.push.PushWake { *; }
