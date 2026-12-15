import { describe, expect, it } from 'vitest';

import {
  type CloudPurifier,
  decode,
  describe as describeDevice,
  type Doc,
  planWrite,
  ssidName,
} from '#lib/bacon/purifier.js';
import { WriteError } from '#lib/bacon/types.js';
import { SAMPLE_CLOUD_SERIAL, samplePurifier } from './fake-cloud.js';

const MODES = ['off', 'auto', 'sleep', 'low', 'medium', 'high'];

function raw(reported: Doc = {}, extra: Partial<CloudPurifier> = {}): CloudPurifier {
  const p = samplePurifier();
  const { schedules: _blob, ...schedule } = p.schedule;
  return { reported: { ...p.reported, ...reported }, schedule, meta: p.meta, info: p.info, sensor: p.sensor, ...extra };
}

const device = describeDevice(SAMPLE_CLOUD_SERIAL, raw())!;

describe('cloud description', () => {
  it('describes the Air 4000i from meta and info', () => {
    expect(device).toEqual({
      serial: SAMPLE_CLOUD_SERIAL,
      family: 'purifier',
      ref: 'Bosch cloud',
      model: 'Air 4000i',
      hardware: 'G10-3',
      firmware: '1.0.1',
      network: { name: 'Home', signal: 'Excellent', mac: '00:00:00:00:00:00' },
      properties: [
        'fan_state',
        'fan_mode',
        'pm25',
        'air_quality',
        'filter_life',
        'reset_filter',
        'led_enable',
        'enable_display',
        'child_lock',
        'off_timer',
        'on_timer',
        'schedule_mode',
      ],
      fanModes: MODES,
    });
  });

  it('waits for meta, and skips appliances that are not air purifiers', () => {
    expect(describeDevice('X', { reported: {}, info: raw().info })).toBeUndefined();
    expect(describeDevice('X', raw({}, { info: { appliance: { type: 'boiler_x' } } }))).toBeUndefined();
    expect(describeDevice('X', raw({}, { info: undefined }), 'air_6000i_v2')?.model).toBe('Air 6000i v2');
  });

  it('leaves the network out when the cloud sends none', () => {
    const { network: _network, ...info } = raw().info!;
    expect(describeDevice('X', raw({}, { info }))?.network).toBeUndefined();
    expect(describeDevice('X', raw({}, { info: { ...info, network: {} } }))?.network).toBeUndefined();
  });

  it('decodes the network name from base64, and keeps one that is not base64', () => {
    expect(ssidName('SG9tZQ==')).toBe('Home');
    expect(ssidName('8J+PoCBXaS1GaQ==')).toBe('🏠 Wi-Fi');
    expect(ssidName('My Wi-Fi')).toBe('My Wi-Fi');
    expect(ssidName('')).toBe('');
  });
});

describe('cloud state', () => {
  it('decodes the captured documents', () => {
    expect(decode(raw(), MODES)).toEqual({
      fan_state: 'ON',
      fan_mode: 'auto',
      led_enable: true,
      enable_display: true,
      child_lock: 'UNLOCK',
      off_timer: 0,
      on_timer: 0,
      schedule_mode: 'OFF',
      pm25: 8,
      air_quality: 'excellent',
      filter_life: 93,
    });
  });

  it.each([
    [{ powerEnabled: false, opMode: 'silent' }, 'off'],
    [{ opMode: 'silent' }, 'sleep'],
    [{ opMode: 'manual', fanSpeed: 1 }, 'low'],
    [{ opMode: 'manual', fanSpeed: 2 }, 'medium'],
    [{ opMode: 'manual', fanSpeed: 3 }, 'high'],
    [{ opMode: 'auto', fanSpeed: 2 }, 'auto'],
  ])('reported %j is fan_mode %s', (reported, mode) => {
    expect(decode(raw(reported), MODES).fan_mode).toBe(mode);
  });

  it('maps the four air quality steps and reads the older pm2.5 key', () => {
    const state = decode(raw({}, { sensor: { airQuality: 2, 'pm2.5': 15 } }), MODES);
    expect(state).toMatchObject({ air_quality: 'moderate', pm25: 15 });
    expect(decode(raw({}, { sensor: { airQuality: 9 } }), MODES).air_quality).toBe('unknown');
  });
});

describe('cloud writes', () => {
  const plan = (property: string, value: string | number | boolean, r = raw(), lastOn?: string) =>
    planWrite(property, value, { raw: r, device, ...(lastOn ? { lastOn } : {}) });
  const SILENT_META = (() => {
    const r = raw({ opMode: 'silent', lightEnabled: false });
    ((r.meta!.shadows as Doc).state as Record<string, Doc>).lightEnabled = { type: 'boolean', ro: true };
    return r;
  })();

  it('writes fan_mode as docs/cloud.md says', () => {
    expect(plan('fan_mode', 'off')?.desired).toEqual({ powerEnabled: false });
    expect(plan('fan_mode', 'sleep')?.desired).toEqual({ powerEnabled: true, opMode: 'silent' });
    expect(plan('fan_mode', 'medium')?.desired).toEqual({ powerEnabled: true, opMode: 'manual', fanSpeed: 2 });
    expect(plan('fan_mode', 'auto', raw({ powerEnabled: false }))?.desired).toEqual({
      powerEnabled: true,
      opMode: 'auto',
    });
    expect(plan('fan_mode', 'auto')).toBeNull();
    expect(plan('fan_state', 'ON', raw({ powerEnabled: false }), 'sleep')?.desired).toEqual({
      powerEnabled: true,
      opMode: 'silent',
    });
  });

  it('writes the switches and timers', () => {
    expect(plan('led_enable', false)?.desired).toEqual({ lightEnabled: false });
    expect(plan('enable_display', false)?.desired).toEqual({ displayEnabled: false });
    expect(plan('child_lock', 'LOCK')?.desired).toEqual({ childLockEnabled: true });
    expect(plan('off_timer', 120)?.desired).toEqual({ offTimer: 120 });
    expect(plan('reset_filter', 'reset')).toEqual({
      shadow: 'state',
      desired: { filterReset: true },
      confirm: 'accepted',
    });
  });

  it('switches the schedule the way the app does', () => {
    expect(plan('schedule_mode', 'ON')).toEqual({
      shadow: 'schedule',
      desired: { type: 'remote', tz: 'Europe/Berlin', on: true, idx: 0 },
      confirm: 'reported',
      after: 'force_schedule',
    });
    expect(plan('schedule_mode', 'OFF')).toBeNull();
  });

  it('refuses what the purifier or the app would not take', () => {
    const refused = (fn: () => unknown) => expect(fn).toThrow(WriteError);
    expect(() => plan('led_enable', true, SILENT_META)).toThrow("the light ring can't be changed in sleep mode");
    expect(() => plan('off_timer', 60, raw({}, { schedule: { ...raw().schedule, on: true } }))).toThrow(
      "timers can't be set while the schedule is on",
    );
    expect(() => plan('off_timer', 90)).toThrow('off_timer takes 0 to 720 in steps of 60, not 90');
    refused(() => plan('pm25', 3));
    refused(() => plan('fan_mode', 'turbo'));
    refused(() => plan('child_lock', true));
  });
});
