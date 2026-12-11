import { inspect } from 'node:util';

import type { Logger } from '#lib/bacon/log.js';

export interface LogEntry {
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
}

/** A logger that keeps every line, for tests that check what was logged. */
export class MemoryLogger implements Logger {
  readonly #entries: LogEntry[] = [];

  debug(...parts: unknown[]): void {
    this.#write('debug', parts);
  }

  info(...parts: unknown[]): void {
    this.#write('info', parts);
  }

  warn(...parts: unknown[]): void {
    this.#write('warn', parts);
  }

  error(...parts: unknown[]): void {
    this.#write('error', parts);
  }

  entries(): readonly LogEntry[] {
    return this.#entries;
  }

  #write(level: LogEntry['level'], parts: unknown[]): void {
    const message = parts
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part instanceof Error) return part.message;
        return inspect(part, { depth: 4, breakLength: Infinity });
      })
      .join(' ');
    this.#entries.push({ level, message });
  }
}

export function quietLogger(): MemoryLogger {
  return new MemoryLogger();
}

/** Polls until `check` returns (or resolves to) a value other than undefined or false. */
export async function waitFor<T>(
  check: () => T | undefined | false | Promise<T | undefined | false>,
  ms = 3000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
