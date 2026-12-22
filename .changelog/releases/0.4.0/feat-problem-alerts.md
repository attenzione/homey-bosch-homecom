- feat: tell people when Bosch ends the sign-in, and let Flows react to a purifier going offline
  - a notification on Homey's timeline and the app's "The Bosch sign-in ended" trigger, when a
    token refresh is refused; signing out on the settings page starts neither
  - "went offline" and "came back online" triggers and an "is online" condition for each
    purifier, from the purifier's own online flag, so a dropped link to the cloud fires nothing
  - the cloud client reports that flag apart from availability, and tells an expired login
    from a sign-out
