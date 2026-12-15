/**
 * An air purifier's properties (docs/cloud.md, Properties) as Homey
 * capabilities, both ways. Pure: the device (drivers/purifier/device.ts)
 * applies the results.
 */

import type { PartialState, Value } from '#lib/bacon/types.js';

/** Homey's `level_aqi` for the cloud's four air quality steps (docs/cloud.md, Properties). */
const AQI: Record<string, string> = {
  excellent: 'good',
  moderate: 'moderate',
  poor: 'poor',
  unhealthy: 'very_poor',
};

/**
 * Homey's `level_hepa_filter` for the filter life: a warning below 30 % and
 * critical below 10 %, ahead of the 0 % at which Bosch says to replace the
 * filter. The cloud has no level of its own.
 */
const FILTER_WARNING_BELOW = 30;
const FILTER_CRITICAL_BELOW = 10;

function filterLevel(life: Value): string | undefined {
  if (typeof life !== 'number') return undefined;
  if (life < FILTER_CRITICAL_BELOW) return 'critical';
  return life < FILTER_WARNING_BELOW ? 'warning' : 'ok';
}

interface Binding {
  property: string;
  capability: string;
  /** The capability value for a property value; undefined leaves the capability as it is. */
  read(value: Value): unknown;
  /** The property value to write for a capability value; absent when the capability is read-only. */
  write?(value: unknown): Value;
}

const bool = (value: unknown): boolean => value === true;

const BINDINGS: readonly Binding[] = [
  {
    property: 'fan_state',
    capability: 'onoff',
    read: (v) => v === 'ON',
    write: (v) => (bool(v) ? 'ON' : 'OFF'),
  },
  {
    property: 'fan_mode',
    capability: 'fan_mode',
    // Off is `onoff`; the mode keeps showing what the purifier resumes with.
    read: (v) => (v === 'off' ? undefined : v),
    write: (v) => String(v),
  },
  { property: 'pm25', capability: 'measure_pm25', read: (v) => v },
  { property: 'air_quality', capability: 'level_aqi', read: (v) => AQI[String(v)] ?? null },
  { property: 'filter_life', capability: 'measure_hepa_filter', read: (v) => v },
  { property: 'filter_life', capability: 'level_hepa_filter', read: filterLevel },
  {
    property: 'reset_filter',
    capability: 'button.reset_filter',
    read: () => undefined,
    write: () => 'reset',
  },
  { property: 'led_enable', capability: 'homecom_light_ring', read: (v) => v === true, write: bool },
  { property: 'enable_display', capability: 'homecom_display', read: (v) => v === true, write: bool },
  {
    property: 'child_lock',
    capability: 'homecom_child_lock',
    read: (v) => v === 'LOCK',
    write: (v) => (bool(v) ? 'LOCK' : 'UNLOCK'),
  },
  {
    property: 'schedule_mode',
    capability: 'homecom_schedule',
    read: (v) => v === 'ON',
    write: (v) => (bool(v) ? 'ON' : 'OFF'),
  },
  { property: 'off_timer', capability: 'homecom_off_timer', read: (v) => v, write: (v) => Number(v) },
  { property: 'on_timer', capability: 'homecom_on_timer', read: (v) => v, write: (v) => Number(v) },
];

/** A property can feed more than one capability: the filter life gives both its percentage and its level. */
const BY_PROPERTY = new Map<string, Binding[]>();
for (const binding of BINDINGS) {
  BY_PROPERTY.set(binding.property, [...(BY_PROPERTY.get(binding.property) ?? []), binding]);
}
const BY_CAPABILITY = new Map(BINDINGS.map((b) => [b.capability, b]));

/** Every capability this mapping can produce, in display order. */
export const PURIFIER_CAPABILITIES: readonly string[] = BINDINGS.map((b) => b.capability);

/**
 * The switches with their own Flow cards (drivers/purifier/driver.flow.compose.json):
 * `<name>_turned_on`, `<name>_turned_off`, `<name>_is_on`, `turn_<name>_on` and
 * `turn_<name>_off`, for the capability `homecom_<name>`.
 */
export const SWITCH_CARDS: readonly string[] = ['light_ring', 'display', 'child_lock', 'schedule'];

/** The capabilities for the properties a purifier has, in display order. */
export function capabilitiesFor(properties: readonly string[]): string[] {
  return BINDINGS.filter((b) => properties.includes(b.property)).map((b) => b.capability);
}

/** The capability values for changed properties; a null value clears the capability. */
export function capabilityValues(state: PartialState): [capability: string, value: unknown][] {
  const values: [string, unknown][] = [];
  for (const [property, value] of Object.entries(state)) {
    for (const binding of BY_PROPERTY.get(property) ?? []) {
      const read = binding.read(value);
      if (read !== undefined) values.push([binding.capability, read]);
    }
  }
  return values;
}

/** The property write behind a capability value; undefined for a read-only capability. */
export function propertyWrite(capability: string, value: unknown): { property: string; value: Value } | undefined {
  const binding = BY_CAPABILITY.get(capability);
  if (!binding?.write) return undefined;
  return { property: binding.property, value: binding.write(value) };
}

/** The `fan_mode` values: the purifier's fan modes without off, which is `onoff`. */
export function modeValues(fanModes: readonly string[]): string[] {
  return fanModes.filter((mode) => mode !== 'off');
}

/**
 * The device classes the "Device class" setting offers
 * (drivers/purifier/driver.settings.compose.json), the driver's own first.
 * Homey's Schedules group fans, not air purifiers.
 */
export const DEVICE_CLASSES: readonly string[] = ['airpurifier', 'fan'];

/** The device class for the setting's value; a device paired before the setting existed has none. */
export function deviceClassFor(setting: unknown): string {
  return typeof setting === 'string' && DEVICE_CLASSES.includes(setting) ? setting : DEVICE_CLASSES[0]!;
}

/** The modes `fan_mode` lists in the driver's capabilitiesOptions (drivers/purifier/driver.compose.json). */
export const DEFAULT_MODES: readonly string[] = ['auto', 'sleep', 'low', 'medium', 'high'];
