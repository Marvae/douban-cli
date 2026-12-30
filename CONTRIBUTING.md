# Contributing to douban-cli

Ideas and bug reports are welcome. [Open an issue](https://github.com/Marvae/douban-cli/issues/new) and describe what you wanted to do and what got in the way. For bugs, include the steps to reproduce, expected and actual results, OS, Node.js version, and CLI version.

Never share cookies, login files, or private records in issues, pull requests, or test fixtures.

## Pull requests

Small fixes and documentation changes can go straight to a PR. Please discuss new commands, changes to defaults, or new dependencies in an issue first.

- Keep each PR focused. Explain what changed and how you verified it.
- For code changes, use Node.js 22.13+, run `npm ci`, `npm run verify`, and `git diff --check`. Mock network and browser access. Never test writes against a real account.
- Update help and [docs](docs/) when behavior changes. For documentation-only changes, check the links and instructions.

## Live checks

`npm run verify` stays offline. To check a public endpoint from your own machine, pick **one** group:

```sh
npm run test:live -- --help     # List groups and commands without making requests
npm run test:live               # Weekly TV chart, book chart and movie search
npm run test:live -- movie      # Movie details, ratings and title matching
```

Other groups: `book`, `isbn`, `charts`, `releases`, `social`, `reading`, `calendar` (includes TVmaze), and `collection <public-user-id>` (public movies and books only).

Each run uses an empty CLI home and makes at most five anonymous GETs, at least 20 seconds apart. The ISBN redirect counts as a request. Do not run groups in a loop or in parallel. If Douban asks for verification or rate-limits you, stop and try another time.
