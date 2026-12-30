import React from "react";
import { createRoot } from "react-dom/client";
import "@typibook/design-tokens/css";
import "@typibook/ui-kit/styles";
import "./studio.css";
import { App } from "./App";

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
