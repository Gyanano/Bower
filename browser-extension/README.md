# Bower Browser Extension (v0.3.0)

MV3 companion extension for Bower v3 with zero telemetry and end-to-end encrypted local loopback syncing.

## Files

- `manifest.json` — Manifest V3 definition (`v0.3.0`)
- `icons/icon-{16,32,48,128}.png` / `icons/favicon.svg` — Official P2 logo toolbar icons (`< 30 KB` total)
- `lib/protocol.js` — Binary clip framing, magic-byte inspection, URL allowlist, and AEAD AAD/IV builders
- `lib/storage.js` — `TRUSTED_CONTEXTS`-scoped `chrome.storage.local` accessors
- `lib/bridge-client.js` — WebCrypto mutual-auth (`HMAC-SHA256` + `HKDF-SHA256` + `AES-256-GCM`) and `fetch` SSE client
- `lib/capture.js` — 3-level safe capture waterfall (`data:`, `blob:`, page credentialed fetch, per-URL serialized DNR Referer)
- `lib/outbox.js` — IndexedDB (`bower_outbox_v1`) atomic-lease offline queue
- `lib/popup-controller.js` / `popup.html` / `popup.js` — 1-step pairing, live encrypted SSE status, and mismatch resolution
- `background.js` — MV3 Service Worker coordinator
- `content.js` — Shadow DOM (`:host { all: initial; }`) overlay and 4+1 state toast feedback
