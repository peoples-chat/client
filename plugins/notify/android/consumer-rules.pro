# SPDX-License-Identifier: AGPL-3.0-only
# Rust finds the plugin by its name.
-keep class chat.peoples.notify.NotifyPlugin { *; }
# The back end finds this by its name over JNI in a process without the page.
-keep class chat.peoples.notify.ProcessNotifications { *; }
