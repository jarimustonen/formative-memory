---
created: 2026-05-27
updated: 2026-12-26
type: chore
assignee: jari
status: done
priority: normal
closed: 2026-12-26
---

# Bump openclaw peerDep and remove registerContextEngine cast when v2026.5.22+ ships

## Description

When OpenClaw v2026.5.22+ is published with the typed 3-arg registerContextEngine signature, bump peerDependencies.openclaw in package.json and replace the as-cast in src/index.ts:1039-1043 with the real typed call. Surfaced by LLM review (F3) of commit 62a0057 on context-engine-modernization — currently DROPped because the cast is safe under the existing SDK.

## Resolution

### 2026-12-26T16:26:41Z · @issuectl

0.6.0 requires OpenClaw 2026.10.5 and calls registerContextEngine with its real type. The third argument no longer exists.
