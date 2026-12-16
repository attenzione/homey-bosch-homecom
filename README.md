# Bosch HomeCom for Homey

A Homey app for Bosch devices from the HomeCom Easy app, through the Bosch cloud. It
supports air purifiers (Air 2000i, 4000i, 6000i and their `i`/`v2` variants) and has
been tested on an Air 4000i.

```text
Bosch purifier ──▶ Bosch cloud (MQTT over WebSocket) ◀── this app on Homey
                                                          │
                                                          ▼
                                       Homey devices, Flow cards
```

This is a community app. It is not made or supported by Bosch, and it uses the same
undocumented cloud interface as the HomeCom Easy app. Bosch can change that at any time.

## What it does

- Each purifier in the Bosch account becomes a Homey air purifier with:
  - power and mode: automatic, sleep, low, medium, high
  - PM2.5, air quality, filter life and filter status (warning below 30 %, critical below 10 %)
  - filter reset, as a maintenance action
  - light ring, display, child lock and the weekly schedule's on/off
  - on and off timers, set in hours from Flows, with the minutes left shown on the device
- A model only gets the controls the cloud says it has.
- Changes made on the purifier or in the Bosch app show up within seconds: the cloud
  pushes them, nothing is polled.
- Flow cards for the light ring, display, child lock and schedule (turned on or off, is on,
  turn on or off) and for the timers (turn off after, turn on after, is running). Power, mode,
  PM2.5, air quality and filter life have Homey's own cards.
- A timed mode, from Flows: "Run on [mode] for [minutes] minutes, then go back" runs the
  purifier in any of its modes, then takes it back to the mode it was in, or off. Changing the
  mode or turning it off in the meantime cancels the way back. It outlives a restart of the
  app, and comes with "End the timed mode now" and "A timed mode is running".
- Flow cards for a purifier that went offline, came back online, or is online. A short Wi-Fi
  drop also counts; to skip those, wait a few minutes after "went offline" and check "is online".
- When Bosch ends the sign-in, Homey's timeline says so and the app's "The Bosch sign-in ended"
  card starts its Flows. Signing out on the settings page does neither.

The light ring can't be switched while the purifier sleeps, and timers can't be set while
the schedule is on. Homey shows the purifier's reason when it refuses.

### Homey Schedules

Homey's Schedules give lights, climate, fans, sockets and window coverings their own groups.
An air purifier is in none of them, so it only shows up among other devices. To schedule it
with the fans, set **Device class** to **Fan** in the purifier's settings. The purifier
then counts as a fan everywhere in Homey, voice assistants included, and Flows that use the
air purifier class need fixing. Switch the Bosch weekly schedule off while a Homey schedule
runs the purifier, so the two don't both drive it.

Air conditioners and dehumidifiers in the same Bosch account are left alone for now; the
log names them. [docs/cloud.md](docs/cloud.md) describes the cloud interface and what has
and hasn't been verified.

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

To update, pull and run `pnpm exec homey app install` again; devices and Flows stay. Don't
use `homey app run` on a Homey you rely on: stopping a run uninstalls the app.

## Sign in

The Bosch sign-in belongs to the Bosch app. It ends by handing over to that app, which a
browser can't open, so the last step is copying an address by hand. You need a computer with
Chrome or Edge; phones and tablets have no developer tools.

1. Open **Apps › Bosch HomeCom › Configure** in the Homey web app, and press **Open the
   Bosch sign-in**. Open the link in a new tab.
2. Before signing in, open the developer tools on that tab: F12 or Ctrl+Shift+I on Windows and
   Linux, ⌥⌘I on a Mac. On the **Network** tab, tick **Keep log**.
3. Sign in with your SingleKey ID. At the end the page doesn't move on, or shows an error.
   That is expected.
4. On the **Network** tab, pick the **Doc** filter, or type "`code=`" or "`pointt:`" in the
   filter box. Click the failed request and copy its Request URL. It starts with
   `com.bosch.tt.dashtt.pointt://app/login?code=`.
5. Paste it into the settings page within a few minutes, and press **Sign in**. The address
   works only once.

Then add the purifiers: **Bosch HomeCom › Air purifier**. Adding a purifier also offers
the sign-in when the app has none yet.

The app keeps the login fresh by itself. If Bosch ends it (a changed password, or a long time
offline), a notification on Homey's timeline says so and the purifiers show "Sign in to Bosch
again": use the device's **Repair** or the settings page. A purifier's **Repair** opens the same sign-in.

## Help wanted: other Bosch devices

The Bosch cloud this app uses also serves air conditioners, dehumidifiers and heat-pump water
heaters. Adding them needs someone who owns one, because the app is built on what a device
actually reports, and I only have a purifier.

If you have one of these on your HomeCom Easy account and would like to help,
[open an issue](https://github.com/attenzione/homey-bosch-homecom/issues). Helping means:

- recording what the device sends: the scripts in `spikes/s2/` sign in, list your devices and
  log their messages (`login.ts`, `devices.ts`, `watch.ts`; see [spikes/README.md](spikes/README.md));
- sharing those logs, with the serial numbers and the account id in the topics removed;
- trying test builds on your Homey.

Boilers, heat pumps, thermostats and older Wi-Fi air conditioners use a different Bosch
backend, which this app doesn't speak.

## Develop

```sh
pnpm install
pnpm test          # unit tests, and the cloud client against a fake Bosch cloud
pnpm lint && pnpm typecheck
pnpm format        # dprint fmt: formats TypeScript, JSON, Markdown and YAML in place
pnpm format:check  # dprint check: reports unformatted files and changes nothing (CI runs it)
pnpm build         # tsc into .homeybuild/
pnpm validate      # homey app validate --level publish
```

- `docs/cloud.md` is the Bosch cloud protocol as the app uses it, and `docs/research.md` what
  the HomeCom Easy app shows beyond it.
- `spikes/` holds the live tests the design rests on (see its README).
- `lib/bacon/` is the Bosch cloud client. It has no Homey imports, so it could be reused
  outside Homey.
- `lib/homey/` holds the glue: the token store on Homey settings, and the property-to-capability mapping.
- `app.ts` owns the one login and cloud connection, `drivers/purifier/` the devices, and
  `settings/` the sign-in page.

A new device family needs a model module beside `lib/bacon/purifier.ts`, its entry in
`lib/bacon/families.ts`, and a driver.

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). Third-party notices are in [NOTICE](NOTICE).
