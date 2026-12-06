// SPDX-License-Identifier: AGPL-3.0-only
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConnectedApp } from "./app/ConnectedApp";
import "./app/theme/theme";
import "./app/theme/appearance";
import { createBackend } from "./backend/create";
import "./styles/tokens.css";
import "./styles/base.css";
import { renderErrorReports } from "./ui";

const element = document.getElementById("root");
if (!element) throw new Error("index.html has no #root");

/** For the test that starts the app like this file does. */
export const root = createRoot(element, renderErrorReports);
root.render(
  <StrictMode>
    <ConnectedApp backend={createBackend()} />
  </StrictMode>,
);
