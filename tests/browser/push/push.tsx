// SPDX-License-Identifier: AGPL-3.0-only
// The app over a fake that a registration fails in, once the page asks: no address of the app can send an event.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend } from "../../../src/backend/fake";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import "../../../src/styles/tokens.css";
import "../../../src/styles/base.css";

const backend = createFakeBackend();
window.addEventListener("test:registration-failed", () => backend.emit("pushRegistrationFailed", {}));

createRoot(document.getElementById("root")!).render(
  <BackendProvider backend={backend}>
    <App accounts={backendAccounts(backend)} />
  </BackendProvider>,
);
