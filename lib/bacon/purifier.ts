/**
 * A Bosch Air purifier through the cloud, in the property terms of docs/cloud.md: pure
 * functions over what the cloud sends about one purifier:
 * the state and schedule shadows' `reported` documents, `topics/meta` (types,
 * bounds and `ro` flags), `topics/info` and the latest `topics/sensor` item.
 */

import { familyOf } from './families.js';
import { type DeviceNetwork, type PartialState, type SourceDevice, type Value, WriteError } from './types.js';

export type Doc = Record<string, unknown>;

export interface CloudPurifier {
  /** The state shadow's `reported`, merged from get and update answers. */
  reported: Doc;
  /** The schedule shadow's `reported`. */
  schedule?: Doc;
  meta?: Doc;
  info?: Doc;
  /** `topics/sensor` `items[0]`. */
  sensor?: Doc;
}

/** The cloud's four air quality steps, named excellent, moderate, poor and unhealthy; 3 and 4 are unverified (docs/cloud.md). */
const AIR_QUALITY: Record<number, string> = { 1: 'excellent', 2: 'moderate', 3: 'poor', 4: 'unhealthy' };
export const AIR_QUALITY_VALUES = ['excellent', 'moderate', 'poor', 'unhealthy', 'unknown'];

const NAMED_STEPS = ['low', 'medium', 'high'];

const rec = (
  value: unknown,
): Doc | undefined => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Doc) : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

/** `topics/meta` → `shadows` → shadow → field. */
function metaField(raw: CloudPurifier, shadow: 'state' | 'schedule', field: string): Doc | undefined {
  return rec(rec(rec(raw.meta?.shadows)?.[shadow])?.[field]);
}

function sensorField(raw: CloudPurifier, field: string): Doc | undefined {
  return rec(rec(rec(raw.meta?.topics)?.sensor)?.[field]);
}

/** The appliance type (`air_4000i`), from `topics/info` or the sensor topic. */
export function applianceType(raw: CloudPurifier, sensorDeviceType?: string): string | undefined {
  const type = rec(raw.info?.appliance)?.type;
  if (typeof type === 'string') return type;
  return sensorDeviceType;
}

/** `air_4000i` → "Air 4000i"; `air_4000i_v2` → "Air 4000i v2". */
export function modelName(type: string): string {
  return `Air ${type.replace(/^air_/, '').split('_').join(' ')}`;
}

/** The speeds `fanSpeed` takes, as `fan_mode` values: low/medium/high for 1 to 3, else numbered. */
function speedSteps(raw: CloudPurifier): string[] {
  const speed = metaField(raw, 'state', 'fanSpeed');
  const min = num(speed?.min) ?? 1;
  const max = num(speed?.max) ?? 3;
  if (min === 1 && max === 3) return [...NAMED_STEPS];
  const steps: string[] = [];
  for (let i = min; i <= max; i++) steps.push(String(i));
  return steps;
}

export function fanModesOf(raw: CloudPurifier): string[] {
  const opModes = metaField(raw, 'state', 'opMode')?.enum;
  const modes = Array.isArray(opModes) ? opModes.map(String) : ['auto', 'manual', 'silent'];
  return [
    'off',
    ...(modes.includes('auto') ? ['auto'] : []),
    ...(modes.includes('silent') ? ['sleep'] : []),
    ...(modes.includes('manual') ? speedSteps(raw) : []),
  ];
}

/** Properties in docs/cloud.md's order, each when the cloud describes the field behind it. */
const PROPERTIES: [property: string, present: (raw: CloudPurifier) => boolean][] = [
  ['fan_state', (r) => !!metaField(r, 'state', 'powerEnabled')],
  ['fan_mode', (r) => !!metaField(r, 'state', 'opMode')],
  ['pm25', (r) => !!(sensorField(r, 'pm2_5') ?? sensorField(r, 'pm2.5'))],
  ['air_quality', (r) => !!sensorField(r, 'airQuality')],
  ['filter_life', (r) => !!sensorField(r, 'filterCapacity')],
  ['reset_filter', (r) => !!metaField(r, 'state', 'filterReset')],
  ['led_enable', (r) => !!metaField(r, 'state', 'lightEnabled')],
  ['enable_display', (r) => !!metaField(r, 'state', 'displayEnabled')],
  ['child_lock', (r) => !!metaField(r, 'state', 'childLockEnabled')],
  ['off_timer', (r) => !!metaField(r, 'state', 'offTimer')],
  ['on_timer', (r) => !!metaField(r, 'state', 'onTimer')],
  ['schedule_mode', (r) => !!metaField(r, 'schedule', 'on')],
];

/**
 * The purifier as a source device, once `topics/meta` and its type are known.
 * Undefined until then, and for appliances that are not air purifiers.
 */
export function describe(serial: string, raw: CloudPurifier, sensorDeviceType?: string): SourceDevice | undefined {
  const type = applianceType(raw, sensorDeviceType);
  if (!raw.meta || type === undefined || familyOf(type) !== 'purifier') return undefined;
  const device: SourceDevice = {
    serial,
    family: 'purifier',
    ref: 'Bosch cloud',
    model: modelName(type),
    properties: PROPERTIES.filter(([, present]) => present(raw)).map(([p]) => p),
    fanModes: fanModesOf(raw),
  };
  // The Wi-Fi module's versions, which the Bosch app shows; `appliance` has the mainboard's firmware.
  const gateway = rec(raw.info?.gateway);
  if (typeof gateway?.hardwareVersion === 'string') device.hardware = gateway.hardwareVersion;
  if (typeof gateway?.firmwareVersion === 'string') device.firmware = gateway.firmwareVersion;
  const network = networkOf(raw);
  if (network) device.network = network;
  return device;
}

/** `topics/info` `network`, ready to show; undefined when it holds nothing to show. */
function networkOf(raw: CloudPurifier): DeviceNetwork | undefined {
  const info = rec(raw.info?.network);
  const network: DeviceNetwork = {};
  if (typeof info?.ssid === 'string') network.name = ssidName(info.ssid);
  if (typeof info?.signalQuality === 'string' && info.signalQuality) {
    network.signal = info.signalQuality[0]!.toUpperCase() + info.signalQuality.slice(1);
  }
  if (typeof info?.mac === 'string') network.mac = info.mac;
  return Object.keys(network).length ? network : undefined;
}

/** The cloud sends the network's name in base64; a name that isn't base64 is shown as it comes. */
export function ssidName(ssid: string): string {
  const bytes = Buffer.from(ssid, 'base64');
  if (!ssid || bytes.toString('base64') !== ssid) return ssid;
  const name = bytes.toString('utf8');
  return name.includes('�') ? ssid : name;
}

export function fanModeOf(reported: Doc, modes: readonly string[]): string | undefined {
  if (reported.powerEnabled === false) return 'off';
  if (reported.powerEnabled !== true) return undefined;
  switch (reported.opMode) {
    case 'silent':
      return 'sleep';
    case 'auto':
      return 'auto';
    case 'manual': {
      const speed = num(reported.fanSpeed);
      if (speed === undefined) return undefined;
      return modes.includes('low') ? NAMED_STEPS[speed - 1] : String(speed);
    }
    default:
      return undefined;
  }
}

/** The purifier's state in docs/cloud.md's properties; values the cloud hasn't sent are left out. */
export function decode(raw: CloudPurifier, modes: readonly string[]): PartialState {
  const { reported, schedule, sensor } = raw;
  const state: PartialState = {};
  const fanMode = fanModeOf(reported, modes);
  if (fanMode !== undefined) {
    state.fan_state = fanMode === 'off' ? 'OFF' : 'ON';
    state.fan_mode = fanMode;
  }
  if (typeof reported.lightEnabled === 'boolean') state.led_enable = reported.lightEnabled;
  if (typeof reported.displayEnabled === 'boolean') state.enable_display = reported.displayEnabled;
  if (typeof reported.childLockEnabled === 'boolean') state.child_lock = reported.childLockEnabled ? 'LOCK' : 'UNLOCK';
  if (num(reported.offTimer) !== undefined) state.off_timer = num(reported.offTimer)!;
  if (num(reported.onTimer) !== undefined) state.on_timer = num(reported.onTimer)!;
  if (typeof schedule?.on === 'boolean') state.schedule_mode = schedule.on ? 'ON' : 'OFF';
  if (sensor) {
    const pm25 = num(sensor.pm2_5) ?? num(sensor['pm2.5']);
    if (pm25 !== undefined) state.pm25 = Math.round(pm25);
    const level = num(sensor.airQuality);
    if (level !== undefined) state.air_quality = AIR_QUALITY[level] ?? 'unknown';
    const filter = num(sensor.filterCapacity);
    if (filter !== undefined) state.filter_life = Math.round(filter);
  }
  return state;
}

/** One shadow write and how it is confirmed. */
export interface CloudWrite {
  shadow: 'state' | 'schedule';
  desired: Doc;
  /** `reported`: the purifier's report must show every key; `accepted`: the shadow taking it is enough. */
  confirm: 'reported' | 'accepted';
  /** Published after the confirmation (the app does it after switching the schedule on). */
  after?: 'force_schedule';
}

const READ_ONLY = new Set(['pm25', 'air_quality', 'filter_life']);

/** The `desired` document behind a `fan_mode` (docs/cloud.md, Properties). */
function fanModeDoc(target: string, modes: readonly string[]): Doc {
  if (target === 'off') return { powerEnabled: false };
  if (target === 'sleep') return { powerEnabled: true, opMode: 'silent' };
  if (target === 'auto') return { powerEnabled: true, opMode: 'auto' };
  const named = NAMED_STEPS.indexOf(target);
  const speed = named >= 0 && modes.includes('low') ? named + 1 : Number(target);
  return { powerEnabled: true, opMode: 'manual', fanSpeed: speed };
}

export interface WriteContext {
  raw: CloudPurifier;
  device: SourceDevice;
  /** The last `fan_mode` other than off, for `fan_state: ON`. */
  lastOn?: string;
}

/**
 * The write behind a property value, or null when the purifier is already
 * there. Throws a WriteError for a refusal (docs/cloud.md, Writes).
 */
export function planWrite(property: string, value: Value, { raw, device, lastOn }: WriteContext): CloudWrite | null {
  if (!device.properties.includes(property)) {
    throw new WriteError(`${property} is not available through the Bosch cloud`);
  }
  if (READ_ONLY.has(property)) throw new WriteError(`${property} is read-only`);
  const modes = device.fanModes;
  const current = decode(raw, modes);
  let desired: Doc;

  switch (property) {
    case 'fan_mode':
      if (typeof value !== 'string' || !modes.includes(value)) {
        throw new WriteError(`fan_mode takes ${modes.join(', ')}, not ${JSON.stringify(value)}`);
      }
      if (current.fan_mode === value) return null;
      desired = fanModeDoc(value, modes);
      break;
    case 'fan_state':
      if (value === 'OFF') desired = { powerEnabled: false };
      else if (value === 'ON') desired = fanModeDoc(lastOn && modes.includes(lastOn) ? lastOn : 'auto', modes);
      else throw new WriteError(`fan_state takes "ON" or "OFF", not ${JSON.stringify(value)}`);
      if (current.fan_state === value) return null;
      break;
    case 'led_enable':
    case 'enable_display': {
      if (typeof value !== 'boolean') {
        throw new WriteError(`${property} takes true or false, not ${JSON.stringify(value)}`);
      }
      const key = property === 'led_enable' ? 'lightEnabled' : 'displayEnabled';
      if (metaField(raw, 'state', key)?.ro === true) {
        throw new WriteError(
          property === 'led_enable' && current.fan_mode === 'sleep'
            ? "the light ring can't be changed in sleep mode"
            : `${property} can't be changed right now (the purifier marks it read-only)`,
        );
      }
      desired = { [key]: value };
      break;
    }
    case 'child_lock':
      if (value !== 'LOCK' && value !== 'UNLOCK') {
        throw new WriteError(`child_lock takes "LOCK" or "UNLOCK", not ${JSON.stringify(value)}`);
      }
      desired = { childLockEnabled: value === 'LOCK' };
      break;
    case 'off_timer':
    case 'on_timer': {
      const key = property === 'off_timer' ? 'offTimer' : 'onTimer';
      const field = metaField(raw, 'state', key);
      const min = num(field?.min) ?? 0;
      const max = num(field?.max) ?? 720;
      const step = num(field?.step) ?? 60;
      if (raw.schedule?.on === true) throw new WriteError("timers can't be set while the schedule is on");
      if (typeof value !== 'number' || value < min || value > max || (value - min) % step !== 0) {
        throw new WriteError(`${property} takes ${min} to ${max} in steps of ${step}, not ${JSON.stringify(value)}`);
      }
      desired = { [key]: value };
      break;
    }
    case 'schedule_mode': {
      if (value !== 'ON' && value !== 'OFF') {
        throw new WriteError(`schedule_mode takes "ON" or "OFF", not ${JSON.stringify(value)}`);
      }
      const schedule = raw.schedule;
      if (!schedule) throw new WriteError("the schedule isn't known yet");
      if (current.schedule_mode === value) return null;
      // The app's write: the document's own fields without the schedules blob (docs/cloud.md).
      return {
        shadow: 'schedule',
        desired: { type: schedule.type, tz: schedule.tz, on: value === 'ON', idx: schedule.idx },
        confirm: 'reported',
        ...(value === 'ON' ? { after: 'force_schedule' as const } : {}),
      };
    }
    case 'reset_filter':
      if (value !== 'reset') throw new WriteError(`reset_filter takes "reset", not ${JSON.stringify(value)}`);
      return { shadow: 'state', desired: { filterReset: true }, confirm: 'accepted' };
    default:
      throw new WriteError(`${property} is not available through the Bosch cloud`);
  }

  for (const key of Object.keys(desired)) {
    if (metaField(raw, 'state', key)?.ro === true && raw.reported[key] !== desired[key]) {
      throw new WriteError(`${key} can't be changed right now (the purifier marks it read-only)`);
    }
  }
  return { shadow: 'state', desired, confirm: 'reported' };
}

/** Whether a `reported` document shows every key of a `desired` one. */
export function shows(reported: Doc | undefined, desired: Doc): boolean {
  return Object.entries(desired).every(([key, value]) => reported?.[key] === value);
}
