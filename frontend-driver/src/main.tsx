import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "./index.css";

// Register PWA service worker only if script is available and JS
if ("serviceWorker" in navigator) {
  (async () => {
    try {
      const resp = await fetch('/sw.js', { method: 'HEAD' });
      const ct = resp.headers.get('content-type') || '';
      if (resp.ok && /javascript|application\/octet-stream/.test(ct)) {
        await navigator.serviceWorker.register('/sw.js');
      } else {
        console.debug('sw.js not found or wrong MIME type, skipping service worker registration', ct);
      }
    } catch (e) {
      console.debug('Skipping service worker registration:', e);
    }
  })();
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
