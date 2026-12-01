// SPDX-License-Identifier: AGPL-3.0-only
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./app/theme/theme";
import { BackendProvider } from "./backend/context";
import { createBackend } from "./backend/create";
import "./styles/tokens.css";
import "./styles/base.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");

createRoot(root).render(
  <StrictMode>
    <BackendProvider backend={createBackend()}>
      <App />
    </BackendProvider>
  </StrictMode>,
);
