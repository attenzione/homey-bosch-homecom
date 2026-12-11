# Bosch HomeCom Easy for Homey

A Homey app for Bosch devices from the HomeCom Easy app, through the Bosch cloud.

This is a community app. It is not made or supported by Bosch, and it uses the same
undocumented cloud interface as the HomeCom Easy app. Bosch can change that at any time.

## Develop

```sh
pnpm install
pnpm test          # unit tests, and the cloud client against a fake Bosch cloud
pnpm lint && pnpm typecheck
pnpm format        # dprint fmt: formats TypeScript, JSON, Markdown and YAML in place
pnpm format:check  # dprint check: reports unformatted files and changes nothing
pnpm build         # tsc into .homeybuild/
pnpm validate      # homey app validate --level publish
```

- `docs/cloud.md` is the Bosch cloud protocol as the app uses it, and `docs/research.md` what
  the HomeCom Easy app shows beyond it.
- `spikes/` holds the live tests the design rests on (see its README).
- `lib/bacon/` is the Bosch cloud client. It has no Homey imports, so it could be reused
  outside Homey.

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). Third-party notices are in [NOTICE](NOTICE).
