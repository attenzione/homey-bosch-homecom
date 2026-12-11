import { describe, expect, it } from 'vitest';

import { familyOf, isSupported, unsupportedReason } from '#lib/bacon/families.js';

describe('device families', () => {
  it('reads the family from the appliance type prefix', () => {
    expect(familyOf('air_4000i')).toBe('purifier');
    expect(familyOf('air_6001i_v2')).toBe('purifier');
    for (const type of ['ac_186i3', 'cl_7000i', 'ae_700', 'rac_midea_unknown_v2']) {
      expect(familyOf(type)).toBe('air_conditioner');
    }
    expect(familyOf('dhw_heatpump')).toBeUndefined();
  });

  it('supports air purifiers only, for now', () => {
    expect(isSupported('air_2000i')).toBe(true);
    expect(isSupported('cl_7100i')).toBe(false);
    expect(isSupported('dhw_heatpump')).toBe(false);
    expect(unsupportedReason('cl_7100i')).toBe("an air conditioner, which this app doesn't support yet");
    expect(unsupportedReason('dhw_heatpump')).toBe('not a device this app supports');
  });
});
