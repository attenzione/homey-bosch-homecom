- feat: add Flow cards for the purifier's switches and timers
  - the light ring, display, child lock and schedule each get a turned on and turned off
    trigger, an is on condition, and turn on and turn off actions
  - the triggers fire for changes made in Homey, on the purifier or in the Bosch app
  - "turn off after" and "turn on after" set the timers in hours, and 0 cancels one
  - the timers leave the device screen and are set from Flows only
