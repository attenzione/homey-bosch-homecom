# Spikes

Live tests against a Bosch Air 4000i, run on 2026-11-30 before the app was written. Each one
answers a question the design depended on, and its note records what was observed. The
scripts are throwaway: they aren't part of the app, the build, the lint or the Homey package.

| Spike | Question | Answer |
|---|---|---|
| [S1](s1-matter.md) | What does the purifier offer over Matter (python-matter-server)? | Fan mode, speed, PM2.5, air quality and filter, all standard clusters. No light ring, display, child lock, timers or schedule. |
| [S2](s2-cloud.md) | How does a client log in to the Bosch cloud, connect and control the purifier? | SingleKey ID with PKCE, then MQTT 5 over WebSocket with device shadows. Everything the HomeCom Easy app shows is there. |
| [S3](s3-matterjs.md) | Can matterjs-server replace python-matter-server, and what does its API look like? | Yes, as a drop-in replacement with the same paths and value formats. |

The app uses only the cloud (S2). Matter was tested and dropped, because the cloud covers
everything Matter does and adds the light ring, display, child lock, timers and schedule.
[docs/cloud.md](../docs/cloud.md) is the protocol as the app implements it; S2 is the
evidence behind it.

## Running them

Data the spikes write stays local, and git ignores it:

- `*/captures/`: device dumps and message logs, which hold the serial;
- `*/matter-data*/`: Matter fabric storage, which holds the fabric keys;
- `s2/secrets/`: the spike's own Bosch tokens;
- `s1/venv/`: the Python environment.

- **S2** needs Node.js 24 or later. Run each script with `node`, for example
  `node spikes/s2/login.ts start`. Each script's header shows its usage. They use `mqtt`, which
  is already one of the app's dependencies.
- **S3** runs with plain `node` and has no dependencies, but needs a matterjs-server running.
  See its note's Rerun section.
- **S1**'s Python tools need python-matter-server in a venv at `spikes/s1/venv/`. See its
  note's Rerun section.
