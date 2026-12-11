import type { Logger } from '#lib/bacon/log.js';

/** What Homey's App, Driver and Device log through. */
export interface HomeyLog {
  log(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/** The cloud client's four levels on Homey's two: warnings and debug lines go to `log`, tagged. */
export function homeyLogger(target: HomeyLog): Logger {
  return {
    debug: (...parts) => target.log('[debug]', ...parts),
    info: (...parts) => target.log(...parts),
    warn: (...parts) => target.log('[warn]', ...parts),
    error: (...parts) => target.error(...parts),
  };
}
