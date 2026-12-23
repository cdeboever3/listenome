# Working on Listenome

Build **Listenome**, a private-by-default music-history explorer that helps people understand how their tastes evolve and discover music through people they know. Prioritize trustworthy analysis, a cohesive and expressive interface, and a low-friction path from local synthetic data to consented real listening histories.

## Current state

M4.8 is ready for product-owner review. Keep [full-screen exploration](docs/timeline.md#m48--full-screen-exploration) local to Historical highlights. Preserve the integrated overview, shared filters, full-range trend and total scale. Keep [future visualization concepts](docs/visual-explorations.md) at the design stage.

[Musical memories](docs/memories.md) uses typed deterministic insights to put a calendar date in context. Keep exact plays distinct from nearby music. Use recorded evidence and explicit coverage, including for first listens and returns. Keep the candidate inspector out of the app. Run `node scripts/memories.ts` for aggregate counts and evidence checks. Never paste private detail output into logs, reviews or commits.

History leads with [Historical highlights](docs/timeline.md) above the aligned Total listening area. Keep automatic membership independent of the all-listening scale. Library owns rankings and profiles. Calendar summaries and diaries belong to History. See [setup](README.md), [import findings](docs/imports.md) and [roadmap](docs/roadmap.md). Stop for owner review before M5. Cross-listener insights, further metadata work and conversational exploration are deferred.

Organize navigation around listener intent. Keep controls purposeful, make charts interpretable without hover, and put diagnostics behind Data details. Inspect temporarily, open periods directly from totals, and take artist chart actions to profiles. Only ranking rows select the spotlight. The featured picker controls fixed membership independently of period leaders, spotlight and filters. Preserve true population ranks, visible gaps, theme contrast and quantitative legends. Keep contextual guidance close to each plot. Restore filters, scroll and focus on Back and Forward. Keep private state in memory and out of URLs, titles and serialized history. Store theme and tour preferences separately.

Use synthetic cover fixtures for tests and screenshots. The prepared snapshot may read cached thumbnails from the private sibling. Run `npm run artwork` for offline aggregates. Online enrichment requires explicit permission for the selected identities and artwork use. Never initiate enrichment during browsing or import. No private screenshots. See [artwork boundary](docs/architecture.md#artwork-boundary).

Archive uses `America/Los_Angeles` for calendar queries. New local mappings use the same default. Local development loads the prepared private snapshot on a loopback-only listener. Preserve synthetic startup for builds and previews and the manual loopback file picker. The owner authorized local processing only. No deployment, sharing, external enrichment or further milestone is authorized.

- [Product](docs/product.md): intended users, workflows, feature scope and non-goals.
- [Architecture](docs/architecture.md): technical choices, proposed contracts and data semantics.
- [Design](docs/design.md): interaction principles, design exploration and visual requirements.
- [Roadmap](docs/roadmap.md): milestone scope, acceptance gates and unresolved decisions.
- [Initial Codex prompt](docs/kickoff.md): first implementation assignment.

Update the Current state section or link to an appropriate status document after each successful milestone. Record new architectural choices where future agents will find them. Keep the docs consistent with observed behavior; do not describe proposed features as shipped.

## Change boundaries

- Take one approved roadmap slice per change. Keep the entry point running and each slice independently buildable, testable and reviewable. Report incomplete gates explicitly.
- Start with strict TypeScript, React, Vite and ES modules. Keep domain types, analytics, ingestion, persistence, application state and presentation separate. Introduce interfaces with their first real consumer; avoid speculative infrastructure.
- Use explicit units and time semantics: timestamps in UTC, integer milliseconds for listening duration, configurable local timezone for calendar bins, stable IDs rather than display names. Do not silently treat missing coverage as zero.
- Keep raw listening observations immutable. Derive personal, family, complete and excluded views from reversible attribution rules. Preserve source provenance, privacy, and the distinction between source account and attributed listener.
- Calculate summaries from canonical analytics modules, not independently inside visualization components. Maintain deterministic fixtures and documented metrics, including treatment of missing values, ties, timezone and denominator.
- Follow the [visualization principles in docs/design.md](docs/design.md#visualization-principles) when creating or modifying charts. Prefer a few well-integrated visualizations to a crowded dashboard. Keep chart components aligned to design tokens and shared query state; do not hardcode fake numbers in interactive views.
- Follow the [contextual guidance conventions](docs/design.md#onboarding-and-contextual-visualization-guidance) when creating or changing a major visualization. Keep essential labels visible, use the shared Chart help control once available, and explain interpretation, metrics, normalization, interactions and data limitations. Verify keyboard, touch and assistive technology behavior, responsive layouts and both themes.
- Explain concrete requirements and tradeoffs before adding a major dependency, charting library, database, service, web worker or new backend. Use ECharts as a candidate analytical workhorse and introduce D3/Visx only for a demonstrated custom visualization need. Do not install multiple overlapping libraries speculatively.
- Keep raw exports read-only in the sibling `../listenome-data/` and all mappings, ledgers and snapshots in `../listenome-private/`. Report aggregates only. Use synthetic data for tests, screenshots and demo builds. Use fictional personas; no actual household history, credentials, exported IP addresses, or private records in tracked files or demo builds. Do not introduce external tracking, analytics, live APIs or LLM calls as incidental dependencies.

## Git workflow and milestone delivery

- Inspect the branch, working-tree status, staged changes and recent commits before working. An empty repository may have an unborn branch and no commits; handle that cleanly. Preserve user changes and unrelated files.
- Once created, keep `main` as the validated baseline. Use descriptive feature branches for substantial changes. For the initial empty repository, follow the kickoff prompt's agreed first-branch behavior. Do not modify an existing branch or switch branches if doing so risks user work.
- Commit coherent, validated milestones with relevant tests and docs when authorized. Stage only task-related files. Use descriptive messages (e.g., `feat(history): add linked artist timeline`). If unrelated work prevents a safe commit, preserve it and report the blocker.
- Require explicit permission before destructive Git commands, history rewriting, merging, remote pushes, branch deletion or deployment. Never commit secrets, real listening records or generated large artifacts.

## Verification and handoff

Use the pinned Node/npm versions and lockfile. The project scripts are listed below.

| Command | Purpose |
| --- | --- |
| `npm ci` | Reproduce installed dependencies. |
| `npm run map` | Prepare or validate the private account mapping. |
| `npm run import` | Rebuild private ledgers and browser projection from approved files. |
| `npm run benchmark` | Check the local private import against a production build without recording images. |
| `npm run dev` | Run local development server. |
| `npm run typecheck` | Strict TypeScript verification. |
| `npm run lint` | Static checks. |
| `npm test` | Domain and analytics fixture tests. |
| `npm run build` | Build production static assets. |
| `npm run preview` | Inspect built application. |
| `npm run test:e2e` | Browser interaction and rendering checks. |

These commands are implemented. Build before running the browser suite. Run the established applicable checks and test the built app, not just the dev server. Use Playwright or equivalent for meaningful chart selection, time ranges, attribution filters, navigation, keyboard interaction, responsive layouts and no-console-error smoke checks. For visual work, inspect actual screenshots at desktop and a narrower width; verify readable labels, no clipping, coherent tooltips, and usable interactions. Add regression cases for every material analytics change. If an environment cannot support a check, state exactly what was not verified.

At the end of a task report the branch, commit hash/message if committed, scope and changes, test results, manual visual checks, remaining uncommitted/untracked files, assumptions, blockers and the next milestone. Do not imply deployment or browser testing occurred if it did not. Keep production deployment and real user data outside ordinary development unless explicitly authorized.
