---
name: approved-doc-bump
description: Use when an implementation task must change a document in docs/approved/ (PRD, Architecture, Database Schema, App Flow, Plan, TRD, Design Brief or a module spec), or when approving a draft spec. Archive, version bump, stamp, change log, register.
---

# Change an approved document

Only when the task genuinely needs it (CLAUDE.md "Golden rules"), inside that task's PR. Find what to change with `pnpm docs:task <task id>`.

## Steps (per document)

1. Current version: its row in `docs/approved/README.md`.
2. Copy the file **unchanged** to `docs/archive/<same folder>/<NAME>_v<old>.md` (module specs: `docs/archive/modules/<module>_v<old>.md`). Never edit an archived file.
3. In the approved file: bump the version in the header table (minor bump: 1.22 → 1.23) and stamp it "APPROVED by the product owner with the P<x>-<nn> pull request"; update the Date row.
4. Make the change. Keep it minimal; cite the open point (e.g. "network OP-4") where it applies.
5. Add a change-log row (last section): version, date, one line per change with the open point or task.
6. `docs/approved/README.md`: update the document's row (version, "date (with the P<x>-<nn> pull request)", add the archive link to the archive column).
7. List every document changed, old → new version, in the PR body under "Docs (approved on merge; old versions archived)".

## Approving a draft (spec gate)

Move `docs/drafts/modules/<m>.md` to `docs/approved/modules/<m>.md`: header Version `1.0 — APPROVED by the product owner on <date>`, Status "Approved; …open points accepted…", change-log row; add a register row in `docs/approved/README.md`; set `docs/drafts/README.md` "Currently" to nothing in draft and add an "Earlier:" line.

`docs/` is excluded from prettier; keep lines as the file already formats them.
