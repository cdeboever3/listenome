# Working on Listenome

Build **Listenome**, a private-by-default music-history explorer that helps people understand how their tastes evolve and discover music through people they know. Prioritize trustworthy analysis, a cohesive and expressive interface, and a low-friction path from local synthetic data to consented real listening histories.

## Repository and milestone management

- Keep `main` at the latest accepted, tested, stable implementation. Before starting a milestone, inspect the working tree, staged changes, branch ancestry and previous milestone status.
- Create one short-lived feature branch per substantial milestone. Keep minor follow-ups on the active milestone branch until acceptance. Avoid unnecessary branches and additional worktrees. Never overwrite or discard unrelated user changes.

## Implementation and verification

- Commit coherent units of completed work. Stage only related files and update relevant documentation alongside the implementation.
- Run proportionate verification, including applicable analytical checks, typecheck, lint, unit tests, production build and browser tests. Use the pinned Node and npm versions and follow [the verification commands](README.md#verify). Build before running the browser suite.
- For substantial architectural, ingestion, entity-resolution or analytical changes, seek an independent implementation review where practical. Resolve blocking findings before requesting milestone acceptance. Minor UI and documentation changes need focused checks.
- For material analytics changes, verify against deterministic fixtures. For visual changes, use synthetic data to check desktop and narrow layouts, keyboard and touch interaction, readable labels and both themes. Report any checks you could not run.

## Milestone acceptance and consolidation

- Stop for product-owner review when the milestone requires acceptance. An explicit request to start the next milestone counts as acceptance of the preceding milestone unless unresolved blockers or conflicting instructions remain.
- Once the owner accepts, automatically consolidate the completed branch into `main`. Prefer fast-forward merges and preserve commit history. Avoid unnecessary rebasing, squashing or other history rewriting.
- Create an annotated local tag named `m<milestone>-complete`, such as `m4.8-complete`. Confirm feature branch tips are integrated before safely removing fully merged branches. Leave the working tree clean on `main`.

## Agent autonomy

- Handle routine branch creation, commits, safe merges, tagging and cleanup directly. Ask for clarification only for meaningful conflicts, unexpected changes, potentially destructive operations, unresolved review findings or uncertain acceptance.
- Never force-push, force-delete unmerged branches, discard user changes or deploy without explicit authorization. Push to a remote only with product-owner authorization or under an established repository policy.

## Documentation

- Maintain [the roadmap](docs/roadmap.md) as the authoritative record of milestone status, acceptance, outstanding work, deferred requirements and next steps. Keep it consistent with verified behavior.
- Use [the README](README.md) for setup and verification commands. Put detailed development and verification procedures in `docs/development.md` when needed. Record product, architecture and design decisions in the corresponding documents.

## Product and data boundaries

- Use canonical analytics, stable entity IDs, UTC timestamps, integer milliseconds and explicit local calendar semantics. Preserve coverage gaps, source provenance and reversible attribution. Keep domain, analytics, ingestion, state and presentation separate. See [the architecture](docs/architecture.md).
- Preserve History and Library navigation, shared chart filters and scales, ranked populations, and Back and Forward restoration. Keep full-screen exploration local to Historical highlights, and distinguish exact plays from nearby listening in Musical memories. Follow [the chart and interaction guidance](docs/design.md).
- Keep original exports read-only in `../listenome-data/`. Keep mappings, ledgers, snapshots and artwork caches in `../listenome-private/`. Keep private application state in memory and out of URLs, titles and serialized history. Keep private data, secrets and generated artifacts out of Git.
- Use synthetic data and artwork for tests, screenshots and production builds. Keep prepared private history and artwork on loopback development routes, and preserve the manual loopback file picker and Pacific calendar defaults. Report aggregate private checks only. See [the local artwork rules](docs/artwork.md) and [memory inspection guidance](docs/memories.md#local-review).
- Explain the tradeoffs before introducing major dependencies or services. Online artwork enrichment requires explicit permission for the selected identities and intended use. Keep import and browsing offline.
