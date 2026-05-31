---
created: 2026-05-31
updated: 2026-05-31
type: bug
assignee: jari
status: fixed
priority: high
epic: peculiarly-subdued-cherry
labels:
- v0.6
- blocks:production-rollout-v06
commits:
- hash: 31b48ee
  summary: restore green pnpm tsgo (89 errors → 0)
- hash: 1f7e4b9
  summary: warn on dropped corrupt rows; fix indentation
closed: 2026-05-31
---

# Fix pnpm tsgo regression blocking v0.6 rollout

## Description

Several v0.6 merges left the TypeScript strict typecheck (`pnpm tsgo`) red while runtime tests still pass. The compat-audit document states that a red `tsgo` invalidates its static-analysis conclusions, so this blocks live verification and the production rollout.

## Symptoms

`pnpm tsgo` fails with 13 errors across three files:

- `src/standalone-embedding.ts` — 8 errors
  - `Property 'data'/'embedding'/'embeddings' does not exist on type '{}'` — `fetch().json()` now returns `unknown` / empty object; need typed response interfaces or assertions
  - `Cannot find name 'HeadersInit'` — DOM lib not in tsconfig
- `src/migration-service.test.ts` — 3 errors
  - `Property 'session' is missing in type ... but required in type 'ImportSegment'` — test fixtures predate the schema field addition
  - `Parameter 'seg' implicitly has an 'any' type` (line 48)
- `src/memory-manager.ts` — 2 errors (recent regression from compaction-safety merge)
  - `'r.memory' is possibly 'null'` (line 460)
  - `Type '{ memory: Memory | null; ... }[]' is not assignable to type 'SearchResult[]'` (line 465)

Runtime `pnpm test` is green (24 files, 850 tests).

## Scope

- [ ] Fix `src/standalone-embedding.ts` response typing (typed interface or zod parse for fetch JSON; add DOM lib or replace `HeadersInit` with a local type)
- [ ] Fix `src/migration-service.test.ts` fixtures to include required `session` field; type the seg parameter
- [ ] Fix `src/memory-manager.ts` null narrowing on search results
- [ ] `pnpm tsgo` exits 0
- [ ] `pnpm test` still passes
- [ ] `pnpm build` succeeds

## Constraints

- **No runtime behavior change.** This is a typing/strictness fix. If a fix appears to require a behavior change (e.g. filtering nulls from search results that previously included them), surface it for review rather than silently changing semantics.
- Do not weaken `tsconfig` strictness to make errors go away.
- Prefer narrow, local type definitions over global lib changes; `HeadersInit` can be replaced by `Record<string, string>` if the codebase doesn't otherwise need DOM types.

## Why this is a blocker

- compat-audit's Phase A requires green `pnpm tsgo`
- `production-rollout-v06` cannot proceed safely without verified static analysis
- New v0.6 work risks compounding the regression

## Dependencies

- Blocks: production-rollout-v06
