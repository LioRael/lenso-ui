# Contributing to Lenso UI

Read `AGENTS.md` and `DESIGN.md` before changing source. `DESIGN.md` records the design direction and component contracts.
Lenso product primitives live in `packages/primitives`. Consume SDK-provided
components directly; document public API changes and update their callers.

## Implementation and evidence

Use compiled StyleX for component styling and native UI SDK contracts for
all interactions. Date, time and color families compose native UI SDK parts
around pure internationalized value/state models; do not restore React Aria
interaction imports. Use Bun lint and oxfmt.

Preserve applicable copyright, license and modification notices for retained
adaptations; see `THIRD_PARTY_NOTICES.md`. Preserve the MIT terms of the
retained primitives. Treat imported snippets as reference material, not proof
of a runnable local example.

For changed behavior, identify the concrete failure and exercise the relevant
semantics, geometry, focus and keyboard operation. Record theme, responsive,
RTL and reduced-motion evidence where applicable. Document incomplete behavior
and visual coverage explicitly; neither an export nor a successful mount proves
full source parity. Keep generated documentation and styles consistent with
their sources by running their maintained generators.

Public API, import, CSS or behavior changes need migration notes explaining
what consumers must change. Material visual changes need the affected themes
and states recorded. Document supported behavior and remaining limitations
against the current implementation.

## Verification

Use Bun 1.5.0, as configured in `.mise.toml` and the root `package.json`.
Documentation hosts, preserved primitives and npm publishing tooling use Node 26.10.0.
Install from the lockfile:

```sh
bun install --frozen-lockfile
```

SDK-backed primitives use `strict: true`, `exactOptionalPropertyTypes: true` and
`skipLibCheck: false` with UI SDK 0.1.0-beta.8. The installed-consumer regression
checks the packed primitive declarations with the same settings. Other workspace
compiler configurations are unchanged; this does not establish full `@lenso/ui`
exact-optional support. Remaining SDK limitations are documented in
[the upstream compatibility report](docs/upstream-ui-sdk-types.md).

Common entrypoints:

```sh
bun run dev:docs              # generate metadata, then serve workspace sources with HMR
STYLEX_DEBUG=1 bun run dev:docs  # include StyleX source locations in data-style-src
bun run dev:storybook         # prepare package builds, then start Storybook
bun run --filter @lenso/ui test
bun run --filter @lenso/ui typecheck
```

Start daily component, docs and visual iteration with `bun run dev:docs` from
the repository root. Keep that server running and review changes at its printed
URL. It generates metadata once and starts TanStack Start/Vite against workspace
sources; invoking bare Vite in `apps/docs` skips generation. Reuse a
healthy existing dev server. If it fails, inspect its output and fix the dev
failure before continuing the hot-reloading workflow.

Agents share one development server and one browser tab per checkout, including
parallel tasks. The default docs port is 4310. Before starting a process, inspect
existing listeners and their working directories; reuse a healthy server serving
this checkout. Reuse its browser tab when showing another component. If the port
belongs to another project or checkout, leave that process alone and choose an
explicit port for this checkout. A failed shared dev server should be diagnosed
before starting a replacement.

Use dev for component, theme, animation and documentation iteration. A successful
production build alone is not a reason to start a static preview. Start one only
when verifying a production-specific property such as emitted CSS, SSR/hydration,
static routing or installed-package integration, or when the user requests it.
Keep isolated test servers and tabs temporary: close them when their check ends.
Leave only the requested dev entry open for the user. Stop only owned processes;
preserve a shared dev server while other tasks or the user still use it.

The last two commands are a normal component iteration, after the initial
package build. They do not build the docs site. Docs development resolves UI,
tokens, glass and documentation modules directly to source. Story controls use
`apps/docs/tsconfig.story.json` to read component source types. Production builds
continue to consume package output and declarations. The Story panel uses
the headless provider with StyleX, without adding Tailwind tooling.
Docs development needs no package build watchers. Another session may clean or
rebuild package output for static acceptance while docs development continues.
Each Vite process owns its dependency and MDX caches. Generated files are replaced
atomically and unchanged content keeps its timestamp; publishing the generated
index does not restart the Vite configuration. Turbo generation tasks use the
incremental generators instead of restoring source artifacts from its cache,
which would bypass atomic publication. Static output directories are excluded
from development watching. The official Fumadocs MDX plugin tracks authored content, and Vite tracks
page-local examples and their raw source. Component edits do not trigger API
extraction or an additional documentation compiler. Run `generate:api` and
restart dev after changing the public prop contract.
Theme CSS, StyleX maps and component implementation changes reload from source.
Build packages when validating distribution or emitted declarations. Docs generation uses
`bun run --filter @lenso/ui-docs generate` when complete generated artifacts are
needed; developer-tool builds request only
`generate:contract`. Docs dev/build commands run the incremental generator once before Vite;
typecheck reads existing generated artifacts. Upstream import/sync is an explicit maintenance task,
not a normal development prerequisite.

While iterating, run format and lint on affected paths, the affected package's
typecheck, and the maintained regression tests for the change. Root script
changes also require `bun check --no-script -p tests/tsconfig.json` and their narrow
tests. Inspect current package scripts before choosing commands.

For the maintained docs browser check, keep dev running and use
`bun run --filter @lenso/ui-docs test:browser`. Set `DOCS_URL` to its printed
URL and `DOCS_HMR=1` to include a temporary, restored example edit.

For bottom-sheet gesture changes, run
`DOCS_URL=<dev-url> bun run --filter @lenso/ui-docs test:sheet-gestures`. It checks
slow releases, short flicks, rubber-banding, handle geometry and keyboard focus
in Chromium and WebKit, plus touch scrolling and dragging from the top edge in Chromium.

For development stylesheet continuity, run
`DOCS_URL=<dev-url> bun run --filter @lenso/ui-docs test:hmr` against the running
server. It temporarily edits and restores homepage sources, slows stylesheet
requests, and checks every frame in Chromium and WebKit. It also verifies that
unchanged CSS does not rewrite active stylesheets and a failed request retains the old
styles. Run it without simultaneous edits to those homepage files.

Tests print results to the console. Set `BROWSER_ARTIFACTS` to an absolute
directory to retain suite logs and failure evidence for the browser gates.
Correctness suites capture failure screenshots, focus state and Playwright
traces; the isolated consumer captures screenshots, HTML and error diagnostics.
CI uploads this evidence for seven days. Ordinary local runs leave no evidence
directory, and temporary build fixtures are removed after each run.

Run `bun run --filter @lenso/ui-docs test:dev-isolation` for development/build
isolation and bilingual code highlighting. It rejects development imports from
package `dist` directories, verifies Chromium and WebKit hydration, copying and code colors, and exercises index
publication and static HTML output while the server stays running.
Run `bun run --filter @lenso/ui-docs test:canvas-navigation` for the WebKit
PNG encoding regression: a pending encoding runs while document replacement is
held, then the test verifies exact pixels and the absence of resource errors.
Run `DOCS_URL=<dev-url> bun run --filter @lenso/ui-docs test:moving-glass-preferences`
for Menu, Select and cascading-menu transparency/tint during motion in Chromium
and WebKit. It covers dynamic settings, closing, focus restoration and root
popup reversal/reduced motion. Glass package tests also run the native-paint DOM
regressions; these do not replace the rendered browser check.
Run `DOCS_URL=<dev-url> bun run --filter @lenso/ui-docs test:glass-contour`
for painted foreground continuity during control and pill Toast resizing, corner
changes, AlertDialog/ActionSheet entry and Sheet detent changes in Chromium and WebKit,
in both themes. Run `DOCS_URL=<dev-url> bun run --filter @lenso/ui-docs test:native-editor-rim`
for Input/TextArea sibling contours, native typing, text selection, textarea
resizing, refs, scrolling, read-only state, form submission and cleanup in both engines and themes.
Run `bun run --filter @lenso/ui-docs test:first-paint` for Tabs and glass control
geometry before and during hydration in Chromium and WebKit, in both themes.
It serves an isolated fixture through the docs development pipeline.
Run `bun run --filter @lenso/ui-docs test:tabs-overflow` for the horizontal Tabs
overflow menu, keyboard navigation, focus return, resizing and controlled state.
Run `bun run --filter @lenso/ui-docs test:mobile-navigation` against docs dev for
painted selected-tab text, docs TabBar minimization, expansion and fallback
paint ownership during scrolling and viewport resizing in Chromium and WebKit.
It also checks native blur and the current icon's trajectory during interrupted
motion, and focus restoration when reduced motion is enabled mid-transition.
Run `test:tab-bar-performance` separately from builds and other browser tests
for the docs composition at 390px and 4× Chromium CPU slowdown. It checks six
transition endpoints and a geometry-read budget, and reports layout/style work
and frame intervals. These timings are a local simulation, not iPhone FPS.
Run `test:upstream-glass` against docs dev for TabBar tap rebound, pressed
foreground rims and retained UI SDK Sheet scroll/gesture ownership. It checks
Chromium/WebKit light/dark, keyboard and reduced motion, desktop RTL, and
Chromium native touch arbitration. It does not establish physical-device parity.
Run `bun run --filter @lenso/ui-docs test:document-loading` against docs dev for
page-local MDX requests, delayed-module hydration and article continuity during
navigation and browser history. The generated index owns metadata; compiled MDX
bodies load on demand and the route must preload them before rendering.
Run `bun run --filter @lenso/ui-docs test:loading-budget` against docs dev for
script and decoded-JavaScript budgets (including development source maps),
unused-component isolation, deferred search, and on-demand code highlighting.
Development narrows named imports from known source barrels to their owning
modules, retaining aliases, initialization side effects and HMR. Production
continues to consume the built packages. Keep search closed and source panes
offscreen when comparing initial loading; record later interaction separately.

After building docs, run
`bun run --filter @lenso/ui-docs test:production-loading` to check the static
export's JavaScript request, decoded-byte and gzip-byte budgets in Chromium and
WebKit. The test also checks homepage document-index isolation, interactive Tabs,
client navigation, search and source highlighting. Production groups shared
runtime helpers while keeping the application bootstrap outside those groups;
document loaders and bodies remain together in their lazy route. See the
[loading review](docs/research/docs-loading-tanstack-start-2026-11-09.md) for the
framework guidance, measurements and tradeoffs.

Production builds also emit `out/.vite/chunk-modules.json` with normalized module
ownership and static imports, without source contents or absolute checkout paths.
The production loading gate matches every initial browser script to this metadata,
checks shared control/icon ownership, and rejects eagerly loaded search, appearance,
source and Markdown implementations even if they were merged into another chunk.
It also rejects homepage document-index/body loading. Missing metadata or missing
implementation ownership fails closed: rebuild the export, or review the policy
when SDK packaging or implementation locations change. Existing payload budgets
and filename checks remain enforced. `BROWSER_ARTIFACTS` retains the module map
alongside failure evidence; the new policy regressions run with ordinary docs tests.

`test:deferred-content` checks development requests and first use of closed
examples, code, Markdown copying and appearance controls in Chromium and WebKit.
It also verifies that the API table remains present through hydration.
`test:loading-timing` measures a completed static export in three fresh Chromium
pages at 200,000 download bytes/second, 80 ms latency and 4× CPU slowdown. It
reports median first contentful paint, largest contentful paint before the first
interaction, Playground readiness and the first tab interaction. Run timing
comparisons separately from builds and other browser checks; these are local
simulations, not physical-device or public-CDN measurements. `DOCS_OUTPUT` can
select a separately saved export for a baseline comparison. The regular loading
regression enforces payload budgets rather than host-dependent millisecond limits.

Run production builds for acceptance that depends on production behavior:
changed build/CSS delivery integration, static export or distribution, a
production-only regression, an explicitly requested production proof, or the
final candidate gate. State the reason and use the smallest relevant build or
fixture. Ordinary component, content and visual iteration uses dev;
documentation or policy-only edits need no production build. The
authoritative candidate workflow runs the complete repository gate and consumer
verification for the exact candidate SHA.

For generated docs StyleX assets, run `bun run --filter @lenso/ui-docs test:stylex-artifacts` after building docs. `bun run test:production` also validates already-built packages in an isolated installed consumer: exports, types, server rendering, production hydration, interactions, local theme inheritance and emitted assets in Chromium and WebKit.

Bun DOM tests use a simulated DOM and do not establish layout or painting.
The browser gates exercise real Chromium and WebKit, including measured geometry
and pixel assertions, but do not establish complete visual parity, physical iOS
behavior, assistive-technology acceptance or native platform rendering.
For visual acceptance, inspect affected states and state the environment and scope.

Use the narrowest useful checks while iterating, but require all applicable
checks to pass for the final candidate. Do not substitute a previous revision's
proof, a source-only snippet or a partial run for the requested acceptance
scope.

## Landing and release policy

The reconstruction retired the former registry and fixed-group release process.
The owner has since authorized Changesets release automation with protected npm
approval. Public package changes require a changeset (`bun run changeset`);
infrastructure-only changes do not. Migration notes, licenses and verification
remain required. See [.changeset/README.md](.changeset/README.md) for version groups.

For this reconstruction landing, the owner waived Delta Review approval.
This does not waive verification or any future hosting-required review.

The history baseline is complete; see [its record](docs/git-history-baseline.md).
Maintenance uses protected pull requests. Main verification may
reuse only trusted successful internal candidate evidence bound to the same
SHA, workflow, inputs and verified artifact. PR evidence never qualifies.
Preserve unrelated work and never bypass failed or missing required checks.

This landing delivers source only. Do not publish npm packages, create release
tags or invoke deployment as part of it. Package versions in the source tree
are not authorization to publish. Any future release or restored automation
requires a separate explicit owner decision, including versioning, publication
and migration requirements.

The `Changesets` workflow prepares a signed version/changelog PR after successful
main verification. Once that PR merges and its exact main commit passes Verify,
it dispatches `Release`, which still requires protected `npm` environment
approval. Publication uses npm Trusted Publishing, validates every tarball and
preserves immutable published versions. Successful publication records package
tags. This does not restore the former registry or couple unchanged Primitives
to UI releases. See `RELEASE.md` for migration and recovery procedures.

### Running ordinary tests

`bun run test` runs repository and workspace Bun tests, including the docs
photo editor/viewer, native API reference and submenu DOM regressions. DOM tests
use the shared preload in `tests/setup/dom.ts`; server tests run separately
without browser globals. Native tests also check generated-wrapper freshness;
this is not a native platform build. Generator tests exercise generation, so do
not run them while another process edits their source inputs.

On a fresh checkout, first run `bun run build:packages` and `bun run --filter @lenso/ui-docs generate`; repeat the appropriate build or generation step after changing its inputs.

The production suite also builds `apps/docs-starter` through its real Vite / TanStack Start host.
This checks the independent documentation framework alongside the product docs;
unit tests of generated source alone do not verify that host's prerendering.

### Preserved primitive React interop

The two exact-file `react/refs` overrides in `.oxlintrc.json` cover preserved
UI SDK `mergeProps` event callbacks and `composeRefs` commit callbacks. Neither
reads `ref.current` during render. They do not exempt other files or permit ref
reads in JSX. Other exceptions keep their concrete integration reason beside
the affected statement.

### CI scheduling and release preparation

The acceptance workflow runs repository checks, documentation production checks,
installed-consumer checks, and two browser shards on separate runners. The
documentation job builds the site and checks the static export's payload budgets.
The consumer job builds the starter and its package dependencies before testing
packed packages outside the workspace. Browser `core` covers Tabs overflow,
focus, controlled state and model-backed controls; `glass` covers pre-hydration
geometry/paint and WebKit canvas encoding during navigation. Both shards use
Chromium and WebKit. Suites run serially within each shard, without retries;
one shard's failure does not cancel the other. The final stable `verify` job
fails unless all four job groups succeed, including every browser matrix entry.
Skipped, cancelled and missing results cannot authorize landing. Candidate SHA
and artifact trust rules still apply.
Only superseded PR runs are cancelled automatically. Main and candidate pushes
retain their evidence. No cross-run build-output cache is trusted by this gate.

To reproduce these gates locally, first install the pinned engines from the docs
workspace with `bunx --no-install playwright install chromium webkit` (Linux CI
uses a digest-pinned Playwright image with the engines already installed). After
docs generation, run `node apps/docs/test/browser-gate.mjs core` or `glass` from
the repository root.
After a production docs build, use `production`. Set `BROWSER_ARTIFACTS` when
investigating a failure; open a trace with Playwright's `show-trace` command.

The manual-only `Performance evidence` workflow runs `performance` against a
completed production export, without concurrent builds or browser suites on its
runner. Locally, use `node apps/docs/test/browser-gate.mjs performance` under
the same isolation. It retains logs for fourteen days, enforces the existing
geometry-read budget and reports throttled loading samples. Host-dependent
millisecond measurements are not merge thresholds. Dispatch requires separate
authorization; ordinary PRs do not run this workflow.

Keep main protection bound to the stable `verify` check, with strict up-to-date
checks, signed commits, conversation resolution, linear history and no force
pushes or administrative bypass. Do not require transient browser matrix names
instead of the aggregate. Repository administration requires owner approval.

Documentation deployment checks whether the commit is still main before fetching
the verified output or installing deployment tooling. The deploy job still uses
the protected docs environment and the artifact from its own successful gate.

Changesets consumes pending changesets through a protected version PR, including
the lockfile, initializer template and generated docs. Bot PRs receive explicitly
dispatched full verification without a PAT; dispatch evidence cannot substitute
for successful push-triggered verification of the resulting main SHA.

Pushing a stable `v<version>` tag or manually dispatching on main remains available
for recovery, after all changesets have been consumed. The tag/input version must
match UI and Tokens; other packages use their manifests. Both paths require the
exact current main commit and its successful push-triggered Verify run before
requesting npm approval. Tag releases also check the live remote tag, peeling
annotated tags. Publication rechecks these conditions after approval. Packages
build through one Turbo dependency graph; all tarballs are validated before the
first publish. OIDC provenance, ordered publication and registry integrity checks
remain required. The authorized automation prepares PRs, requests approval and
records post-publication package tags, but never approves npm publication.
Manual release dispatch, tag pushes and npm approval require owner authorization.

## Ongoing Git maintenance

Use Conventional Commits and pull requests with one clear logical goal. Prefer
squash merging for ordinary changes. Split large refactors into independently
reviewable stages. Preserve real authorship, contributor credit, license notices
and accurate Agent `Co-authored-by` trailers. Do not invent attribution for
historical commits whose tooling is unknown. Do not create `delivery-xxxx`
branches or routinely rewrite public main history.

Changes merge through protected pull requests with
required `verify` checks and signed commits. Prefer GitHub squash merge; its
resulting main SHA runs full verification. PR results are never reused as trusted
exact-SHA candidate evidence. Release still requires successful verification of
its exact main SHA. Routine main force pushes are prohibited.

Require tests, lint and typechecking. Review public API compatibility; runtime
fixes need regression coverage. Explain breaking changes and provide migration
instructions. Never hide errors to pass CI. Apply additional human scrutiny to
high-risk Agent-generated changes.

Use semantic versioning and record user-visible changes and migrations in
`RELEASE.md`. Stable APIs preserve compatibility within a major version;
candidate and experimental APIs must state their stability and migration policy.
Every release must identify its source SHA and exact verification evidence.
Published tags are immutable; publication remains separately authorized.

Require pull requests and mandatory CI through branch protection, disallow
routine force pushes, and avoid administrative bypasses. Configure protections
only with verified required check names and a compatible integration mechanism.
Do not delete branches until merged/abandoned status and absence of active task
references are established. Preserve archives and contributor branches.
