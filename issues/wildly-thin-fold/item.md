---
created: 2026-04-21
updated: 2026-04-21
type: chore
reporter: jari
assignee: jari
status: open
priority: high
slug: wildly-thin-fold
---

# Repo cleanup for public release


## Description

Prepare the formative-memory repo for public visibility. Must be done before any outreach — first impressions matter.

## Scope

- [ ] Add LICENSE (MIT)
- [ ] Write CONTRIBUTING.md
- [ ] Create .github/ issue/PR templates
- [ ] Secrets audit (gitleaks/trufflehog — pakollinen)
- [ ] Update .gitignore (*.db, *.db-wal, *.db-shm, *.log)
- [ ] Update package.json metadata (keywords, homepage, repository, license)
- [ ] Lisää `"files"` package.json:iin (estä history/ yms. julkaisu npm:ään)
- [ ] Nimeäminen kuntoon: yhtenäistä "Formative Memory" kaikkialle (plugin ID, display name, package)
- [ ] README: Requirements-osio, degraded mode -dokumentaatio, `/memory-migrate` maininta
- [ ] README: evidence/examples-osio (before/after-esimerkki)
- [ ] autoCapture-toiminnon dokumentointi (mitä tallentaa, tietosuoja)
- [ ] Tag v0.1.0 release
