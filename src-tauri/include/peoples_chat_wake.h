/* SPDX-License-Identifier: AGPL-3.0-only */
/* The wake collector of peoples.chat, for the iOS notification extension. See docs/notifications.md. */
#ifndef PEOPLES_CHAT_WAKE_H
#define PEOPLES_CHAT_WAKE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Opens a second runtime on the app's folder with the transport cursor frozen, collects what the push woke the
 * extension for, decides what to show, closes the runtime and answers a WakeReport as UTF-8 JSON ending in NUL:
 *
 *   { "outcome": "decorated" | "quiet" | "fallback" | "failed" | "runtimeOwnershipContention" | "expired",
 *     "primary": { "presentation": {...}, "title": "...", "body": "..." } | null,
 *     "additional": [ ...same shape... ],
 *     "quiet": bool, "applicationBadgeCount": number | null,
 *     "fallbackTitle": "...", "fallbackBody": "..." }
 *
 * app_data_dir: the folder that holds MDK's "Marmot" folder (the App Group container's), NUL-ended UTF-8.
 * max_wait_ms: how long to wait for relays; 0 takes the default of 8000.
 * Blocks for at most 18 seconds. Never answers NULL. Free the answer with pc_wake_free.
 */
char *pc_wake_collect(const char *app_data_dir, uint32_t max_wait_ms);

/* Frees an answer of pc_wake_collect. NULL is allowed. */
void pc_wake_free(char *json);

#ifdef __cplusplus
}
#endif

#endif
