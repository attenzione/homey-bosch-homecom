/**
 * The claiming service's HTTP calls (docs/cloud.md): the account's device
 * list, and the presence heartbeat without which the cloud relays telemetry
 * only every 30 minutes. A 401 refreshes the token and retries once.
 */

import type { CloudAuth } from './auth.js';
import { CLAIMING_URL, USER_AGENT } from './endpoints.js';

export interface CloudDeviceEntry {
  serialNumber: string;
  [key: string]: unknown;
}

export interface CloudApiOptions {
  auth: CloudAuth;
  fetch?: typeof fetch;
  baseUrl?: string;
}

export class CloudApi {
  readonly #auth: CloudAuth;
  readonly #fetch: typeof fetch;
  readonly #base: string;

  constructor(options: CloudApiOptions) {
    this.#auth = options.auth;
    this.#fetch = options.fetch ?? fetch;
    this.#base = options.baseUrl ?? CLAIMING_URL;
  }

  async devices(): Promise<CloudDeviceEntry[]> {
    const res = await this.#call('GET', '/v2/users/self/devices');
    const body: unknown = await res.json();
    return Array.isArray(body)
      ? body.filter((d): d is CloudDeviceEntry => typeof (d as CloudDeviceEntry | null)?.serialNumber === 'string')
      : [];
  }

  /** The presence heartbeat: every 5 minutes while connected. */
  async live(): Promise<void> {
    await this.#call('POST', '/v1/users/self/live', '{}');
  }

  async #call(method: 'GET' | 'POST', path: string, body?: string): Promise<Response> {
    for (let attempt = 1;; attempt++) {
      const token = await this.#auth.accessToken();
      const res = await this.#fetch(`${this.#base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body }),
      });
      if (res.status === 401 && attempt === 1) {
        await this.#auth.refresh();
        continue;
      }
      if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}`);
      return res;
    }
  }
}
