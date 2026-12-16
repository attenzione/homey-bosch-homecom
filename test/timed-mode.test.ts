import { describe, expect, it } from 'vitest';

import {
  afterFailure,
  MAX_TIMED_FAILURES,
  startTimedMode,
  stillInMode,
  storedTimedMode,
  validMinutes,
  wayBack,
} from '#lib/homey/timed-mode.js';

const NOW = 1_800_000_000_000;

describe('timed mode', () => {
  it('goes back to the mode the purifier was in', () => {
    const run = startTimedMode({ fan_state: 'ON', fan_mode: 'auto' }, undefined, 'high', 30, NOW);
    expect(run).toEqual({ mode: 'high', until: NOW + 30 * 60_000, back: 'auto' });
    expect(wayBack(run)).toEqual({ capability: 'fan_mode', value: 'auto' });
  });

  it('goes back to off when the purifier was off, whatever mode it shows', () => {
    const run = startTimedMode({ fan_state: 'OFF', fan_mode: 'off' }, undefined, 'sleep', 60, NOW);
    expect(run.back).toBe('off');
    expect(wayBack(run)).toEqual({ capability: 'onoff', value: false });
  });

  it('goes back to off when the state is not known yet', () => {
    expect(startTimedMode({}, undefined, 'high', 5, NOW).back).toBe('off');
  });

  it("keeps the first one's way back when another starts during it", () => {
    const first = startTimedMode({ fan_state: 'ON', fan_mode: 'low' }, undefined, 'high', 30, NOW);
    const second = startTimedMode({ fan_state: 'ON', fan_mode: 'high' }, first, 'sleep', 10, NOW + 60_000);
    expect(second).toEqual({ mode: 'sleep', until: NOW + 11 * 60_000, back: 'low' });
  });

  it('notices a change of mode or power made elsewhere', () => {
    const run = startTimedMode({ fan_state: 'ON', fan_mode: 'auto' }, undefined, 'high', 30, NOW);
    expect(stillInMode(run, { fan_state: 'ON', fan_mode: 'high' })).toBe(true);
    expect(stillInMode(run, { fan_state: 'ON', fan_mode: 'medium' })).toBe(false);
    expect(stillInMode(run, { fan_state: 'OFF', fan_mode: 'off' })).toBe(false);
  });

  it('takes 1 to 1440 minutes, so the timer never overflows', () => {
    expect(validMinutes(1)).toBe(true);
    expect(validMinutes(1440)).toBe(true);
    for (const minutes of [0, -5, 1441, 50_000, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(validMinutes(minutes)).toBe(false);
    }
  });

  it('tries going back again a limited number of times', () => {
    let run: ReturnType<typeof afterFailure> = { mode: 'high', until: NOW, back: 'auto' };
    let kept = 0;
    while (run) {
      run = afterFailure(run);
      if (run) kept++;
    }
    expect(kept).toBe(MAX_TIMED_FAILURES - 1);
  });

  it('starts a new count for a timed mode started during the retries, and keeps its way back', () => {
    const failing = { mode: 'high', until: NOW, back: 'auto', failed: 3 };
    expect(startTimedMode({ fan_state: 'ON', fan_mode: 'high' }, failing, 'sleep', 10, NOW)).toEqual({
      mode: 'sleep',
      until: NOW + 10 * 60_000,
      back: 'auto',
    });
  });

  it('reads back only what it stored', () => {
    const run = { mode: 'high', until: NOW, back: 'auto' };
    expect(storedTimedMode(run)).toEqual(run);
    expect(storedTimedMode({ ...run, failed: 2 })).toEqual({ ...run, failed: 2 });
    expect(storedTimedMode(null)).toBeUndefined();
    expect(storedTimedMode(undefined)).toBeUndefined();
    expect(storedTimedMode({ mode: 'high', until: '1', back: 'auto' })).toBeUndefined();
  });
});
