# S2: Bosch cloud spike

A live test on 2026-11-30 against the Bosch account's cloud service and an Air 4000i. It answers
how a client logs in, connects and controls the purifier, and what the cloud offers beyond
Matter: the light ring, display, child lock, timers and schedule. Scripts are in [s2/](s2/)
(throwaway, not part of the app). Tokens are in `s2/secrets/` and captures in `s2/captures/`;
both are gitignored. The Matter side was logged at the same time, so the two can be compared.

The connection requirements match those documented by the open-source
[homecom_alt](https://github.com/serbanb11/homecom_alt) library (MIT), which made the broker
handshake quick to pin down.

## Login (SingleKey ID, OAuth2 + PKCE)

- `GET https://singlekey-id.com/auth/connect/authorize` with client_id
  `762162C0-FA2D-4540-AE66-6489F189FADC`, redirect_uri `com.bosch.tt.dashtt.pointt://app/login`,
  `response_type=code`, `code_challenge_method=S256`, `prompt=login`, and the scopes below.
- The browser can't open the custom-scheme redirect. Chrome prints the full URL in the console
  ("Failed to launch …"), and the `code` is taken from it.
- `POST .../connect/token` (`grant_type=authorization_code`, with the PKCE verifier) answers
  HTTP 200: `token_type=Bearer`, `expires_in=3600`, `id_token`, `refresh_token`, and the granted
  scope.
- Scopes, all granted: `openid email profile offline_access pointt.gateway.claiming
  pointt.gateway.removal pointt.gateway.list pointt.gateway.users pointt.gateway.resource.dashapp
  pointt.castt.flow.token-exchange bacon hcc.tariff.read`.
- Access-token claims: `aud = ["PoinTT API", "bacon", "https://singlekey-id.com/auth/resources"]`,
  `iss = https://singlekey-id.com/auth`, and `sub` = the user id (a UUID). Lifetime 3600 s.

### Refresh

- `grant_type=refresh_token` returns a new access token **and a new refresh token**. The refresh
  token **rotates on every use**, so a client must store the new one each time.

## Device list

- `GET https://claiming.euc1.bacon.bosch-tt-cw.com/v2/users/self/devices` with the Bearer token →
  HTTP 200 (behind CloudFront).
- The body is an **array of objects**: `{ serialNumber, userId, type, region, created }`.
  `userId` equals the token's `sub`; `type` was `"commissioning"`; `region` `"eu-central-1"`.
- The cloud serial is the same string the purifier reports over Matter (BasicInformation
  `0/40/15`), so the two sources can be matched on it.

## Broker connection

| Requirement           | Value                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------ |
| URL                   | `wss://broker.euc1.bacon.bosch-tt-cw.com:443/mqtt`, MQTT 5, WebSocket subprotocol `mqtt`   |
| WebSocket handshake   | `Authorization: Bearer <access token>`                                                     |
| MQTT client id        | **64 lowercase hex characters** (e.g. SHA-256 of random bytes); keep it stable per install |
| MQTT CONNECT username | the token's `sub`                                                                          |
| MQTT CONNECT password | the access token                                                                           |
| Subscription          | `users/{sub}/#` at QoS 1; re-subscribe on every connect (clean start)                      |

- With anything else the broker accepts the WebSocket but answers the MQTT CONNECT with
  **reason 135 "Not authorized"**. A UUID or `sub`-based client id, an empty one, or a missing
  username/password all fail that way.
- CONNACK properties: receive maximum 100, **maximum QoS 1**, retain available, maximum packet
  size 149504, topic alias maximum 8, server keep-alive 60 s, shared subscriptions available.
- The password is the access token, so after a token refresh the client must **reconnect
  itself** with the new one. Automatic reconnects would keep presenting an expired token.
- The broker enforces this. A connection whose token had expired got **DISCONNECT reason 135**
  about 10 minutes after the expiry; a reconnect with the refreshed token was accepted at once.

### Presence heartbeat

- `POST https://claiming.euc1.bacon.bosch-tt-cw.com/v1/users/self/live` with body `{}` and
  `Content-Type: application/json` → **HTTP 204**. Send it on connect and every 5 minutes.
- While it runs, `topics/sensor` arrives about every 10 s. Without it, the service relays
  telemetry only rarely (the shadow's `dataLakeBasePublishInterval` is 1800 s).

## Topics (under `users/{sub}/`)

| Topic                                            | Notes                                                                                           |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `devices`                                        | the account's device list, pushed on connect (same shape as the HTTP list)                      |
| `devices/{serial}/shadows/state/get`             | publish an empty payload; the reply comes on `.../get/accepted`                                 |
| `devices/{serial}/shadows/state/update`          | `{"state":{"desired":{…}}}`; then `/accepted`, `/delta` and `/documents` (previous and current) |
| `devices/{serial}/shadows/schedule/{get,update}` | the weekly schedule (below)                                                                     |
| `devices/{serial}/shadows/$package/get/accepted` | the firmware package (`ap_blwp_v1` 1.0.1, auto-update on)                                       |
| `devices/{serial}/commands/force_schedule`       | empty payload; the app sends it after switching the schedule on (below)                         |
| `devices/{serial}/topics/meta`                   | retained; field types, bounds and **`ro` flags**; re-published when they change                 |
| `devices/{serial}/topics/info`                   | retained; identity and health                                                                   |
| `devices/{serial}/topics/sensor`                 | retained; readings                                                                              |

## State shadow (Air 4000i)

From `topics/meta` and the reported state:

| Field                         | Type    | Range / values             | Notes                                                               |
| ----------------------------- | ------- | -------------------------- | ------------------------------------------------------------------- |
| `powerEnabled`                | boolean |                            | Matter FanMode 0 ↔ `false` (S3); see the timer result below         |
| `opMode`                      | string  | `auto`, `manual`, `silent` | `silent` is night mode                                              |
| `fanSpeed`                    | int     | 1–3, step 1                | in `auto` the purifier sets it itself and mirrors it into `desired` |
| `lightEnabled`                | boolean |                            | the light ring; **read-only (`ro`) in `silent`**                    |
| `displayEnabled`              | boolean |                            | the display                                                         |
| `childLockEnabled`            | boolean |                            |                                                                     |
| `onTimer`                     | int     | 0–720 min, step 60         | not set in this test                                                |
| `offTimer`                    | int     | 0–720 min, step 60         | **counts down**: reports the minutes left, once a minute            |
| `filterReset`                 | boolean |                            | not written in this test                                            |
| `dataLakeBasePublishInterval` | int     | (reported only)            | 1800                                                                |

Behaviour seen live (all confirmed by the `reported` echo):

- A write is echoed in `reported` about **0.9–1.4 s** later, on `update/accepted`.
  `update/accepted` alone only means the shadow took the write.
- The purifier also writes `desired` itself when it changes something on its own (auto speed
  steps, the light ring on entering night mode). So `desired` isn't only pending commands; read
  `reported`.
- **Entering `silent`** turns the light ring off (desired and reported), and `meta` marks
  `lightEnabled` `ro`. A write to it is then reverted at once (desired goes back to `false`,
  reported never changes). The app greys its toggle out.
- **Leaving `silent`** for `auto` turned the light ring back on, and `meta` cleared the `ro`
  flag.
- `auto` picks the speed itself (1 or 2 seen). In `manual` the app writes `fanSpeed` alone. The
  app writes `{powerEnabled: true, opMode: "silent"}` together when choosing night mode.
- With a **schedule on, the app shows the timers as OFF and won't let them be set**. That is
  the app's rule: `meta` never marks the timers `ro`. To set a timer the user switched the
  schedule off, set a 60-minute off-timer, and switched the schedule back on. The app then showed
  the timer as OFF, **but the shadow kept counting it down** (`offTimer` 60 → 59 → 58 …).
- **When it reached 0, the purifier switched off**, schedule still on. One report carried
  `offTimer: 0` and `powerEnabled: false`; 0.6 s later another carried `opMode: auto` and
  `lightEnabled: true` (it had been in `silent`). On Matter, FanMode, the percents and speeds
  went to 0, and WindSetting to 0, 0.35 s before the cloud's first report. So a timer set before
  the schedule was switched on still acts, although the app shows it as OFF.
- A client should show the shadow's **real countdown**, so a pending power-off stays visible
  even while the app shows OFF, and still refuse timer writes while the schedule is on, as the
  app does.

## Schedule shadow

`{"type": "remote", "tz": "<IANA zone>", "on": <bool>, "idx": 0, "schedules": "<gzip, base64>"}`.
The `schedules` blob is not decoded yet.

- The app turns it off with `desired {"type", "tz", "on": false, "idx"}`, copied from the
  document but without `schedules`. The purifier reports it back and clears `desired`.
- Turning it on is the same write with `"on": true`. About 2 s after the echo, the app
  published an empty payload to `devices/{serial}/commands/force_schedule`. About 0.2 s later
  the purifier moved to the schedule's current setting: `desired {powerEnabled: true, opMode:
  "silent"}`, then `reported opMode: "silent"` (it was night).

## Sensor and info

- `topics/sensor`: `{"deviceType": "air_4000i", "items": [{"timestamp", "airQuality", "pm2.5",
  "pm2_5", "filterCapacity"}]}`. **Not a flat object**; the reading is in `items[0]`.
  `meta.topics.sensor` gives `airQuality` 1–4, `pm2_5` 1–999 µg/m³ (also as `pm2.5`) and
  `filterCapacity` 0–100 %.
- **The Air 4000i reports no temperature, humidity or TVOC.**
- `topics/info`: `online`, `appliance` (`type` `air_4000i`, firmware `00.00.02`), `gateway`
  (firmware `1.0.1`), `network`, `matterOnboarding` (commissioned, window open or not, and the
  Matter fabrics by vendor id and label), `timestamp`.

## Cloud and Matter, side by side

Both were logged during the same app session.

| Cloud (`reported`)                    | Matter (Fan Control, endpoint 1)          | PercentCurrent |
| ------------------------------------- | ----------------------------------------- | -------------- |
| `opMode silent`                       | WindSetting 1, FanMode 1 (Low)            | 5              |
| `opMode manual`, `fanSpeed` 1 / 2 / 3 | FanMode 1 / 2 / 3, SpeedCurrent 1 / 2 / 3 | 33 / 66 / 100  |
| `opMode auto`, `fanSpeed` 1 / 2       | FanMode 5 (Auto), SpeedCurrent 1 / 2      | 33 / 66        |
| `powerEnabled false`                  | FanMode 0, speeds 0, WindSetting 0        | 0              |

- One scale covers both sources: **off, sleep, low, medium, high, auto** ↔ `powerEnabled: false`
  / `silent` / `manual` + 1, 2, 3 / `auto`. Off was verified both ways in S3: Matter writes of
  FanMode 5 and 0 moved `powerEnabled`, and the timer's power-off showed as FanMode 0.
- Entering `manual` also filled Matter's PercentSetting (33) and SpeedSetting (1).
- Matter reports each change about **0.3–0.9 s before** the cloud's `reported` echo.
- The light ring, display, child lock, timers and schedule changed nothing on Matter.

## Not yet verified

- `onTimer`; `filterReset` (whether the purifier resets `filterCapacity`).
- Whether a timer can be written while a schedule is on (the app doesn't allow it).
- The `schedules` blob format, and how the schedule itself switches the purifier.

## Scripts

| Script                    | What it does                                                            |
| ------------------------- | ----------------------------------------------------------------------- |
| `login.ts start`          | prints and opens the login URL; saves the PKCE verifier                 |
| `login.ts exchange <url>` | exchanges the redirect URL (or the code) for tokens                     |
| `refresh.ts`              | refreshes now and shows what rotated                                    |
| `devices.ts`              | fetches the device list                                                 |
| `broker.ts`               | shared connect: 64-hex client id, `sub` and token as credentials        |
| `watch.ts`                | subscribes, requests the state, sends the heartbeat, logs changes       |
| `write.ts`                | one `desired` write; waits for the `reported` echo, retries once        |
| `wait-timer.ts`           | follows `offTimer` and the power state until the timer ends; reconnects |
| `probe-handshake.ts`      | prints the WebSocket handshake headers, locally                         |
| `probe-clientid.ts`       | the client-id probe that showed the 135 refusals (kept for the record)  |
