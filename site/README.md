# Duely landing page

One static page (`index.html`, no build step) with the Mac, Android and web downloads. Deploy this
folder as its own Vercel project (root directory `site`).

Download links are at the bottom of `index.html`:
- Mac: the `desktop-latest` release (`.github/workflows/mac-desktop.yml`).
- Android: the latest APK release (`.github/workflows/android-apk.yml`).
- Web: set `WEB_APP_URL` (`LINKS.web`) once the web app has its address; until then the web
  buttons are hidden.

Screenshots in `assets/` come from a preview build with sample data (`EXPO_PUBLIC_DUELY_DEMO=1`).
