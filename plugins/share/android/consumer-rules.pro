# SPDX-License-Identifier: AGPL-3.0-only
# Rust finds the plugin by its name, and Android the provider by the manifest's.
-keep class chat.peoples.share.SharePlugin { *; }
-keep class chat.peoples.share.OutboundProvider { *; }
