/**
 * The Bosch account's tokens and the broker client id, in the app's Homey
 * settings. Homey writes a setting before `set` returns, so a rotated refresh
 * token is kept before it is used (docs/cloud.md, Login).
 */

import type { CloudTokens, TokenStore } from '#lib/bacon/auth.js';
import { type ClientIdStore, newClientId } from '#lib/bacon/broker.js';

/** The part of `this.homey.settings` used here. */
export interface SettingsLike {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  unset(key: string): void;
}

export const TOKENS_KEY = 'bosch_tokens';
export const CLIENT_ID_KEY = 'bosch_client_id';

function isTokens(value: unknown): value is CloudTokens {
  if (!value || typeof value !== 'object') return false;
  const tokens = value as Record<string, unknown>;
  return typeof tokens.access_token === 'string' && typeof tokens.refresh_token === 'string'
    && typeof tokens.expires_at === 'number';
}

export class SettingsTokenStore implements TokenStore {
  readonly #settings: SettingsLike;

  constructor(settings: SettingsLike) {
    this.#settings = settings;
  }

  load(): CloudTokens | undefined {
    const value = this.#settings.get(TOKENS_KEY);
    return isTokens(value) ? { ...value } : undefined;
  }

  save(tokens: CloudTokens | undefined): void {
    if (tokens) this.#settings.set(TOKENS_KEY, { ...tokens });
    else this.#settings.unset(TOKENS_KEY);
  }
}

/**
 * The broker client id: 64 hex characters, made once and kept, and replaced
 * only when the broker refuses it (docs/cloud.md, Broker).
 */
export function settingsClientIds(settings: SettingsLike): ClientIdStore {
  return {
    get() {
      const saved = settings.get(CLIENT_ID_KEY);
      if (typeof saved === 'string' && /^[0-9a-f]{64}$/.test(saved)) return saved;
      const id = newClientId();
      settings.set(CLIENT_ID_KEY, id);
      return id;
    },
    set(id) {
      settings.set(CLIENT_ID_KEY, id);
    },
  };
}
