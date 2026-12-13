# Bower Browser Extension (Phase 0, v0.2.0)

This directory is a sanitized import of the Bower 2.0 browser extension. All
remote diagnostic reporting and log-upload code has been removed, so the
extension only talks to the local analysis and clip endpoints.

Current files:

- `manifest.json` — Manifest V3 definition (context menus, content script, popup)
- `background.js` — service worker: image analysis + clip requests, local cache
- `content.js` — in-page overlay for analysis progress and results
- `popup.html` / `popup.js` — extension popup and local preferences
- `BowerLogo.png` — toolbar icon

Phase 1 follow-up work:

- Isolate the content-script UI in a Shadow DOM root to avoid host page CSS leaks
- Capture and forward `pageUrl` alongside the analyzed image `sourceUrl`
- Add an offline retry queue for clip requests when the local host is unreachable
- Connect the "Open Bower Workspace" action to the `bower://open` deep link
  protocol instead of the legacy `http://localhost:3000` web URL
