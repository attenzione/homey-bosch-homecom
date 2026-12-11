"""Log every attribute change from python-matter-server.

usage: mwatch.py LOGFILE [--node N]
Prints lines like:  12:00:01.123  node 5  1/514/0  2 -> 3
"""
import argparse
import asyncio
import datetime as dt
import json

import aiohttp

URL = "ws://127.0.0.1:5580/ws"


async def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("logfile")
    p.add_argument("--node", type=int)
    a = p.parse_args()
    state: dict[str, object] = {}
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect(URL, max_msg_size=0, heartbeat=30) as ws:
            await ws.receive_json()
            await ws.send_json({"message_id": "listen", "command": "start_listening"})
            with open(a.logfile, "a", buffering=1) as log:
                def out(line: str) -> None:
                    ts = dt.datetime.now().strftime("%H:%M:%S.%f")[:-3]
                    log.write(f"{ts}  {line}\n")
                    print(f"{ts}  {line}", flush=True)

                async for raw in ws:
                    m = json.loads(raw.data)
                    if m.get("message_id") == "listen":
                        # initial full dump: seed state so we can show old -> new
                        for node in m.get("result", []):
                            if a.node and node["node_id"] != a.node:
                                continue
                            for path, val in node.get("attributes", {}).items():
                                state[f"{node['node_id']}:{path}"] = val
                        out(f"listening; seeded {len(state)} attributes")
                        continue
                    ev = m.get("event")
                    if ev == "attribute_updated":
                        node_id, path, val = m["data"]
                        if a.node and node_id != a.node:
                            continue
                        key = f"{node_id}:{path}"
                        old = state.get(key, "<new>")
                        state[key] = val
                        out(f"node {node_id}  {path}  {json.dumps(old)} -> {json.dumps(val)}")
                    elif ev:
                        data = m.get("data")
                        brief = json.dumps(data)[:300] if not isinstance(data, dict) or "attributes" not in data else f"node {data.get('node_id')} (full)"
                        out(f"event {ev}: {brief}")


asyncio.run(main())
