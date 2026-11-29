# AGENTS.md

## Testing

- After a change, run `npx vitest run --since-last-run` to test only what the change affects (experimental in Vitest 5.1; `vitest run --changed <ref>` does the same against a Git ref).
- Before you finish, run the whole suite once with `npm test`.
