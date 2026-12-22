- feat: run a purifier in a mode for a while from a Flow, then put it back as it was
  - "Run on [mode] for [minutes] minutes, then go back" offers the purifier's own modes, and goes
    back to the mode it was in, or off
  - changing the mode or turning the purifier off in the meantime cancels the way back; a timed
    mode outlives a restart of the app and ends once the purifier is reachable again
  - a way back that fails is tried again every minute, 10 tries in all
  - "End the timed mode now" and "A timed mode is running" come with it
- feat: show the minutes left on the off and on timers on the device, with "is running" conditions
  - the timers show among the sensor values, read-only; Flows still set them
