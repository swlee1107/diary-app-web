# Mobile web companion for diary-app

A installable PWA (progressive web app) companion to the desktop
[diary-app](https://github.com/swlee1107/diary-app): write diary entries and
time capsules on your phone, synced through **your own Google Drive** —
the desktop app's `appDataFolder` snapshots, no separate server, no accounts
beyond your Google login.

- **Storage:** browser IndexedDB (local) + Google Drive `appDataFolder`
  (sync) — the same `snapshot-{device_id}.json` files the desktop app uses.
- **Merge:** a TypeScript port of the desktop's merge algorithm, validated
  against golden fixtures generated from the desktop's Python tests.
- **Auth:** Google Identity Services, OAuth authorization-code flow with
  PKCE — client_id only, no client secret (it is a public web client).
- **Languages:** Korean / English.

## Development

```bash
npm install
npm run dev      # dev server
npm test         # vitest
npm run build    # type-check + production build into dist/
```

Deployed to GitHub Pages on every push to `main` via
`.github/workflows/deploy.yml`: https://swlee1107.github.io/diary-app-web/

## Google OAuth client (one-time setup)

The app talks to Drive with the `drive.appdata` scope using a **Web OAuth
client** (PKCE, client_id only). Create one in the same GCP project as the
desktop app (`diary-app-518001`) with authorized JavaScript origin
`https://swlee1107.github.io`, then paste the client_id into the app's
settings screen (stored in your browser only).

## Privacy

Diary content never leaves your devices and your Drive's private
`appDataFolder` (visible only to this application). This repo contains no
secrets and no server code.

## License

MIT
