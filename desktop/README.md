# Duely for Mac

The Duely web app (`apps/mobile`, exported for web) in an Electron window, built as an Intel
(x64) `.dmg`. It serves the bundled web app on `http://localhost:51735`, so sign-in and the API
treat it like the web app.

- Menu-bar icon: Open Duely, Quick add, Today, Open at login, Quit.
- Closing the window keeps Duely running, so reminders still arrive as macOS notifications.
- Only Duely and Google sign-in open inside the app; other links open in the browser.

## Build

```bash
pnpm install && pnpm build:shared          # repo root
cd desktop && npm ci
API_URL=https://<api> GOOGLE_WEB_CLIENT_ID=<web client id> npm run web
npm run dist:mac                            # dist/Duely-mac-intel.dmg (unsigned)
```

The GitHub Actions workflow `mac-desktop.yml` does this on a macOS runner and publishes the
`.dmg` to the `desktop-latest` release, whose download link stays the same:
`https://github.com/bentheone/duely/releases/download/desktop-latest/Duely-mac-intel.dmg`

## One-time setup

- Google Cloud → the Web client → Authorized JavaScript origins: add `http://localhost:51735`;
  Authorized redirect URIs: add `http://localhost:51735/oauth-callback`.
- API (Vercel) → `WEB_ORIGINS` must include `http://localhost:51735`.
- The app isn't signed by Apple, so the first time macOS blocks it: right-click Duely in
  Applications → Open → Open (or System Settings → Privacy & Security → Open Anyway).
