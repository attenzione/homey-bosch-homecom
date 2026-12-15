import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  capabilitiesFor,
  capabilityValues,
  DEFAULT_MODES,
  DEVICE_CLASSES,
  deviceClassFor,
  modeValues,
  propertyWrite,
  PURIFIER_CAPABILITIES,
  SWITCH_CARDS,
} from '#lib/homey/purifier-map.js';

import { describe as describeDevice } from '#lib/bacon/purifier.js';
import { SAMPLE_CLOUD_SERIAL, samplePurifier } from './fake-cloud.js';

const sample = describeDevice(SAMPLE_CLOUD_SERIAL, samplePurifier())!;

describe('purifier capabilities', () => {
  it('gives the Air 4000i every capability, in display order', () => {
    expect(capabilitiesFor(sample.properties)).toEqual([
      'onoff',
      'fan_mode',
      'measure_pm25',
      'level_aqi',
      'measure_hepa_filter',
      'level_hepa_filter',
      'button.reset_filter',
      'homecom_light_ring',
      'homecom_display',
      'homecom_child_lock',
      'homecom_schedule',
      'homecom_off_timer',
      'homecom_on_timer',
    ]);
    expect(capabilitiesFor(sample.properties)).toEqual(PURIFIER_CAPABILITIES);
  });

  it('leaves out what a model lacks', () => {
    expect(capabilitiesFor(['fan_state', 'fan_mode', 'pm25'])).toEqual(['onoff', 'fan_mode', 'measure_pm25']);
  });

  it('has a capability and all five Flow cards for each switch', () => {
    const flow = JSON.parse(readFileSync('drivers/purifier/driver.flow.compose.json', 'utf8')) as Record<
      string,
      { id: string; $filter?: string }[]
    >;
    const cards = new Map(Object.values(flow).flat().map((c) => [c.id, c.$filter]));
    for (const name of SWITCH_CARDS) {
      expect(PURIFIER_CAPABILITIES).toContain(`homecom_${name}`);
      for (
        const id of [`${name}_turned_on`, `${name}_turned_off`, `${name}_is_on`, `turn_${name}_on`, `turn_${name}_off`]
      ) {
        expect(cards.get(id), id).toBe(`capabilities=homecom_${name}`);
      }
    }
  });

  it('defaults to the fan_mode values in the driver manifest', () => {
    const manifest = JSON.parse(readFileSync('drivers/purifier/driver.compose.json', 'utf8')) as {
      capabilitiesOptions: { fan_mode: { values: { id: string }[] } };
    };
    expect(manifest.capabilitiesOptions.fan_mode.values.map((v) => v.id)).toEqual(DEFAULT_MODES);
  });

  it('lists the modes without off, matching the driver manifest for three speeds', () => {
    expect(modeValues(sample.fanModes)).toEqual(['auto', 'sleep', 'low', 'medium', 'high']);
    expect(modeValues(sample.fanModes)).toEqual(DEFAULT_MODES);
    expect(modeValues(['off', 'auto', 'sleep', '1', '2', '3', '4'])).toEqual(['auto', 'sleep', '1', '2', '3', '4']);
  });
});

describe('reading', () => {
  it('maps every property', () => {
    expect(capabilityValues({
      fan_state: 'ON',
      fan_mode: 'sleep',
      pm25: 8,
      air_quality: 'excellent',
      filter_life: 93,
      led_enable: false,
      enable_display: true,
      child_lock: 'LOCK',
      schedule_mode: 'OFF',
      off_timer: 60,
      on_timer: 0,
    })).toEqual([
      ['onoff', true],
      ['fan_mode', 'sleep'],
      ['measure_pm25', 8],
      ['level_aqi', 'good'],
      ['measure_hepa_filter', 93],
      ['level_hepa_filter', 'ok'],
      ['homecom_light_ring', false],
      ['homecom_display', true],
      ['homecom_child_lock', true],
      ['homecom_schedule', false],
      ['homecom_off_timer', 60],
      ['homecom_on_timer', 0],
    ]);
  });

  it('turns off with onoff and keeps the mode', () => {
    expect(capabilityValues({ fan_state: 'OFF', fan_mode: 'off' })).toEqual([['onoff', false]]);
  });

  it('places each air quality step on Homey’s scale, unknown as no value', () => {
    const level = (air_quality: string) => capabilityValues({ air_quality })[0]?.[1];
    expect(level('excellent')).toBe('good');
    expect(level('moderate')).toBe('moderate');
    expect(level('poor')).toBe('poor');
    expect(level('unhealthy')).toBe('very_poor');
    expect(level('unknown')).toBeNull();
  });

  it('gives the filter a level: warning below 30 %, critical below 10 %', () => {
    const level = (filter_life: number) => new Map(capabilityValues({ filter_life })).get('level_hepa_filter');
    expect(level(100)).toBe('ok');
    expect(level(30)).toBe('ok');
    expect(level(29)).toBe('warning');
    expect(level(10)).toBe('warning');
    expect(level(9)).toBe('critical');
    expect(level(0)).toBe('critical');
    expect(new Map(capabilityValues({ filter_life: 42 })).get('measure_hepa_filter')).toBe(42);
  });

  it('ignores properties it has no capability for', () => {
    expect(capabilityValues({ temperature: 21 })).toEqual([]);
  });
});

describe('writing', () => {
  it('maps every writable capability back', () => {
    expect(propertyWrite('onoff', true)).toEqual({ property: 'fan_state', value: 'ON' });
    expect(propertyWrite('onoff', false)).toEqual({ property: 'fan_state', value: 'OFF' });
    expect(propertyWrite('fan_mode', 'medium')).toEqual({ property: 'fan_mode', value: 'medium' });
    expect(propertyWrite('button.reset_filter', true)).toEqual({ property: 'reset_filter', value: 'reset' });
    expect(propertyWrite('homecom_light_ring', true)).toEqual({ property: 'led_enable', value: true });
    expect(propertyWrite('homecom_display', false)).toEqual({ property: 'enable_display', value: false });
    expect(propertyWrite('homecom_child_lock', true)).toEqual({ property: 'child_lock', value: 'LOCK' });
    expect(propertyWrite('homecom_child_lock', false)).toEqual({ property: 'child_lock', value: 'UNLOCK' });
    expect(propertyWrite('homecom_schedule', true)).toEqual({ property: 'schedule_mode', value: 'ON' });
    expect(propertyWrite('homecom_off_timer', 120)).toEqual({ property: 'off_timer', value: 120 });
    expect(propertyWrite('homecom_on_timer', 60)).toEqual({ property: 'on_timer', value: 60 });
  });

  it('has no write for sensors', () => {
    for (const capability of ['measure_pm25', 'level_aqi', 'measure_hepa_filter', 'level_hepa_filter']) {
      expect(propertyWrite(capability, 1)).toBeUndefined();
    }
  });
});

describe('device class', () => {
  it('takes the setting when it is one the setting offers', () => {
    expect(deviceClassFor('fan')).toBe('fan');
    expect(deviceClassFor('airpurifier')).toBe('airpurifier');
  });

  it('keeps the air purifier class without a valid setting', () => {
    for (const setting of [undefined, null, '', 'light', 1]) expect(deviceClassFor(setting)).toBe('airpurifier');
  });

  it('offers the classes in the setting, the driver class by default', () => {
    const manifest = JSON.parse(readFileSync('drivers/purifier/driver.compose.json', 'utf8')) as { class: string };
    interface Setting {
      id?: string;
      value?: string;
      values?: { id: string }[];
      children?: Setting[];
    }
    const settings = JSON.parse(readFileSync('drivers/purifier/driver.settings.compose.json', 'utf8')) as Setting[];
    const flat = settings.flatMap((s) => s.children ?? [s]);
    const setting = flat.find((s) => s.id === 'device_class')!;
    expect(setting.values?.map((v) => v.id)).toEqual(DEVICE_CLASSES);
    expect(setting.value).toBe(manifest.class);
    expect(DEVICE_CLASSES[0]).toBe(manifest.class);
  });
});
