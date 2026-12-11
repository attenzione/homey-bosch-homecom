# S1: Matter spike

A live test on 2026-11-30 against a Bosch Air 4000i, with python-matter-server 8.1.2
(chip SDK 2025.7.0, Python 3.13, macOS) added as one more Matter admin. It answers what the
purifier exposes over Matter and how it behaves when written to.

- Raw data in `spikes/s1/captures/` (gitignored, because it holds the serial): the full node
  dump and the attribute-change log.
- Tools in [s1/tools/](s1/tools/).
- The dev controller's storage (fabric 1, node 1) is copied to `spikes/s1/matter-data/`
  (gitignored: fabric keys).

## Setup

- The purifier was already on three fabrics: Aqara Hub M3, Homey and Google. The Bosch HomeCom
  Easy app won't issue a setup code while a Matter connection exists, so the code came from the
  **Aqara app's sharing** (multi-admin). That's also how Homey and Google were added.
- While the sharing window was open, the purifier advertised `_matterc._udp` with
  `VP=4617+33028`, `CM=2` (an enhanced window opened by an existing admin), discriminator 24, on
  port 5540.
- It was commissioned network-only in about 10 s as node 1. That makes 4 fabrics; Matter
  guarantees at least 5.

## Node structure

Standard clusters only. Every AttributeList matches the attributes read, and **there are no
manufacturer-specific clusters or attributes**.

| Endpoint | Device type               | Server clusters                                                                                                                                               |
| -------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0        | RootNode                  | Descriptor, AccessControl, BasicInformation, GeneralCommissioning, GeneralDiagnostics, AdministratorCommissioning, OperationalCredentials, GroupKeyManagement |
| 1        | AirPurifier (0x002D)      | Identify, Descriptor, HepaFilterMonitoring (0x0071), FanControl (0x0202)                                                                                      |
| 5        | AirQualitySensor (0x002C) | Identify, Descriptor, AirQuality (0x005B), Pm25Concentration (0x042A)                                                                                         |

Basic Information: vendor `Bosch` (4617), product `Air 4000i` (33028 / 0x8104), hardware `G10-3`,
software `1.0.0`, data model revision 17. Serial number at `0/40/15`, UniqueID at `0/40/18`.

## Fan Control (`1/0x0202`)

FeatureMap 11 = MultiSpeed + Auto + Wind (no Rocking, Step or AirflowDirection).

| Attr | Name            | Seen              | Notes                                    |
| ---- | --------------- | ----------------- | ---------------------------------------- |
| 0    | FanMode         | 1 (Low), 5 (Auto) | writable                                 |
| 1    | FanModeSequence | 2                 | Off / Low / Med / High / Auto            |
| 2    | PercentSetting  | null              |                                          |
| 3    | PercentCurrent  | 5, 33, 66         | see the speed table                      |
| 4    | SpeedMax        | 3                 | three speeds over Matter                 |
| 5    | SpeedSetting    | null              |                                          |
| 6    | SpeedCurrent    | 1, 2              |                                          |
| 9    | WindSupport     | 1                 | bit 0 = SleepWind only                   |
| 10   | WindSetting     | 0, 1              | **bit 0 = sleep (night mode)**, writable |

### Writes from our own fabric

`write_attribute 1/514/10` returned status 0 both times. **The purifier changes `FanMode` by
itself**, about 1 s after the write, so a controller only writes `WindSetting`:

| Write                         | The purifier's reaction                         |
| ----------------------------- | ----------------------------------------------- |
| `WindSetting = 0` (sleep off) | `FanMode` 1 → 5 (Auto), `PercentCurrent` 5 → 33 |
| `WindSetting = 1` (sleep on)  | `FanMode` 5 → 1 (Low), `PercentCurrent` 33 → 5  |

The Aqara "Sleep" and "Auto" scenes write the same standard attributes; nothing else:

| Scene | Attribute changes, in order                                   |
| ----- | ------------------------------------------------------------- |
| Auto  | `WindSetting` 1 → 0, `FanMode` 1 → 5, `PercentCurrent` 5 → 33 |
| Sleep | `WindSetting` 0 → 1, `FanMode` 5 → 1, `PercentCurrent` 33 → 5 |

### Speed and percent

Seen in Auto, when the purifier stepped between speeds 1 and 2 on its own as PM2.5 moved between
3 and 12 µg/m³:

| State   | SpeedCurrent | PercentCurrent |
| ------- | ------------ | -------------- |
| Sleep   | 1            | 5              |
| Speed 1 | 1            | 33             |
| Speed 2 | 2            | 66             |
| Speed 3 | 3 (presumed) | 100 (presumed) |

Sleep is a level below speed 1 that Matter rounds into speed 1. Tell it apart with `WindSetting`
or `PercentCurrent`, not `SpeedCurrent`.

## Sensors

- `5/0x005B/0` AirQuality: 1 (Good) during the test.
- `5/0x042A` PM2.5: MeasuredValue in µg/m³ (3–12 seen), Min 0, Max 1000, MeasurementUnit 4
  (µg/m³), MeasurementMedium 0 (air).
- `1/0x0071` HEPA: Condition 93 %, DegradationDirection 1 (down), ChangeIndication 0 (OK),
  ReplacementProductList `[{type 2, "4062321594763"}]`. Accepts `ResetCondition`.

## Not available over Matter

- Toggling the **light ring, display and child lock** in the Bosch app changed no Matter
  attribute.
- Turning the light or display on cancels sleep. That showed up as one report with
  `WindSetting` 1 → 0, `FanMode` 1 → 5 and `PercentCurrent` 5 → 33 together; Matter writes give
  the ~1 s gap described above.
- Timers, temperature, humidity, TVOC and the 5-step fan speed are not on Matter either.

These are what the Bosch cloud covers (see [s2-cloud.md](s2-cloud.md)).

## Homey's own Matter driver

Homey's built-in Matter driver shows `fan_mode` (off/low/medium/high/auto), `fan_speed`, PM2.5,
the air quality level and the HEPA filter. It has no use for `WindSetting`, so it can't put the
purifier to sleep.

## WebSocket API used (python-matter-server 8.1.2, schema 11)

| Command / event         | Arguments / data                                   |
| ----------------------- | -------------------------------------------------- |
| `commission_with_code`  | `{code, network_only: true}`                       |
| `get_nodes`, `get_node` | `{node_id}`                                        |
| `read_attribute`        | `{node_id, attribute_path: ["1/514/0", …]}`        |
| `write_attribute`       | `{node_id, attribute_path: "1/514/10", value}`     |
| `start_listening`       | none; answers with every node, then streams events |
| `remove_node`           | `{node_id}`                                        |
| `attribute_updated`     | event data `[node_id, "e/c/a", value]`             |

## Rerun

```sh
python3.13 -m venv spikes/s1/venv
spikes/s1/venv/bin/pip install "python-matter-server[server]==8.1.2"
spikes/s1/venv/bin/matter-server --storage-path spikes/s1/matter-data --port 5580 \
  --listen-address 127.0.0.1 --primary-interface en0

spikes/s1/venv/bin/python -I spikes/s1/tools/mcmd.py get_nodes
spikes/s1/venv/bin/python -I spikes/s1/tools/mcmd.py get_node '{"node_id":1}' --out spikes/s1/captures/node.json
python3 -I spikes/s1/tools/summarize_node.py spikes/s1/captures/node.json
spikes/s1/venv/bin/python -I spikes/s1/tools/mwatch.py spikes/s1/captures/changes.log --node 1
```

Don't run two controllers on the same fabric storage at once: stop the original dev server
before starting one on this copy.
