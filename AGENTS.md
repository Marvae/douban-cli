# douban-cli

- Prefer `m.douban.com/rexxar` JSON. Parse HTML only for missing data. Keep book and movie logic separate until their contracts match.
- Treat upstream data as untrusted. Distinguish real emptiness from parse failures, challenges and throttling. Preserve earlier results on later failure and report gaps without breaking existing JSON shapes.
- Keep public reads anonymous unless the command explicitly needs a session. Require terminal confirmation for writes by title. Never change unrelated fields, post `share-shuo` or retry writes beyond one `ck` refresh.
- Use English for code comments and Chinese for CLI output. Document behavior changes in `--help` and `docs/`.

## Testing

- Verify every change. Keep a permanent test only for a likely or costly regression that existing tests would miss. Use one-off checks for routine field mappings, wording and layout.
- Test shared behavior once, where a failure is easiest to catch. Prefer extending an existing case over duplicating it across commands. Remove redundant checks when touching a suite.
- Mock network and browser access in tests. Limit live checks to a few public reads spaced seconds apart; never write to Douban.

Before committing: `npm run verify` and `git diff --check`. Packaging or skill changes: `npm pack --dry-run --ignore-scripts`.
