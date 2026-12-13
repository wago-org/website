# wago.sh

The landing page for [**wago**](https://github.com/wago-org/wago): WebAssembly,
made for Go. Served at
<https://wago.sh>.

A small static site: plain HTML + CSS, with the interactive bits written in
**TypeScript** and compiled to ES modules by `tsc` (no bundler, no framework).
Conformance and feature statuses come from Wago's published reports. The
runtime performance charts are generated from [wasm.fyi staging](https://stage.wasm.fyi/)
each time the site builds.

## Layout

```
index.html              # the page, structured by section (nav → hero → … → footer)
data/
  stats.json            # site numbers + conformance statuses (generated; committed)
  facts.json            # canonical product/support facts + evidence (generated)
  facts.schema.json     # JSON Schema for facts.json (generated)
  project.json          # complete project + benchmark data for machines (generated)
llms.txt                # concise crawler/LLM discovery document (generated)
llms-full.txt           # complete readable stats and comparison tables (generated)
facts.md, ...           # direct Markdown mirrors of canonical pages (generated)
v1/schema.json          # hosted plugin manifest schema, mirrored from wago
v1/providers.schema.json # hosted provider-catalog schema, mirrored from wago
corpora/                # small documented Wasm binaries used by docs and demos
scripts/
  sync-stats.mjs        # regenerates data/stats.json from wago's status files
  sync-facts.mjs        # verifies source evidence and generates canonical pages
  sync-schema.mjs       # byte-identically mirrors both v1 schemas from wago
  sync-ai-metadata.mjs  # derives JSON-LD, llms files, and project.json
  wasmfyi-benchmarks.mjs # fetches and renders the runtime performance charts
src/                    # TypeScript source
  head.ts               #   parser-blocking phase gate + analytics bootstrap
  main.ts               #   entry point - wires everything up on load
  reveal.ts             #   scroll-triggered count-up numbers + progress bars
  copy.ts               #   copy-to-clipboard buttons
assets/
  wago-logo.png         # logo, 2000px purple dot tile
  og-card.png           # social share card, rendered from brand/og-card.svg
  brand/                # dot-tile favicons, icons and the OG card source
  css/
    tokens.css          # design tokens: the "sparkle" palette, type, keyframes
    components.css       # reusable pieces: nav, buttons, cards, pills, diagram
    sections.css         # page shell + per-section layout (hero, stats, …)
tsconfig.json
package.json
CNAME                    # custom domain for GitHub Pages
.github/workflows/
  deploy.yml            # build + deploy to GitHub Pages (reusable)
  sync.yml              # pull fresh stats from wago, commit, redeploy
```

`src/*.ts` compiles to `dist/assets/js/*.js`. The build serves the generated
homepage and data from the git-ignored `dist/` directory.

## Develop

```bash
npm ci
npm start            # builds with fresh wasm.fyi data and serves dist/
```

Then visit <http://127.0.0.1:8000>. Use `npm run dev` in a second terminal to
recompile TypeScript on save. Run `npm run build` again to refresh the HTML,
CSS, or benchmark snapshot. `npm run serve` serves an existing build.

`/old/` serves the last production site before the redesign, including its
original assets and benchmark snapshot. The build assembles it from commit
`f06bd12`, which must be available in the local Git history.

Other scripts:

- `npm run typecheck` - type-check without emitting.
- `npm run verify:corpora` - validate the example-module manifest and Wasm headers.
- `npm run sync` - regenerate stats and mirror the manifest schema from wago.
- `npm run sync:ai` - regenerate the crawler/LLM metadata from the committed
  stats and static benchmark markup (normally included in `npm run sync`).
- `npm run sync:schema` - update only `v1/schema.json` and
  `v1/providers.schema.json`.
- `npm run sync:check` - fail when any generated artifact is stale.
- `npm run build` - validate the checked-in data, compile TypeScript, and bake
  the latest runtime performance data from wasm.fyi staging into `dist/`.

## Wago data sync (the single source of truth)

The homepage conformance numbers and feature statuses come from
[`data/stats.json`](data/stats.json), which is **generated** by
`scripts/sync-stats.mjs` from wago's own published files:

- `SPECTEST.md` → MVP files passing, assertion counts, conformance %
- `FEATURES.md` → per-area `pass / partial / planned` statuses
- `tests/conformance/baselines/spec-v3-baseline.json` → Core 3 baseline
- `README.md` → supported native targets
- `coverage-report.md` → test-coverage %, when published

The Wago Go module's `schema.json` and `providers.schema.json` are canonical.
The sync process mirrors them byte-identically to
<https://wago.sh/v1/schema.json> for project manifests and
<https://wago.sh/v1/providers.schema.json> for explicit provider catalogs.

Installer bootstraps are published separately at <https://install.wago.sh> by
[`wago-org/install`](https://github.com/wago-org/install). Wago's root
`install.sh` and `install.cmd` remain canonical; Wago CI synchronizes them to
that repository whenever either changes.

```bash
npm run sync                       # regenerate all mirrored site artifacts
WAGO_DIR=/path/to/wago npm run sync # read from a specific local checkout
npm run sync:check                  # exit 1 if any generated artifact is stale
```

An explicit `WAGO_DIR` reads only that checkout; missing required files fail the sync.
Otherwise a sibling `../wago` is used unless `WAGO_REF` specifies a remote ref.
Without a local source, the scripts use GitHub’s contents API when
`WAGO_TOKEN`/`GITHUB_TOKEN` is set, or public raw URLs otherwise.
`WAGO_REPO` and `WAGO_REF` override the remote target.

The homepage embeds the conformance figures and feature statuses in HTML.
JavaScript animates those values when they come into view.

### Runtime performance builds

Each build reads the latest AMD Ryzen 7 7800X3D and Apple M4 Max results with
both Wago and wazero from the staging API. It matches rows by workload and binary, and calculates the
geometric means from workloads measured across all engines shown for that
metric. The generated HTML, `data/project.json`, and LLM metadata share that
snapshot. The end-to-end chart uses the separate Wago whole-process capture.
Builds require API access. The served site reads its benchmark rows directly
from the generated HTML.

### Machine-readable and LLM-readable data

The site publishes several no-JavaScript discovery surfaces for link readers,
crawlers, and answer engines:

- `/llms.txt` is the concise project brief and discovery index.
- `/data/facts.json` is the canonical machine-readable product/support
  contract, pinned to a Wago commit and indexed through `/llms.txt`.
- `/data/facts.schema.json` validates that contract, while `/facts.md` and the
  other top-level Markdown mirrors avoid HTML extraction entirely.
- `/compatibility.md`, `/security.md`, and `/benchmarks.md` provide direct
  Markdown context for automated readers without creating public docs pages.
- `/llms-full.txt` contains all current startup and wago-vs-wazero comparison
  tables in compact Markdown.
- `/data/project.json` contains the same project facts and benchmark rows as
  structured JSON.
- the page `<head>` embeds generated Schema.org `SoftwareApplication` and
  `Dataset` JSON-LD.

`scripts/sync-facts.mjs` first validates expected evidence in the Wago checkout
and generates the canonical fact layer and documentation routes. It deliberately
fails when a source contract disappears instead of silently retaining stale
copy. `scripts/sync-ai-metadata.mjs` then derives its artifacts from
`data/facts.json`, `data/stats.json`,
and the checked-in benchmark markup in `index.html`. It also rewrites the
homepage's no-JavaScript headline stats and full conformance tracker. The
benchmark publishers in the sibling wago repository already run `npm run sync`
after rewriting that markup, so machine-readable comparisons update with the
visible ones. `npm run build` checks those source artifacts and regenerates the
deployed metadata from the wasm.fyi results.

### Keeping it in sync automatically

`.github/workflows/sync.yml` runs the full sync scripts on a daily schedule (and
on demand). It checks wago out read-only, commits changed artifacts, and calls
the deploy workflow. Wago's CI can also trigger it immediately by sending a
`repository_dispatch` event of type `wago-updated`.

Wago is public, so the workflow uses the default GitHub token for its read-only checkout.

## Editing content

- **Colors / fonts** live as CSS custom properties in `assets/css/tokens.css`.
- **Numbers & conformance statuses** are *not* hand-edited - run `npm run sync`
  (or let CI do it). The values in `index.html` are static fallbacks.
- **Marketing copy** (hero, feature cards, architecture) is plain markup in
  `index.html`.

## Deploy

Pushing to `main` triggers `.github/workflows/deploy.yml`: it runs `npm ci`,
`npm run build`, and publishes `dist/` to GitHub Pages. The `CNAME` file points
the deployment at `wago.sh` - set the matching custom domain in the repository's
Pages settings and the DNS records at the registrar. The sync workflow reuses
this same deploy workflow after committing fresh stats.
