# Bower desktop v3.2.0-rc upgrade notes

升级后，特效调参与复制需联网，本地 Vault 仍可离线使用

After upgrading, effect tuning and copying require an internet connection; the local Vault remains fully offline.

アップグレード後、エフェクトの調整とコピーにはインターネット接続が必要です。ローカル Vault はオフラインでもそのまま使えます。

## What changed

- The official effects library is loaded from `https://bower.gyanano.com/tools?embed=1&lang=<locale>` inside an isolated `WebContentsView` (`persist:bower-web`), with no preload, no host bridge, no local protocols, per-hop URL allowlists, denied downloads/popups/permissions and strict clipboard-write guards.
- The desktop no longer bundles or ships the 21 official plaintext effect sources. Offline browsing shows only the cached public catalog metadata and on-demand cover/video media under `<cacheBase>/catalog/` with bounded LRU eviction.
- “My submissions” (`我发布的`), `BUILTIN_SWITCH_SOURCE` (Studio starter template) and the command palette (searching the cached public catalog and jumping to `#<slug>`) remain available.
- Signing out of the desktop account now asks whether to also sign out of the embedded workshop session.
