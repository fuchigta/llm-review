# AGENTS.md

## Testing

- After a change, run `pnpm vitest run --since-last-run` to test only what the change affects (experimental in Vitest 5.1; `pnpm vitest run --changed <ref>` does the same against a Git ref). Pass flags without `--`: pnpm forwards a literal `--`, after which vitest silently ignores the flags.
- Before you finish, run the whole suite once with `pnpm test`.
