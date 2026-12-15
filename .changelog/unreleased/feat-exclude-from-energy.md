- feat: mark purifiers as left out of Homey Energy by default
  - the driver sets `energy.excludedByDefault`, which Homey reads from v13.6.0
  - it shows only where Homey gives the purifier the "Exclude from Energy" setting, which it
    does not do today for a device without a power meter
