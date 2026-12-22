# The Bosch cloud

How the app reaches Bosch HomeCom Easy devices, and what each device sends. The client is
`lib/bacon/`, which has no Homey imports. Everything below was observed live on an Air 4000i
(2026-11-30) unless marked **unverified**.

The connection requirements match those documented by the open-source
[homecom_alt](https://github.com/serbanb11/homecom_alt) library (MIT).

Sources: the live test in [spikes/s2-cloud.md](../spikes/s2-cloud.md) is the evidence for this
page. [research.md](research.md) maps what the HomeCom Easy app shows beyond it, untested.

## Platform

HomeCom Easy has two backends:

- **PointT**, a REST API for boilers, heat pumps, thermostats, water heaters and older Wi-Fi air
  conditioners. Polled. This app doesn't use it.
- An **MQTT backend**: MQTT 5 over WebSocket with device shadows, for air purifiers, newer air
  conditioners, dehumidifiers and heat-pump water heaters. State is pushed. This app uses it.

There is no local control path: devices dial out to the cloud, and every read and write goes
through it.

## Login

SingleKey ID, OAuth2 with PKCE (`lib/bacon/auth.ts`).

- Authorize: `https://singlekey-id.com/auth/connect/authorize`, client id
  `762162C0-FA2D-4540-AE66-6489F189FADC`, redirect URI `com.bosch.tt.dashtt.pointt://app/login`,
  `response_type=code`, `code_challenge_method=S256`, `prompt=login`.
- Scopes: `openid email profile offline_access pointt.gateway.claiming pointt.gateway.removal
  pointt.gateway.list pointt.gateway.users pointt.gateway.resource.dashapp
  pointt.castt.flow.token-exchange bacon hcc.tariff.read`.
- The redirect URI belongs to the Bosch app, so a browser can't open it. The login ends on a
  failed navigation, and the user copies that URL; the app takes the `code` from it. The code is
  single-use and expires within minutes. A captcha on the login page rules out logging in for
  the user.
- The sign-in steps have the user copy the URL from Chrome's Network tab, where it is a failed
  request if Keep log was on during the login. The Console stays silent on the redirect: it
  logs `Failed to launch '<url>'` only after the user presses **Continue** on the failed page,
  so the steps don't use it. The app still accepts that whole Console line, as well as the bare
  URL or either one URL-encoded (`codeFromRedirect` in `lib/bacon/auth.ts`).
- Token: `POST https://singlekey-id.com/auth/connect/token`. The access token lasts 3600 s; its
  `sub` claim is the user id, used in every topic.
- **The refresh token rotates on every use.** The new one is saved before anything uses it. A
  refresh refused with HTTP 400 or 401 means the login is gone, and only a new login helps.

## Device list and heartbeat

On `https://claiming.euc1.bacon.bosch-tt-cw.com`, with `Authorization: Bearer <access token>`
(`lib/bacon/api.ts`):

- `GET /v2/users/self/devices` returns `[{ serialNumber, userId, type, region, created }]`. It
  carries no device type; that arrives over MQTT.
- `POST /v1/users/self/live` with body `{}` returns HTTP 204. Sent on connect and every
  5 minutes. While it runs, `topics/sensor` arrives about every 10 s; without it the cloud
  relays readings only every 30 minutes.

## Broker

| Requirement           | Value                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------- |
| URL                   | `wss://broker.euc1.bacon.bosch-tt-cw.com:443/mqtt`, MQTT 5                                |
| WebSocket handshake   | `Authorization: Bearer <access token>`                                                    |
| MQTT client id        | 64 lowercase hex characters, stable per installation                                      |
| MQTT CONNECT username | the token's `sub`                                                                         |
| MQTT CONNECT password | the access token                                                                          |
| Subscription          | `users/{sub}/#` at QoS 1, again on every connect (clean start); publishes go out at QoS 0 |

- Anything else is refused with CONNACK reason 135 "Not authorized".
- The broker can also refuse a client id it accepted before, for good, while it takes the same
  token under a new id. Seen on 2026-12-11, after reinstalling the app: every connect with the
  stored id got 135, and a new id with the same token was accepted at once. The cause is not
  known. The client then tries once with a new id and keeps it only if the broker accepts it
  (`lib/bacon/broker.ts`).
- The password is the access token, so a connection lives as long as its token. The broker
  disconnects about 10 minutes after the token expires. The client refreshes the token 2 minutes
  before expiry and opens a new connection with it (`lib/bacon/source.ts`).

## Topics

Under `users/{sub}/`:

| Topic                                            | Notes                                                                                    |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `devices`                                        | the device list, pushed on connect (same shape as the HTTP list)                         |
| `devices/{serial}/shadows/state/get`             | empty payload; the answer comes on `.../get/accepted`                                    |
| `devices/{serial}/shadows/state/update`          | `{"state":{"desired":{…}}}`; answers on `/accepted` and `/rejected`                      |
| `devices/{serial}/shadows/schedule/{get,update}` | the weekly schedule                                                                      |
| `devices/{serial}/commands/force_schedule`       | empty payload, sent after switching the schedule on                                      |
| `devices/{serial}/topics/meta`                   | retained; every field's type, bounds and `ro` (read-only) flag; re-sent when they change |
| `devices/{serial}/topics/info`                   | retained; `online`, `appliance.type`, firmware, network                                  |
| `devices/{serial}/topics/sensor`                 | retained; `{"deviceType", "items": [ {reading} ]}`; the reading is `items[0]`            |

`topics/info` describes two parts of the device. `gateway` is the Wi-Fi module: its
`serialNumber` is the `{serial}` of the topics, and its `firmwareVersion` and `hardwareVersion`
are the versions the Bosch app shows. `appliance` is the mainboard, with the device's `type`
and a `serialNumber` and `firmwareVersion` of its own, which the app does not show.
`online` is whether the purifier itself is connected to the cloud. The client reports it on
its own (`online` events), apart from availability, which is also false while the client's
link to the broker is down; a reconnect re-delivers the retained `topics/info` and so reports
no change.
`network` is the Wi-Fi the module is on: `ssid` (the network's name, in base64), `mac`, and
`signalQuality` as a word (`excellent`). The Air 4000i sends no `signalStrength` number.

## Device types

`topics/info` `appliance.type`, or the sensor's `deviceType`, says what a device is:

| Prefix                      | Family          | In this app        |
| --------------------------- | --------------- | ------------------ |
| `air_`                      | air purifier    | yes                |
| `ac_`, `cl_`, `ae_`, `rac_` | air conditioner | not yet            |
| anything else               | other           | logged and skipped |

Devices of other families get nothing asked of them.

## Writes

- A write publishes `{"state":{"desired":{…}}}`. `update/accepted` only means the shadow took
  it; the device's own `reported` echo, about 1 s later, confirms it. After 5 s without the echo
  the write is sent once more, then given up.
- The device also writes `desired` itself when it changes something on its own, so the client
  reads `reported` only.
- Writes to one device run one at a time.

## Air purifier

### State shadow

| Field              | Type    | Range / values             | Notes                                                  |
| ------------------ | ------- | -------------------------- | ------------------------------------------------------ |
| `powerEnabled`     | boolean |                            |                                                        |
| `opMode`           | string  | `auto`, `manual`, `silent` | `silent` is sleep mode                                 |
| `fanSpeed`         | int     | 1–3                        | set in `manual`; in `auto` the purifier picks it       |
| `lightEnabled`     | boolean |                            | the light ring; read-only (`ro`) in `silent`           |
| `displayEnabled`   | boolean |                            |                                                        |
| `childLockEnabled` | boolean |                            |                                                        |
| `onTimer`          | int     | 0–720 min, step 60         | **unverified**                                         |
| `offTimer`         | int     | 0–720 min, step 60         | counts down once a minute; at 0 the purifier turns off |
| `filterReset`      | boolean | write `true`               | **unverified**: trying it resets the real filter count |

### Behaviour seen live

- Entering `silent` turns the light ring off and `meta` marks `lightEnabled` `ro`; a write to it
  is then undone at once. Leaving `silent` turns it back on and clears the flag. The client
  refuses the write with "the light ring can't be changed in sleep mode".
- While the schedule is on the Bosch app won't set timers, although `meta` doesn't mark them
  `ro`. The client refuses them too. A timer set before the schedule went on keeps counting down
  and still turns the purifier off.
- Switching the schedule: `desired {"type", "tz", "on", "idx"}` copied from the reported
  document without its `schedules` blob; after the echo for `on: true`, an empty publish to
  `commands/force_schedule`. The `schedules` blob (gzip, base64) is not decoded.

### Sensor

`items[0]`: `airQuality` 1–4, `pm2_5` (also `pm2.5`) in µg/m³, `filterCapacity` 0–100 %. The
Air 4000i reports no temperature, humidity or TVOC.

The purifier's icon that asks for its sensor to be cleaned has no field or topic of its own: on
2026-12-19, while the icon was showing, a capture of everything under `users/{sub}/` held the
same topics and the same fields as on 2026-11-30, before it appeared. `pm2_5` kept reporting
as usual (1–8 µg/m³).

### Properties

`lib/bacon/purifier.ts` turns the shadows into these properties, which the Homey device maps to
capabilities (`lib/homey/purifier-map.ts`):

| Property                | From                                 | Values                                                                                        |
| ----------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------- |
| `fan_state`             | `powerEnabled`                       | `ON`, `OFF`                                                                                   |
| `fan_mode`              | `powerEnabled`, `opMode`, `fanSpeed` | `off`, `auto`, `sleep`, `low`, `medium`, `high` (other speed counts give `1` to `N`)          |
| `pm25`                  | `pm2_5`                              | µg/m³, rounded                                                                                |
| `air_quality`           | `airQuality`                         | 1 `excellent`, 2 `moderate`, 3 `poor`, 4 `unhealthy` (3 and 4 **unverified**), else `unknown` |
| `filter_life`           | `filterCapacity`                     | %                                                                                             |
| `reset_filter`          | `filterReset`                        | write `reset`                                                                                 |
| `led_enable`            | `lightEnabled`                       | boolean                                                                                       |
| `enable_display`        | `displayEnabled`                     | boolean                                                                                       |
| `child_lock`            | `childLockEnabled`                   | `LOCK`, `UNLOCK`                                                                              |
| `off_timer`, `on_timer` | `offTimer`, `onTimer`                | minutes                                                                                       |
| `schedule_mode`         | schedule `on`                        | `ON`, `OFF`                                                                                   |

A property exists only when `topics/meta` describes the field behind it, so a model without a
display or timers doesn't get them.

`fan_state: ON` resumes the last mode seen before the purifier went off, or `auto` when none is
known.

## Unverified

- Whether the one-login-session-per-account limit reported for air conditioners also applies to
  purifiers.
- `onTimer` writes, `filterReset`, `airQuality` 3 and 4.
- Where the icon to clean the sensor comes from. The capture above was not timed with
  HomeCom Easy in use, so a request only that app makes may have been missed, and the claiming
  service's HTTP API was not searched for one.
- Air conditioner and dehumidifier fields: documented by homecom_alt, not seen here.
