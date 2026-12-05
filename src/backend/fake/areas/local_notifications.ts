// SPDX-License-Identifier: AGPL-3.0-only
// The phone's local notifications: the taps that wait for the page, the chat it said is on screen, and whether the system
// lets the app notify. A computer has none: its notifications are the desktop integration's.
import type { NotificationFocus_Deserialize } from "../../bindings";
import type { FakeArea, FakeContext } from "../context";

export const local_notifications = (({ phone }: FakeContext) => ({
  takeNotificationRoutes: async () => {
    if (!phone) return [];
    const routes = phone.notificationRoutes;
    phone.notificationRoutes = [];
    return routes;
  },
  setNotificationFocus: async ({ appActive, accountRef, groupIdHex }: NotificationFocus_Deserialize) => {
    if (phone) phone.notificationFocus = { appActive, accountRef: accountRef ?? null, groupIdHex: groupIdHex ?? null };
  },
  notificationPermission: async () => phone?.notificationPermission ?? null,
  openNotificationSettings: async () => phone?.settings ?? false,
})) satisfies FakeArea;
