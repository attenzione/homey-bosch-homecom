- feat: mark purifiers as left out of Homey Energy by default
  - the driver sets `energy.excludedByDefault`, which Homey reads from v13.6.0
  - Homey shows the "Exclude from Energy" setting once the purifier's power usage is filled
    in and the app restarts; a purifier that already has the setting keeps its value
