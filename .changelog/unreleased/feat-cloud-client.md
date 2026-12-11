- feat: reach Bosch HomeCom Easy devices through the Bosch cloud, with a client that has no
  Homey imports
  - signs in with SingleKey ID and PKCE, refreshes the token before it runs out, and saves each
    rotated refresh token at once
  - keeps one MQTT connection to the cloud's broker, opening a new one with each new token
  - replaces a client id the broker refuses with one it accepts
  - decodes an air purifier's shadows, field descriptions and sensor readings into properties
  - writes a change and resolves once the purifier reports it, sending it once more after 5 s
  - leaves air conditioners and other device families alone, naming them in the log
  - tested against a fake Bosch cloud and a local MQTT broker
