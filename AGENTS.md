# douban-cli

Node.js 22.13+, TypeScript ESM, Commander. Edit `src/`, not the generated `dist/`.

## Where changes belong

- `src/index.ts` registers commands. `commands/` validates input and coordinates calls; `ui/` renders terminal output. Keep JSON shapes, stdout/stderr and exit codes stable for scripts.
- `api/` fetches and validates data. Prefer `m.douban.com/rexxar` JSON; parse HTML only for missing data. Never report a parse failure, challenge or rate limit as an empty result. Keep earlier results and report partial reads.
- `auth/` owns login and sessions; `storage/` owns local files. Public reads stay anonymous unless the command explicitly supplies a session. Never overwrite a complete backup with partial results.
- Route record changes through `api/record.ts`. Confirm title and link targets in a terminal before writing. Preserve unrelated fields and existing visibility, default new records to private, never post `share-shuo`, and verify by reading back. No write retries except one `ck` refresh.

## Maintenance

- Share logic when callers have the same contract, not just similar code. Keep movie and book differences explicit. Prefer removing a redundant conversion or branch over adding a wrapper.
- Verify every change. Keep a regression test only for a likely or costly failure that existing tests would miss. Test shared behavior once. Use one-off checks for routine mappings, wording and layout.
- Keep personal data, credentials and local reports out of the repository.
- Write code comments in English and CLI text in Chinese. Update `--help` and `docs/` for behavior changes, and `skills/douban-cli/SKILL.md` when command discovery or permissions change.

## Testing

Mock network and browser access. Live checks are anonymous and read-only: list groups with `npm run test:live -- --help` and run just one. Never use real writes to test the CLI.

For the separate user-facing account workflow, see [Agent usage](docs/scripting.md#在对话中确认标记) and the [Skill](skills/douban-cli/SKILL.md).

Before committing: `npm run verify` and `git diff --check`. For packaging or Skill changes, also run `npm pack --dry-run --ignore-scripts` and review the file list.
