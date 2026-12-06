# SPDX-License-Identifier: AGPL-3.0-only
# Rust finds the plugin by its name; Telecom and the system start the services and the receiver by theirs.
-keep class chat.peoples.call.CallPlugin { *; }
-keep class chat.peoples.call.CallConnectionService { *; }
-keep class chat.peoples.call.CallForegroundService { *; }
-keep class chat.peoples.call.CallActionReceiver { *; }
