---
title: Testing
summary: What the unit tests and the real-host test cover, how to move to a new OpenClaw version, and how to release.
read_when:
  - You are changing how the plugin talks to OpenClaw
  - You are updating the pinned OpenClaw version
---

# Testing

| Command | What it covers |
|---|---|
| `pnpm check` | Formatting, types against the pinned OpenClaw, lint |
| `pnpm test` | Unit tests (`src/**/*.test.ts`), with the host replaced by small stand-ins |
| `pnpm test:host [version]` | The packed plugin in a real OpenClaw |

## The real-host test

`tests/host/run.mjs` packs the plugin, installs it into an OpenClaw home in a temporary directory, starts the gateway and talks to the agent. It covers what unit tests cannot: that the host accepts and actually uses what the plugin registers. A host that does not like the context engine, for example, only logs a line and carries on without memory.

It goes through installation, an upgrade from a 0.5.5 database, recall, the tools, auto-capture, an embedding outage, scheduled consolidation and `/memory-status`. The model provider is a local stub (`stub-server.mjs`), so no keys or network are needed.

Without an argument it uses the OpenClaw in `node_modules`. With one, such as `pnpm test:host 2026.10.5`, it installs that version from npm. Run `pnpm build` first. `KEEP=1` leaves the temporary directory behind.

## Moving to a new OpenClaw

1. Set `devDependencies.openclaw` and `openclaw.build.openclawVersion` to the new version, and run `pnpm install`.
2. Run `pnpm check`. `src/openclaw-sdk.d.ts` declares the SDK entry points that ship without types; compare it with the host's documentation if embeddings or credentials changed.
3. Run `pnpm test:host`, and again with the oldest version in `peerDependencies`. Look for deprecation warnings about `formative-memory` in the output with `KEEP=1`.
4. Raise `peerDependencies.openclaw` and `openclaw.compat.pluginApi` only when the plugin needs something older hosts lack, together with the version in `.github/workflows/ci.yml`.

## Releasing

1. Set the version with `pnpm version <x.y.z> --no-git-tag-version` and put the date in `CHANGELOG.md`.
2. Commit, push, and wait for CI on main.
3. Push the tag `v<x.y.z>`. `.github/workflows/release.yml` checks everything again, publishes to npm and creates the GitHub release.
