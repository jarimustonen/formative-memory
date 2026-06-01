---
created: 2026-05-27
updated: 2026-05-28
type: chore
assignee: jari
status: done
priority: normal
epic: peculiarly-subdued-cherry
labels: [v0.6]
commits:
- hash: 5398aeb
  summary: analyze v2026.5.23-v2026.5.26 plugin impact in homebase tracker
- hash: b48f5a8
  summary: apply llm-review accuracy fixes to v2026.5.23-v2026.5.26 notes
closed: 2026-05-28
---

# Refresh OpenClaw release tracker (v2026.5.23–v2026.5.26)

## Description

The OpenClaw release-impact tracker in homebase/dev-support/formative-memory/openclaw/openclaw-releases/ currently ends at v2026.5.22. Four stable releases have shipped since (v2026.5.23 through v2026.5.26). Bring the tracker up to date.

## Scope

- [ ] Analyze v2026.5.23 plugin-sdk diff and write release note (focus: test stabilization, embedding worker safety fix #85348)
- [ ] Analyze v2026.5.24 (mostly tests/release prep)
- [ ] Analyze v2026.5.25 (mostly tests/release prep)
- [ ] Analyze v2026.5.26 stable (shared coercion helpers #86419, plugin command LLM auth fix b9f6abf5e)
- [ ] Update README.md table in openclaw-releases/ with new entries
- [ ] Reset the 'Tulossa olevat' section to the current beta/alpha frontier
- [ ] Add any new high-priority follow-up items to the Avoimet toimenpiteet section

## Comments

- This is a homebase (private repo) edit, not formative-memory.
- Can be done at any point in the v0.6 cycle; no dependencies.

## Dependencies

- None
