/**
 * Minimal matterjs-server WebSocket client: Node's global WebSocket, no
 * dependencies. Reads the `server_info` the server sends on connect, matches
 * responses by `message_id`, and hands events to a callback.
 *
 * Big integers (fabric ids, event numbers) arrive as bare JSON numbers. The
 * parser keeps any integer beyond Number.MAX_SAFE_INTEGER as a `bigint`, using
 * the source text that JSON.parse gives a reviver.
 */

export const URL = process.env.MATTER_URL ?? 'ws://127.0.0.1:5580/ws';

export interface ServerInfo {
  schema_version: number;
  min_supported_schema_version: number;
  sdk_version: string;
  fabric_id: number | bigint;
  compressed_fabric_id: number | bigint;
  [key: string]: unknown;
}

export interface MatterEvent {
  event: string;
  data: unknown;
}

type Reviver = (key: string, value: unknown, context?: { source?: string }) => unknown;

export function parse(text: string): unknown {
  const reviver: Reviver = (_key, value, context) =>
    typeof value === 'number' && !Number.isSafeInteger(value) && context?.source && /^-?\d+$/.test(context.source)
      ? BigInt(context.source)
      : value;
  return (JSON.parse as (text: string, reviver: Reviver) => unknown)(text, reviver);
}

/** JSON with bigints written as bare numbers, as the server does. */
export function stringify(value: unknown, space?: number): string {
  if (value === undefined) return 'undefined';
  const marks: string[] = [];
  const json = JSON.stringify(
    value,
    (_k, v: unknown) => (typeof v === 'bigint' ? `\u0000${marks.push(v.toString()) - 1}\u0000` : v),
    space,
  );
  return json.replace(/"\\u0000(\d+)\\u0000"/g, (_m, i: string) => marks[Number(i)]!);
}

export class MatterClient {
  serverInfo!: ServerInfo;
  private ws!: WebSocket;
  private next = 0;
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; sent: number }>();

  private readonly onEvent: (event: MatterEvent, at: number) => void;

  constructor(onEvent: (event: MatterEvent, at: number) => void = () => {}) {
    this.onEvent = onEvent;
  }

  async connect(url = URL): Promise<ServerInfo> {
    this.ws = new WebSocket(url);
    return new Promise((resolve, reject) => {
      let first = true;
      this.ws.addEventListener('error', () => reject(new Error(`cannot connect to ${url}`)));
      this.ws.addEventListener('close', () => {
        for (const p of this.pending.values()) p.reject(new Error('connection closed'));
        this.pending.clear();
      });
      this.ws.addEventListener('message', (ev: MessageEvent<string>) => {
        const at = Date.now();
        const msg = parse(ev.data) as Record<string, unknown>;
        if (first) {
          first = false;
          this.serverInfo = msg as ServerInfo;
          resolve(this.serverInfo);
          return;
        }
        if (typeof msg.event === 'string') {
          this.onEvent(msg as unknown as MatterEvent, at);
          return;
        }
        const id = String(msg.message_id);
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        if ('error_code' in msg) p.reject(Object.assign(new Error(`error ${String(msg.error_code)}: ${String(msg.details)}`), { response: msg }));
        else p.resolve(msg.result);
      });
    });
  }

  /** Sends one command; resolves with `result` and the round-trip time. */
  async request<T = unknown>(command: string, args?: Record<string, unknown>, timeoutMs = 60_000): Promise<{ result: T; ms: number }> {
    const message_id = String(++this.next);
    const sent = Date.now();
    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(message_id);
        reject(new Error(`${command}: no answer in ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(message_id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
        sent,
      });
      this.ws.send(stringify(args === undefined ? { message_id, command } : { message_id, command, args }));
    });
    return { result: result as T, ms: Date.now() - sent };
  }

  close(): void {
    this.ws.close();
  }
}

export const stamp = (at = Date.now()) => new Date(at).toISOString().slice(11, 23);
