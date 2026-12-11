# Bosch HomeCom Easy for Homey

A Homey app for Bosch devices from the HomeCom Easy app, through the Bosch cloud.

This is a community app. It is not made or supported by Bosch, and it uses the same
undocumented cloud interface as the HomeCom Easy app. Bosch can change that at any time.

## Requirements

- Homey Pro or Homey Self-Hosted Server with firmware 12.11.0 or later. The app runs on
  the Homey itself (platform `local`), so Homey Cloud can't run it.
- The Bosch account (SingleKey ID) the purifiers are set up in, in the HomeCom Easy app.
- A computer with Chrome or another browser with developer tools, for the sign-in.

## Install

The app isn't in the Homey App Store. Install it from source with the Homey CLI, which
comes with the dev dependencies; this needs Node.js 24 or later and pnpm 12 or later:

```sh
git clone https://github.com/attenzione/homey-bosch-homecom.git
cd homey-bosch-homecom
pnpm install
pnpm exec homey login
pnpm exec homey select       # pick the Homey to install on
pnpm exec homey app install
```

To update, pull and run `pnpm exec homey app install` again; the sign-in stays. Don't
use `homey app run` on a Homey you rely on: stopping a run uninstalls the app.

## Sign in

The Bosch sign-in belongs to the Bosch app. It ends by handing over to that app, which a
browser can't open, so the last step is copying an address by hand:

1. On a computer, open **Apps › Bosch HomeCom Easy › Configure** in the Homey web app, and
   press **Open the Bosch sign-in**. Open the link in a new Chrome tab.
2. On that tab, open the developer tools' **Console** (View › Developer › JavaScript
   Console), then sign in.
3. Chrome reports `Failed to launch 'com.bosch.tt.dashtt.pointt://app/login?code=…'` in
   the Console. Copy that address from `com.bosch` to the end, paste it into the settings
   page within a few minutes, and press **Sign in**.

The app keeps the login fresh by itself. If Bosch ends it (a changed password, or a long time
offline), sign in again on the settings page.

## Develop

```sh
pnpm install
pnpm test          # unit tests, and the cloud client against a fake Bosch cloud
pnpm lint && pnpm typecheck
pnpm format        # dprint fmt: formats TypeScript, JSON, Markdown and YAML in place
pnpm format:check  # dprint check: reports unformatted files and changes nothing
pnpm build         # tsc into .homeybuild/
pnpm validate      # homey app validate --level publish
```

- `docs/cloud.md` is the Bosch cloud protocol as the app uses it, and `docs/research.md` what
  the HomeCom Easy app shows beyond it.
- `spikes/` holds the live tests the design rests on (see its README).
- `lib/bacon/` is the Bosch cloud client. It has no Homey imports, so it could be reused
  outside Homey.
- `lib/homey/` holds the glue: the token store on Homey settings.
- `app.ts` owns the one login and cloud connection, and `settings/` the sign-in page.

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). Third-party notices are in [NOTICE](NOTICE).
