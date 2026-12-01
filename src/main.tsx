// SPDX-License-Identifier: AGPL-3.0-only
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./app/theme/theme";
import { BackendProvider } from "./backend/context";
import { createBackend } from "./backend/create";
import { Shell } from "./shell/Shell";
import "./styles/tokens.css";
import "./styles/base.css";
import { ToastHost } from "./ui";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");

createRoot(root).render(
  <StrictMode>
    <BackendProvider backend={createBackend()}>
      <Shell />
    </BackendProvider>
    <ToastHost />
  </StrictMode>,
);
