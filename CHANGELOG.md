# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), with each entry
carrying its type as a prefix, and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

_Incoming fragments: see [.changelog/unreleased/](.changelog/unreleased/)_

## [0.4.3] - 2026-12-22

- fix: use the blue of the HomeCom Easy icon as the brand color (#24)

## [0.4.2] - 2026-12-22

- fix: center the house in the app icon, so it no longer sits low (#23)

## [0.4.1] - 2026-12-22

- fix: bring the App Store page in line with Homey's guidelines (#22)

## [0.4.0] - 2026-12-22

- chore: update @babel/runtime (7.29.17 → 7.29.20) (#20)
- chore: update dependencies (39) (#19)
- docs: record that the Bosch cloud sends no signal for the purifier's clean-the-sensor icon (#21)
- feat: run a purifier in a mode for a while from a Flow, then put it back as it was (#18)
- feat: show the minutes left on the off and on timers on the device, with "is running" conditions (#18)
- feat: tell people when Bosch ends the sign-in, and let Flows react to a purifier going offline (#17)

## [0.3.1] - 2026-12-15

- fix: name the app Bosch HomeCom, as Bosch's own app is named once installed on a phone (#16)

## [0.3.0] - 2026-12-15

- feat: mark purifiers as left out of Homey Energy by default (#15)
- feat: show the Wi-Fi a purifier is on in its advanced settings (#14)
- fix: show the firmware version the Bosch app shows in a purifier's advanced settings (#13)
- feat: show a purifier's serial number and hardware version in its advanced settings (#13)
- feat: let a purifier show in Homey as a fan, so Homey's Schedules list it with the fans (#12)

## [0.2.1] - 2026-12-11

- build: update the shipitto setup to 1.2.1 (#11)
- docs: ask for help adding air conditioners, dehumidifiers and heat-pump water heaters (#10)

## [0.2.0] - 2026-12-11

- feat: make the Bosch sign-in steps easier to follow (#9)
- feat: add Flow cards for the purifier's switches and timers (#8)

## [0.1.0] - 2026-12-11

- feat: add the Bosch account's air purifiers as Homey devices (#7)
- chore: offer donations through GitHub Sponsors and PayPal on the app's Homey store page (#7)
- feat: sign in to the Bosch account on the app's settings page (#6)
- feat: reach Bosch HomeCom Easy devices through the Bosch cloud, with a client that has no Homey imports (#5)
- docs: map what the HomeCom Easy app shows of the Bosch cloud beyond the live test (#4)
- docs: record the live tests the app's design rests on (#3)
- ci: check every pull request and every push to `main` the way a release needs it (#2)
- chore: keep the changelog in fragments and release with shipitto (#2)
