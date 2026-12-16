/**
 * A timed mode: the purifier runs in a mode for a while, then goes back to
 * what it was doing before (drivers/purifier/driver.flow.compose.json,
 * `run_mode_for`). Pure: the device (drivers/purifier/device.ts) keeps it in
 * its store, runs the timer and makes the writes.
 */

import type { PartialState } from '#lib/bacon/types.js';

export interface TimedMode {
  /** The `fan_mode` value the purifier runs in. */
  mode: string;
  /** When it ends, in ms since the epoch. */
  until: number;
  /** What the purifier goes back to: a `fan_mode` value, or `off`. */
  back: string;
  /** How many times going back has failed so far. */
  failed?: number;
}

/** The device store key the timed mode is kept under, so it outlives a restart. */
export const TIMED_MODE_KEY = 'timed_mode';

/** The longest timed mode, as the card's `max` allows; it also keeps the timer's delay in range. */
export const MAX_TIMED_MINUTES = 1440;

/** How long after a failed way back it is tried again. */
export const TIMED_RETRY_MS = 60_000;

/** How many failed ways back are allowed before giving up: about 10 minutes of tries. */
export const MAX_TIMED_FAILURES = 10;

/** The timed mode to keep after going back failed, or undefined once it has failed too often. */
export function afterFailure(run: TimedMode): TimedMode | undefined {
  const failed = (run.failed ?? 0) + 1;
  return failed < MAX_TIMED_FAILURES ? { ...run, failed } : undefined;
}

/** Whether a timed mode can run this many minutes: a number token may hold anything. */
export function validMinutes(minutes: number): boolean {
  return minutes >= 1 && minutes <= MAX_TIMED_MINUTES;
}

/**
 * A new timed mode. One that starts while another runs keeps that one's way
 * back, so the purifier goes back to where it was before the first.
 */
export function startTimedMode(
  state: PartialState,
  running: TimedMode | undefined,
  mode: string,
  minutes: number,
  now: number,
): TimedMode {
  const back = running?.back
    ?? (state.fan_state === 'ON' && typeof state.fan_mode === 'string' ? state.fan_mode : 'off');
  return { mode, until: now + minutes * 60_000, back };
}

/** Whether the purifier still runs in the timed mode; anything else means someone changed it. */
export function stillInMode(run: TimedMode, state: PartialState): boolean {
  return state.fan_state === 'ON' && state.fan_mode === run.mode;
}

/** The capability write that takes the purifier back. */
export function wayBack(
  run: TimedMode,
): { capability: 'onoff'; value: false } | { capability: 'fan_mode'; value: string } {
  return run.back === 'off' ? { capability: 'onoff', value: false } : { capability: 'fan_mode', value: run.back };
}

/** A stored timed mode, or undefined for anything that isn't one. */
export function storedTimedMode(value: unknown): TimedMode | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { mode, until, back, failed } = value as Record<string, unknown>;
  if (typeof mode !== 'string' || typeof until !== 'number' || typeof back !== 'string') return undefined;
  return typeof failed === 'number' ? { mode, until, back, failed } : { mode, until, back };
}
