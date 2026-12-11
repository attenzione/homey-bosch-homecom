# What the HomeCom Easy app shows

What the HomeCom Easy Android app (version 4.0.0) reveals about the Bosch cloud beyond what
the app here uses. [cloud.md](cloud.md) is the protocol as implemented, and
[spikes/s2-cloud.md](../spikes/s2-cloud.md) is the live evidence for it. Nothing on this
page was tested live unless it says so; treat it as a map for the next device family, not as
fact.

## Hosts

Every host follows one template, `{service}.euc1.bacon.bosch-tt-cw.com`, with `qa.` or `dev.`
before `bosch-tt-cw.com` for Bosch's test environments. The region is always `euc1`.

| Service     | Address                                                                | Purpose                                     |
| ----------- | ---------------------------------------------------------------------- | ------------------------------------------- |
| `broker`    | `wss://broker.euc1.bacon.bosch-tt-cw.com:443/mqtt`                     | MQTT 5: all device I/O (used, live)         |
| `claiming`  | `https://claiming.euc1.bacon.bosch-tt-cw.com`                          | device list, claim, unclaim, sharing (used) |
| `history`   | `https://history.euc1.bacon.bosch-tt-cw.com/graphql`                   | history series (GraphQL on AWS AppSync)     |
| `changelog` | `https://changelog.euc1.bacon.bosch-tt-cw.com/{pkg}/{ver}/{lang}.json` | release notes                               |

PointT, the REST platform for boilers, heat pumps and older air conditioners, is a separate
host family (`pointt-api.bosch-thermotechnology.com` and others) with paths of the form
`gateways/{gatewayId}/resource/{path}`. None of it applies to devices on the MQTT backend.

## Device types

The app matches `appliance.type` by prefix, ignoring case:

- **Air purifiers:** `air_2000i`, `air_2001i`, `air_4000i`, `air_4001i`, `air_6000i`,
  `air_6001i`, each also with a `_v2` suffix. The Air 4000i here reports `air_4000i`.
- **Air conditioners:** `ac_186i3`, `cl_7000i`, `cl_7100i`, `ac_midea_unknown`,
  `cl_midea_unknown`, `rac_midea_unknown_v2`.
- **Water heaters:** `dhw_heatpump`, `hpwh_fs_lpp_v1`, `hpwh_fs_mpp_v1`, `hpwh_vw_v1`,
  `dhw_midea_unknown_v1` and `_v2`.

The app groups them as `air_purifier`, `air_conditioner` and `water_heater`.

## The broker is a shadow service

The broker keeps each device's last state, versions it, sends diffs (`update/documents` with
`current` and `previous`), and accepts or rejects writes on their own topics. These are AWS IoT
shadow semantics under Bosch's own namespace (`users/{sub}/devices/{serial}/…`) and its own
authorizer; there is no `$aws/things/…` namespace.

What talks to the broker is the purifier's Wi-Fi module, not its mainboard: `topics/info`
carries an `appliance` and a `gateway`, each with its own serial and firmware version, and a
separate `shadows/firmware` handles updates.

How the app uses it:

- It reads `reported` only, never `desired`.
- `update/accepted` means the cloud took the write, not that the device acted on it; the
  `reported` echo is the confirmation. Observed live in S2.
- `customTitle`, the device's name in the app, is written straight into `reported` and never
  reaches the device.
- Unverified: `get` answers with the last known state while the device is offline, and
  writes to an offline device wait in `desired` until it comes back.

## `topics/meta` and `topics/info`

`topics/meta` describes every state field with its type, `min`, `max`, `step`, `unit` and `ro`
(read-only), so a client learns the valid ranges and modes from the device instead of
probing. `features.history` lists the history kinds a device has: `AP_BASE` for air
purifiers, and `RAC_BASE`, `RAC_EMON` and `RAC_EXTENDED` for air conditioners.

`topics/info` holds:

```text
appliance        { type, serialNumber, firmwareVersion }
gateway          { commitHash, firmwareVersion, hardwareVersion, serialNumber }
network          { ssid, mac, signalStrength, signalQuality }
errorInfo        { causeCode, displayCode, errorClass }
matterOnboarding { fabrics, manualPairingCode, qrCodeData, commissioned, commissioningWindowOpen }
timestamp
online
```

`errorInfo` is the likely source for a future "device fault" alarm.

## History

There are two mechanisms:

- **GraphQL**, at the history host. The app has eleven queries, and all of them read air
  conditioner (`cumulateRacBaseRecords`, `cumulateRacEmonRecords`) or water heater
  (`cumulateDhwEmonRecords`) records. There is no air purifier query.
- **An MQTT export job** for everything else, the purifier included: publish
  `{ fromTimestamp, features: ["AP_BASE"] }` to `users/{sub}/commands/export`, and progress
  arrives on `users/{sub}/commands/export/progress`.

Other account commands in the app: `force_schedule` (observed live in S2) and a Matter reset.

## Local pairing

There is no local control: local access exists only to put a device on Wi-Fi. After that the
device talks only to the cloud, so there is no fallback when Bosch's cloud or a token refresh
fails.

Two transports do the provisioning:

- **A hotspot:** the device opens a Wi-Fi network named `G10-3_` plus the last three bytes of
  its MAC, the phone joins it, and it speaks HTTPS to `192.168.0.1`. The app derives the
  network's password itself. The certificate it trusts there comes from the cloud's claiming
  service. The local API has two calls: list nearby networks, and set the Wi-Fi configuration.
- **Bluetooth**, for the Air 2000i, 4000i and 6000i.

The Wi-Fi configuration includes the user id, which is how a device knows which
`users/{sub}/…` subtree to publish under. After either transport, the app confirms success by
polling the cloud.

## Smaller findings

- **Feature flags:** the app checks `feature.airPurifierSchedule` and
  `feature.airPurifierDemo`. Schedules may be switched off for some accounts.
- **Light ring:** four colour bands (good, ok, poor, bad), matching air quality 1 to 4.
- **Demo device values:** off-timer 30 to 1440 minutes in steps of 30, fan speed 1 to 5, TVOC
  index 0 to 4, humidity 0 to 100 %, room temperature 0 to 70 °C. This is the app's sample
  data, not device truth: real ranges come from `topics/meta`.
- **Matter:** purifiers offer Matter whenever `topics/info` carries `matterOnboarding`.
  Observed live in [spikes/s1-matter.md](../spikes/s1-matter.md).

## Still open

- Whether the broker restricts each account to its own `users/{sub}/#` subtree. Near certain,
  but untested.
- The paths of three claiming calls: the sharing list, the sharing token, and the local
  hotspot's certificate.
