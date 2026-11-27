# GoParcel documentation

## The one rule

**Build only from `docs/approved/`.** Nothing in `drafts/` or `archive/` is used for implementation, even if it looks newer.

```
docs/
├─ approved/   Approved, current versions. The ONLY source for implementation.
├─ drafts/     Documents being written or revised. Never built from.
└─ archive/    Superseded versions and review/audit reports. History only.
```

## Lifecycle of every document

This applies to every document type: PRD, architecture, technical decisions, UI/UX decisions, workflows, module specifications, runbooks, and any new type.

1. **Make** — create the document in `drafts/<area>/` with a version number in its header (`0.1`, `0.2`, …) and status *Draft*.
2. **Modify** — revise it in `drafts/`, raising the version each round and adding a change-log row. Reviews and audits go to `archive/reviews/<area>/`.
3. **Approve** — the product owner approves a specific version in writing.
4. **Publish** — in one commit:
   - set the header to `<version> — APPROVED by the product owner on <date>`
   - move the previously approved version (if any) to `archive/<area>/<NAME>_v<old version>.md`
   - move the approved document into `approved/<area>/`, keeping its file name stable (no version in the file name)
   - remove the draft from `drafts/`
   - update the register in `approved/README.md`
5. **Change later** — copy the approved file back into `drafts/`, raise the version, and repeat from step 2. The approved copy stays untouched and remains the one in force until the new version is approved.

## Rules that keep the documents conflict-free

- An approved document is never edited in place. Every change goes through a draft and a new approval.
- Precedence, highest first: PRD Appendix C (decisions) → PRD body → Architecture → other approved documents (technical decisions, UI/UX, workflows, module specs) → code. A lower document may add detail but never contradict a higher one.
- A new product rule needs a new PD in the PRD's Appendix C. A new architecture rule needs a row in the architecture's decision log (§17).
- If code needs something that the approved documents do not cover or that conflicts with them, stop and raise a draft change. Do not resolve it silently in code.

## Areas (sub-folders used in `approved/`, `drafts/` and `archive/`)

| Area | Contents |
|---|---|
| `product/` | Master PRD |
| `architecture/` | Architecture and technical design |
| `technical-decisions/` | Technical decision records beyond the architecture's log |
| `ux/` | UI/UX decisions, design system, screen specifications |
| `workflows/` | Operational workflows and runbooks |
| `modules/` | Per-module specifications (architecture §19) |
| `planning/` | Implementation plan, release and stage plans |

New areas may be added; record them in this table.
