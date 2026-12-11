/**
 * Which kind of appliance a device is, from its `appliance.type`
 * (docs/cloud.md, Device types). A family gets a model module beside
 * purifier.ts and a Homey driver; until then its devices are left alone.
 */

export type Family = 'purifier' | 'air_conditioner';

const PREFIXES: readonly (readonly [prefix: string, family: Family])[] = [
  ['air_', 'purifier'],
  ['ac_', 'air_conditioner'],
  ['cl_', 'air_conditioner'],
  ['ae_', 'air_conditioner'],
  ['rac_', 'air_conditioner'],
];

/** The families this app has a model for. */
const SUPPORTED: ReadonlySet<Family> = new Set(['purifier']);

const NAMES: Record<Family, string> = { purifier: 'an air purifier', air_conditioner: 'an air conditioner' };

export function familyOf(type: string): Family | undefined {
  return PREFIXES.find(([prefix]) => type.startsWith(prefix))?.[1];
}

export function isSupported(type: string): boolean {
  const family = familyOf(type);
  return family !== undefined && SUPPORTED.has(family);
}

/** Why a device of this type is left alone, for the log. */
export function unsupportedReason(type: string): string {
  const family = familyOf(type);
  return family ? `${NAMES[family]}, which this app doesn't support yet` : 'not a device this app supports';
}
