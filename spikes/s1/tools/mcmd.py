"""Send one command to python-matter-server and print the JSON result.

usage: mcmd.py <command> ['<json args>'] [--out FILE] [--timeout SEC]
"""
import argparse
import asyncio
import json
import sys
import uuid

import aiohttp

URL = "ws://127.0.0.1:5580/ws"


async def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("command")
    p.add_argument("args", nargs="?", default="{}")
    p.add_argument("--out")
    p.add_argument("--timeout", type=float, default=60)
    a = p.parse_args()
    msg_id = uuid.uuid4().hex[:8]
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect(URL, max_msg_size=0) as ws:
            server_info = await ws.receive_json()  # first message = server info
            print(f"# server schema {server_info.get('schema_version')} "
                  f"sdk {server_info.get('sdk_version')}", file=sys.stderr)
            await ws.send_json({"message_id": msg_id, "command": a.command,
                                "args": json.loads(a.args)})
            while True:
                m = await asyncio.wait_for(ws.receive_json(), a.timeout)
                if m.get("message_id") != msg_id:
                    continue
                text = json.dumps(m, indent=2, default=str)
                if a.out:
                    with open(a.out, "w") as f:
                        f.write(text)
                    print(f"# saved to {a.out}", file=sys.stderr)
                    print(json.dumps({k: v for k, v in m.items() if k != "result"}))
                else:
                    print(text)
                return 1 if "error_code" in m else 0


sys.exit(asyncio.run(main()))
