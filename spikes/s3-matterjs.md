# S3: matterjs-server spike

A live test on 2026-11-30 with matterjs-server 1.6.1 (matter.js 0.18.1, Node 26.13, macOS). It
took over the S1 dev controller (fabric 1, node 1, the Air 4000i) from python-matter-server.
The test answers two questions: can matterjs-server take over existing storage, and what does
its WebSocket API look like to a client? The scripts are in [s3/](s3/). They are
TypeScript run with `node` and have no dependencies. Captures are in `s3/captures/` and the
storage is in `s3/matter-data/`; both are gitignored.

**Result: it works as a drop-in replacement.** The migration kept node 1, and the purifier
answered reads, writes and events with the same paths and value formats as in S1. Two things
a client must handle: after a start, a node's first values arrive in `node_updated`; and when a
write changes a value, the server sends `attribute_updated` for it itself, before the purifier
has answered.

## Release and distribution

| Item               | Value                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| Release            | 1.6.1 (2026-11-25), npm tag `latest`; `dev` carries nightly alphas                                             |
| npm                | `matter-server`, bin `matter-server`, Node ≥22.13 (22, 24 and 26 supported)                                    |
| Docker             | `ghcr.io/matter-js/matterjs-server:stable`; runs unprivileged, `STORAGE_PATH=/data`, host network              |
| Client library     | `@matter-server/ws-client`; not used here (see the end of the API section)                                     |
| Install size       | about 200 MB with pnpm, 178 packages; matter.js itself about 145 MB, the dashboard 11 MB                       |
| Native modules     | only in the optional BLE/USB packages (noble, bleno, HCI socket, usb, serialport); none was built, none needed |
| Memory             | about 105 MB RSS with one node                                                                                 |
| Readiness log line | `Webserver listening on http://<host>:<port>` (level notice; documented as a stable contract)                  |

With no BLE adapter configured, the server logs "BLE is disabled". Commissioning is network-only,
so the BLE packages can stay unbuilt.

**On Alpine:** in `node:26-alpine` (Node 26.13.1, Alpine 3.24, arm64),
`npm i -g --ignore-scripts matter-server@1.6.1` took 12 s and about 206 MB. With an empty
storage (a new fabric, no nodes, no host network), the server reached the readiness line, so
an image of it needs no build tools.

## Migration from python-matter-server

The server was started on a directory holding only the python `chip.json` and `<fabricId>.json`
(copied after the python server was stopped):

```sh
pnpm dlx matter-server@1.6.1 --storage-path spikes/s3/matter-data --port 5580 \
  --listen-address 127.0.0.1 --primary-interface en0 --log-file spikes/s3/captures/matter-server.log
```

| Time  | What the log showed                                                                                       |
| ----- | --------------------------------------------------------------------------------------------------------- |
| 0 s   | read `chip.json` (1 fabric: fabricId 1, vendor 0xFFF1, controller node 112233) and the node file (1 node) |
| 0.1 s | installed the python CA, added fabric 1, injected node 1 (174 records, about 0.8 s)                       |
| 0.9 s | next node id raised to 11                                                                                 |
| 1.2 s | rotated its own (controller) NOC                                                                          |
| 1.3 s | **readiness line**                                                                                        |
| 1.3 s | node 1: no address stored, resolved over mDNS (IPv6 link-local on `en0`)                                  |
| 4.7 s | CASE session up; first read of 158 attributes; subscription (max interval 68 s)                           |
| 5.3 s | **node 1 available**                                                                                      |

- Storage afterwards: `config/`, `server-1-fff1/` (a WAL key-value store), `certificates/`,
  `ota/` and `vendors/`, next to the python files. The server keeps `<fabricId>.json` current,
  for switching back.
- **Second start**: readiness after 0.28 s and node 1 available after 0.49 s, because it reuses
  the stored address.
- SIGTERM shut it down cleanly: the node went offline, the storage closed, then "Shutting down".
  The log file is rotated on every start (`.1`, `.2`, …).
- **Fabric label**: on connecting, the server sent `UpdateFabricLabel "HomeAssistant"` to the
  purifier; the python server had left the label empty. Started with
  `--default-fabric-label homecom-spike`, it sent that label instead, and `0/62/1` reported it.
  Other admins (and the cloud's `topics/info`) can show this label.

## Node data compared with S1

[s3/compare.ts](s3/compare.ts) diffs the python `get_node` dump from S1 against matterjs-server's:

- The **same 155 attribute paths**, plus `0/51/2` (UpTime). The paths use the same `e/c/a`
  format; structs are keyed by tag number as a string (`{"0": 22, "1": 1}`), bytes are base64,
  and enums are numbers. No value changed shape.
- Values that differ are state only: PercentSetting and SpeedSetting were set after S1, and the
  fabric label (above).
- New top-level fields: `matter_version` `"1.2.0"` and `endpoint_parents` `{"1": 0, "5": 1}`.
  The air-quality sensor (endpoint 5) is a child of the purifier (endpoint 1).
  `attribute_subscriptions` is always `[]`.
- `date_commissioned` was kept (UTC, now with millisecond precision). `last_interview` is written
  in local time with no offset, so don't rely on it.

## WebSocket API as seen

- On connect the server sends `server_info`: `schema_version` 15 (minimum 11), `sdk_version`
  `matter-server/1.6.1 (matter.js/0.18.1)`, `fabric_id`, `compressed_fabric_id`, `fabric_index`,
  `controller_node_id`, `wifi_credentials_set`, `thread_credentials_set`, `bluetooth_enabled`,
  `ble_proxy_enabled`.
- `compressed_fabric_id` is above 2^53 and sent as a bare JSON number. `JSON.parse` rounds it
  silently. [s3/client.ts](s3/client.ts) keeps it exact as a `bigint`, using the source text that
  `JSON.parse` passes to a reviver.
- `read_attribute` with a list of paths answers an object `{path: value}` (41 ms for 7 paths).
- Events are `{event, data}`; `attribute_updated` data is `[node_id, "e/c/a", value]`, as in S1.
- **After a start, the first values don't arrive as `attribute_updated`.** `start_listening`
  listed node 1 with `available: false`. 36 ms later a `node_updated` came with
  `available: true` and all 156 attributes. Only later changes came as `attribute_updated`: the
  fabric label, PM2.5 and air quality. A client has to take a node's state from
  `start_listening` or the latest `node_updated`, and apply `attribute_updated` on top.

Error replies are `{message_id, error_code, details}`, with python's codes:

| Request                        | `error_code`       | `details`                                      |
| ------------------------------ | ------------------ | ---------------------------------------------- |
| `get_node` of node 99          | 5 (NodeNotExists)  | `Node 99 does not exist`                       |
| `read_attribute` of `1/514/99` | 7 (SDKStackError)  | `Failed to read attribute: no values returned` |
| an unknown command             | 9 (InvalidCommand) | `Unknown command: no_such_command`             |
| `get_node` without `node_id`   | 0 (UnknownError)   | `Cannot convert undefined to a BigInt`         |

The client library `@matter-server/ws-client` (Apache-2.0, released with the server) offers typed
commands, a node cache and big-integer-safe JSON, but it doesn't reconnect by itself. It depends
on `@matter/thread-br-client`, which pulls in `@matter/general` and `@matter/protocol` (about
25 MB). A client needs about eight commands and three events, and `client.ts` covers them in about
120 lines, so a small client of its own is enough.

## Writes and echoes

[s3/roundtrip.ts](s3/roundtrip.ts) ran on the purifier while it was off (the off-timer had just
switched it off; see [s2-cloud.md](s2-cloud.md)), with the cloud watched at the same time. Every
write answered `[{"Path": {…}, "Status": 0}]` in 23–39 ms.

**The first `attribute_updated` after a write is the server's own copy, not the purifier's
echo.** For a write to a specific endpoint, matterjs-server updates its node data at once and
sends `attribute_updated` with the written value, in the same millisecond as the write response.
The purifier's report comes 0.1–0.5 s later and can contradict it:

- **Sleep while off** (`WindSetting = 1`): status 0, the server's copy `WindSetting = 1` at
  +23 ms, then the purifier's report `WindSetting = 0` at +156 ms. The purifier stayed off. On
  the cloud, `opMode` showed `silent` (light ring off) for 0.5 s, then `auto` again.
- Writing `FanMode = 0` while already off: status 0 and no events.

On, sleep on, sleep off, off (`roundtrip.ts 1/514/0=5 1/514/10=1 1/514/10=0 1/514/0=0`):

| Write             | Server's copy | The purifier's report                                                                   | Cloud `reported` (after the write)               |
| ----------------- | ------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `FanMode = 5`     | +30 ms        | PercentSetting, SpeedSetting null (+80 ms); PercentCurrent 33, SpeedCurrent 1 (+476 ms) | `powerEnabled: true` (+0.8 s)                    |
| `WindSetting = 1` | +26 ms        | FanMode 1, PercentCurrent 5 (+147 ms)                                                   | `opMode: silent`, `lightEnabled: false` (+0.9 s) |
| `WindSetting = 0` | +26 ms        | FanMode 5, PercentCurrent 33 (+160 ms)                                                  | `opMode: auto`, `lightEnabled: true` (+0.7 s)    |
| `FanMode = 0`     | +34 ms        | PercentSetting, PercentCurrent, SpeedSetting, SpeedCurrent 0 (+86 ms)                   | `powerEnabled: false` (+0.6 s)                   |

- **Matter FanMode 0 is the cloud's `powerEnabled: false`**, both ways: a Matter write moved
  `powerEnabled`, and the off-timer's power-off showed on Matter as FanMode 0.
- The purifier reacted to sleep writes in about 0.15 s here. S1 measured about 1 s through
  python-matter-server.
- For a client: confirm a write by the purifier's own reaction (for `WindSetting`, the
  FanMode/PercentCurrent change; for FanMode, PercentCurrent), or by the value still holding once
  a short settle window has passed. The `attribute_updated` that arrives with the write response
  is not confirmation.

## Rerun

```sh
pnpm dlx matter-server@1.6.1 --storage-path spikes/s3/matter-data --port 5580 \
  --listen-address 127.0.0.1 --primary-interface en0 --default-fabric-label homecom-spike \
  --log-file spikes/s3/captures/matter-server.log

node spikes/s3/cmd.ts get_node '{"node_id":1}' --out spikes/s3/captures/node.json
node spikes/s3/compare.ts
node spikes/s3/events.ts --node 1
node spikes/s3/roundtrip.ts                                          # toggles sleep and restores
node spikes/s3/roundtrip.ts 1/514/0=5 1/514/10=1 1/514/10=0 1/514/0=0 # on, sleep on/off, off
```

A fresh migration needs a directory with only the python `chip.json` and `<fabricId>.json`; a
directory that already holds other matter.js data is not migrated. Don't run two controllers on
the same fabric at once.

## Scripts

| Script         | What it does                                                                          |
| -------------- | ------------------------------------------------------------------------------------- |
| `client.ts`    | WebSocket client: `server_info`, `message_id` requests, events, big-integer-safe JSON |
| `cmd.ts`       | sends one command and prints or saves the result                                      |
| `events.ts`    | `start_listening`, then logs every event to `captures/events.log`                     |
| `compare.ts`   | diffs a python and a matterjs `get_node` dump                                         |
| `roundtrip.ts` | toggles sleep (`1/514/10`), logs the response and the echoes, restores the state      |
