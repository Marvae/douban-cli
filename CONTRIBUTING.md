# Contributing to douban-cli

Ideas and bug reports are welcome. [Open an issue](https://github.com/Marvae/douban-cli/issues/new) and describe what you wanted to do and what got in the way. For bugs, include the steps to reproduce, expected and actual results, OS, Node.js version, and CLI version.

Never share cookies, login files, or private records in issues, pull requests, or test fixtures.

## Pull requests

Small fixes and documentation changes can go straight to a PR. Please discuss new commands, changes to defaults, or new dependencies in an issue first.

- Keep each PR focused. Explain what changed and how you verified it.
- For code changes, use Node.js 22.13+, run `npm ci`, `npm run verify`, and `git diff --check`. Mock network and browser access. Never test writes against a real account.
- Update help and [docs](docs/) when behavior changes. For documentation-only changes, check the links and instructions.

`npm run verify` is offline. `npm run test:live` separately checks three anonymous reads against Douban. It runs weekly, not on PRs. If Douban asks for verification or rate-limits the runner, stop rather than retry.
