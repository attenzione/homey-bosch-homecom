- ci: check every pull request and every push to `main` the way a release needs it
  - formatting, lint, the production build, type checks, tests and Homey publish validation
  - a pull request needs a changelog fragment and a title that starts with its type
- chore: keep the changelog in fragments and release with shipitto
  - each pull request adds its own fragment, and a release folds them into `CHANGELOG.md`
  - Dependabot updates dependencies weekly, and its pull requests get their fragment written
    for them
  - GitHub groups a release's notes by label
