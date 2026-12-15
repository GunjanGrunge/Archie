> Historical design document written under the working name "cloud-architect"; the product is now called Archie.

# Solution Architecture Diagram Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Claude Code plugin where an architect describes requirements and use cases, parallel specialist sub-agents design a cloud architecture, and a renderer exports it as PNG, JPEG, HTML or PPT using official Azure, AWS and GCP icons.

**Architecture:** Agents produce one JSON diagram description (the single source of truth). A TypeScript renderer validates it against an icon catalog, lays it out with ELK, draws SVG, and exports every format from that SVG. Skills orchestrate the conversation and the sub-agents; the renderer is called as a CLI.

**Tech Stack:** TypeScript on Node.js 20+, `vitest`, `zod`, `elkjs`, `@resvg/resvg-wasm`, `jpeg-js`, `pptxgenjs`, Claude Code plugin format (skills plus Markdown agents).

**Spec:** `docs/superpowers/specs/2026-12-09-solution-architecture-plugin-design.md`

## Global Constraints

- Formats: PNG, JPEG, HTML, PPT, all produced from the same diagram JSON without re-running agents.
- Clouds: Azure, AWS, GCP, with multi-cloud and hybrid diagrams supported in the first release.
- Official icons only, used unmodified; the catalog is the only list of services agents may reference.
- A service with no official icon is drawn as a generic labelled shape and listed in the explanation as "no official icon".
- Every assumption an agent makes appears in the explanation.
- Neutral visual style; no custom branding or templates.
- Not in scope: draw.io editing, infrastructure-as-code, live cloud access, exact pricing.
- Runtime: Node.js required; prefer pure-JS or WASM dependencies (no native modules) so it runs on Windows, Linux and macOS.
- Icon packs: download on first run is acceptable; bundle instead only where the vendor terms allow. Works offline after first run.
- Output must be legible at 16:9 slide size.
- No cloud credentials requested or required.
- First test diagram: Azure landing zone, about 40-60 components, 3-4 nesting levels, about 30 connections.

## Review Focus

1. A diagram that references an icon ID not in the catalog: expected to render a generic labelled shape and report it, never crash (Task 3, Task 5).
2. Windows paths and folder names containing spaces (this project's own folder has spaces): CLI and icon cache must handle them (Task 9).
3. Very long labels and non-ASCII text (accents, CJK): must wrap or truncate cleanly, never overflow boxes (Task 5).
4. Large diagram (100+ nodes) or a group with zero children: layout must finish and not produce NaN coordinates (Task 4).
5. First run with no internet and no cached icon packs: expected a clear error naming what to do, not a stack trace (Task 3).

---

## File Structure

Plugin root: `cloud-architect/` (inside the project folder).

- `cloud-architect/.claude-plugin/plugin.json`: manifest.
- `cloud-architect/skills/architect/SKILL.md`: lead workflow (`/architect`).
- `cloud-architect/skills/export-diagram/SKILL.md`: re-export and edit saved diagrams.
- `cloud-architect/agents/*.md`: `network-topology`, `identity-security`, `compute-data`, `ops-cost-review`, `composer`.
- `cloud-architect/renderer/package.json`, `tsconfig.json`, `vitest.config.ts`
- `renderer/src/schema.ts`: types and zod schema.
- `renderer/src/validate.ts`: validation against the catalog.
- `renderer/src/icons/sources.json`: icon pack download sources.
- `renderer/src/icons/fetch.ts`: first-run pack download and cache.
- `renderer/src/icons/catalog.ts`: catalog build and lookup; `aliases.json` for common-service aliases.
- `renderer/src/layout.ts`: ELK layout.
- `renderer/src/svg.ts`: SVG drawing.
- `renderer/src/export/png.ts`, `jpeg.ts`, `html.ts`, `pptx.ts`
- `renderer/src/cli.ts`: `setup-icons`, `validate`, `render`.
- `renderer/tests/`, `renderer/tests/fixtures/`: tests and sample diagrams.
- `cloud-architect/README.md`: install, usage, icon licence notes.

---

### Task 1: Plugin and renderer scaffold

**Files:**
- Create: `cloud-architect/.claude-plugin/plugin.json`, `cloud-architect/renderer/package.json`, `tsconfig.json`, `vitest.config.ts`, `src/cli.ts`, `tests/cli.test.ts`, `.gitignore`

**Interfaces:**
- Produces: CLI entry `node dist/cli.js <command>`; `main(argv: string[]): Promise<number>` exported from `src/cli.ts` returning the exit code.

- [ ] **Step 1: Write failing test** `cli.test.ts`: `main(["--help"])` resolves `0` and prints text containing `render`, `validate` and `setup-icons`; `main(["bogus"])` resolves non-zero.
- [ ] **Step 2: Run** `npx vitest run tests/cli.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** In the project folder run `git init`. Create `plugin.json` (name `cloud-architect`, version `0.1.0`, description from the spec intent). Create the renderer package with scripts `build` (tsc), `test` (vitest run), dependencies from the Tech Stack, ESM, `engines.node >=20`. Implement `main` with a command table.
- [ ] **Step 4: Run** `npm install && npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `chore: scaffold cloud-architect plugin and renderer`.

### Task 2: Diagram schema and validator

**Files:**
- Create: `src/schema.ts`, `src/validate.ts`, `tests/validate.test.ts`, `tests/fixtures/minimal.json`

**Interfaces:**
- Produces (`schema.ts`):
  - `type Provider = "azure" | "aws" | "gcp" | "onprem" | "generic"`
  - `interface DiagramNode { id: string; label: string; icon: string; note?: string }` where `icon` is a catalog ID such as `azure.firewall`.
  - `interface DiagramGroup { id: string; label: string; provider: Provider; kind: string; children: string[]; note?: string }`; `children` are node or group IDs.
  - `interface DiagramEdge { id: string; from: string; to: string; label?: string; style?: "solid" | "dashed" }`
  - `interface Diagram { schemaVersion: 1; title: string; summary: string; requirements: string[]; useCases: string[]; nodes: DiagramNode[]; groups: DiagramGroup[]; edges: DiagramEdge[]; assumptions: string[]; risks: string[]; openQuestions: string[] }`
  - `const DiagramSchema: z.ZodType<Diagram>`
- Produces (`validate.ts`): `interface Issue { code: "dangling-edge" | "unknown-child" | "duplicate-id" | "cycle" | "unknown-icon" | "schema"; message: string; ref?: string }`; `validateDiagram(input: unknown, hasIcon: (id: string) => boolean): { ok: boolean; issues: Issue[]; diagram?: Diagram }`.
- `unknown-icon` is a warning-class issue: it does not set `ok` to false (the renderer falls back to a generic shape).

- [ ] **Step 1: Write failing tests:** minimal fixture validates `ok`; edge to a missing node gives `dangling-edge`; group child not defined gives `unknown-child`; two nodes with the same id give `duplicate-id`; a group containing itself gives `cycle`; icon rejected by `hasIcon` gives `unknown-icon` while `ok` stays true; non-object input gives `schema`.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement** both files; cycle detection by depth-first search over group children.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: diagram schema and validator`.

### Task 3: Icon catalog and first-run download

**Files:**
- Create: `src/icons/sources.json`, `src/icons/fetch.ts`, `src/icons/catalog.ts`, `src/icons/aliases.json`, `tests/icons.test.ts`, `tests/fixtures/packs/` (tiny fake packs of 3-4 SVGs per cloud)

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `interface IconSource { provider: "azure" | "aws" | "gcp"; url: string; format: "zip"; licenceUrl: string }`
  - `ensureIconPacks(opts: { cacheDir: string; sources: IconSource[]; fetchFn?: typeof fetch }): Promise<void>`: downloads and unpacks missing packs; throws `IconSetupError` with a message telling the user to connect to the internet and run `setup-icons` when the download fails and no cache exists.
  - `interface IconEntry { id: string; provider: Provider; label: string; file: string }`
  - `interface IconCatalog { resolve(idOrAlias: string): IconEntry | undefined; has(id: string): boolean; svg(id: string): string; list(provider?: Provider): IconEntry[] }`
  - `buildCatalog(packDir: string, aliasesPath: string): IconCatalog`: IDs derived from file names as `<provider>.<kebab-name>`; neutral shapes `generic.user`, `generic.internet`, `onprem.datacenter` are built in.
  - `defaultCacheDir(): string`: per-user cache folder, correct on Windows, macOS and Linux.

- [ ] **Step 1: Write failing tests:** against the fixture packs, `buildCatalog` resolves `azure.firewall` and the alias `Azure Firewall` to the same entry; `has("azure.nope")` is false; `generic.user` exists; `ensureIconPacks` with a `fetchFn` that rejects and an empty cache throws `IconSetupError` whose message contains `setup-icons`; with a populated cache it does not call `fetchFn`; a cache path containing spaces works.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** Before filling `sources.json`, read each vendor's current icon terms and download page (Microsoft Learn Azure Architecture Icons, aws.amazon.com/architecture/icons, cloud.google.com/icons). Record the real URLs and licence URLs. If a vendor's terms allow redistribution, note it in the README (Task 13) and still keep the downloader as the default path. Unzip with a pure-JS library (`fflate`). Seed `aliases.json` with about 150 common services per cloud after the real packs are installed.
- [ ] **Step 4: Run tests.** Expected: PASS. Then run `node dist/cli.js setup-icons` once for real (Task 9 wires it) and record how many icons each pack produced.
- [ ] **Step 5: Commit** `feat: icon catalog and pack download`.

### Task 4: Layout with ELK

**Files:**
- Create: `src/layout.ts`, `tests/layout.test.ts`, `tests/fixtures/nested.json`

**Interfaces:**
- Consumes: `Diagram` (Task 2).
- Produces: `interface Box { x: number; y: number; w: number; h: number }`; `interface Layout { width: number; height: number; nodes: Record<string, Box>; groups: Record<string, Box>; edges: Record<string, { x: number; y: number }[]>; numbering: Record<string, number> }`; `layoutDiagram(d: Diagram): Promise<Layout>`. `numbering` assigns 1..N to nodes in reading order, used by HTML and PPT explanations.
- Constants: node box 96x96 icon area plus label height; groups padded 24px; target aspect about 16:9 where the diagram allows.

- [ ] **Step 1: Write failing tests** with `nested.json` (management group > subscription > VNet > two subnets, 6 nodes, 5 edges): every node box lies inside its parent group box; no two sibling boxes overlap; every edge has at least 2 points; `numbering` values are unique and cover all nodes. A group with zero children still gets a non-zero box. A 120-node generated diagram finishes under 10 seconds with no `NaN` coordinates.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement** using `elkjs` layered algorithm with hierarchy handling set to include children, orthogonal edge routing, then convert ELK output to `Layout`.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: ELK layout for nested diagrams`.

### Task 5: SVG renderer

**Files:**
- Create: `src/svg.ts`, `tests/svg.test.ts`

**Interfaces:**
- Consumes: `Diagram`, `Layout`, `IconCatalog`.
- Produces: `interface RenderResult { svg: string; missingIcons: string[] }`; `renderSvg(d: Diagram, layout: Layout, catalog: IconCatalog, opts?: { showNumbers?: boolean }): RenderResult`. With `showNumbers` true, each node shows its `numbering` badge. The SVG includes a legend (providers present and edge styles) and a title.

- [ ] **Step 1: Write failing tests:** output parses as valid XML; contains each node label; contains the icon markup for a known icon unchanged (assert its path data appears verbatim); a node with an unknown icon renders a generic shape and its ID appears in `missingIcons`; a 200-character label is wrapped or truncated so its text stays within the node width; labels with `&`, `<` and CJK characters are escaped and present; group labels are drawn with the provider colour.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** Neutral palette; provider colour only on group borders; fixed font stack with sans-serif fallbacks; text wrapping by measured character width.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: SVG renderer with legend and generic fallback`.

### Task 6: PNG and JPEG export

**Files:**
- Create: `src/export/png.ts`, `src/export/jpeg.ts`, `tests/raster.test.ts`

**Interfaces:**
- Produces: `toPng(svg: string, opts?: { width?: number }): Promise<Buffer>` (default width 2400); `toJpeg(svg: string, opts?: { width?: number; quality?: number }): Promise<Buffer>` (default quality 90, white background).

- [ ] **Step 1: Write failing tests:** the PNG buffer starts with the PNG signature bytes and decodes to the requested width; the JPEG buffer starts with `FF D8`; JPEG has no transparent background (corner pixel is white).
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement** with `@resvg/resvg-wasm` (initialise the WASM once) and `jpeg-js` encoding the rendered pixels. Bundle a fallback font file or point resvg at system fonts, so text renders on all three operating systems.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: PNG and JPEG export`.

### Task 7: HTML export

**Files:**
- Create: `src/export/html.ts`, `tests/html.test.ts`

**Interfaces:**
- Consumes: `Diagram`, `Layout.numbering`, SVG from `renderSvg` with `showNumbers: true`.
- Produces: `toHtml(d: Diagram, svg: string, numbering: Record<string, number>): string`: one self-contained file, no external requests; diagram on the left; right panel with summary, numbered component notes, assumptions, risks and open questions; hovering or clicking a numbered component highlights its note (and the reverse).

- [ ] **Step 1: Write failing tests:** output contains no `http://` or `https://` resource references (`src=`, `href=`, `url(`); contains every assumption text; each numbered note matches its component's `numbering`; node labels containing `<script>` are escaped, not executed.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement** with a string template, inline CSS and a small vanilla script keyed on `data-node` attributes added by the SVG renderer.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: self-contained HTML export`.

### Task 8: PPTX export

**Files:**
- Create: `src/export/pptx.ts`, `tests/pptx.test.ts`

**Interfaces:**
- Produces: `toPptx(d: Diagram, png: Buffer, numbering: Record<string, number>): Promise<Buffer>`. Slides in order: title; requirements and use cases; architecture diagram (image, full slide, 16:9); component walkthrough (numbered, split across slides when more than 8 notes); security and compliance; cost and risks; assumptions and open questions; next steps. Slides whose source lists are empty are omitted.

- [ ] **Step 1: Write failing tests:** unzip the result and assert the slide count equals the expected count for the fixture; a diagram with no `risks` has no risks slide; 20 component notes produce 3 walkthrough slides; the diagram slide contains one image.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Implement** with `pptxgenjs` using a neutral layout; security and cost slide content comes from node/group notes and the `risks` list as set by the agents (Task 10).
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: PPTX export`.

### Task 9: CLI render pipeline and the Azure landing zone fixture

**Files:**
- Create: `tests/fixtures/azure-landing-zone.json`, `tests/e2e.test.ts`
- Modify: `src/cli.ts`

**Interfaces:**
- Consumes: everything above.
- Produces CLI commands: `setup-icons [--cache-dir <dir>]`; `validate <diagram.json>` (prints issues, exit 1 on `ok: false`); `render <diagram.json> --formats png,jpeg,html,pptx --out <dir> [--cache-dir <dir>]` writing `<out>/<slug>.<ext>`, and exit 0 with a printed list of missing icons if any.
- Output file names derive from the diagram title.

- [ ] **Step 1: Write failing tests:** `render` of the fixture to a temp folder whose path contains spaces writes all four files, each non-empty; the SVG intermediate is not left behind; `validate` on a file with a dangling edge exits 1 and names the edge; `render` with an unknown format exits non-zero with a helpful message; `render` with no cache and a failing download prints the setup message from Task 3 and not a stack trace.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3:** Hand-author `azure-landing-zone.json` to the first-slice size in Global Constraints (tenant root, platform and landing-zone management groups, identity/management/connectivity subscriptions, hub VNet with firewall, gateways and Bastion, spoke VNets, Log Analytics, Defender, Key Vault, policy assignments). Wire the pipeline in `cli.ts`.
- [ ] **Step 4: Run tests,** then open the PNG and PPTX produced from the fixture and check for overlap, crossings and 16:9 legibility. Record any layout fixes needed as additions to Task 4 tests and fix them here.
- [ ] **Step 5: Commit** `feat: render pipeline and Azure landing zone fixture`.

### Task 10: Specialist and composer agents

**Files:**
- Create: `cloud-architect/agents/network-topology.md`, `identity-security.md`, `compute-data.md`, `ops-cost-review.md`, `composer.md`, `renderer/tests/agents.test.ts`

**Interfaces:**
- Each specialist takes the confirmed requirements and use cases plus the list of catalog icon IDs (obtained by running `node dist/cli.js list-icons --provider <p>`, which this task adds to the CLI) and returns a JSON fragment: `{ nodes, groups, edges, assumptions, risks, openQuestions }` using the `Diagram` types.
- The composer merges fragments into one full `Diagram`, de-duplicates by ID, resolves conflicts, runs `validate`, and returns problems to the owning specialist once before failing.
- The `ops-cost-review` agent returns notes and risks only (it may flag, it may not delete other agents' components).

- [ ] **Step 1: Write failing tests** (structure checks only): each agent file has frontmatter with `name`, `description` and a tool list; each prompt names the output fragment keys; `list-icons --provider azure` prints one catalog ID per line and rejects an unknown provider.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Write the agent prompts.** Each prompt must state: use only catalog IDs; never invent services; state every assumption; keep notes to one or two sentences suited to a client audience. Add `list-icons` to the CLI.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: specialist and composer agents`.

### Task 11: Lead skills (`/architect` and export)

**Files:**
- Create: `cloud-architect/skills/architect/SKILL.md`, `cloud-architect/skills/export-diagram/SKILL.md`, `renderer/tests/skills.test.ts`

**Interfaces:**
- `architect` skill flow: gather requirements (target clouds, scale, compliance, connectivity, environments) with a small number of questions; restate and get confirmation; run the icon setup check; spawn the four specialists in parallel in one message; send fragments to the composer; validate; render the formats the user asked for (ask if unstated); save the diagram JSON and outputs to `diagrams/<slug>/` in the user's working directory; present the summary and assumptions in chat.
- `export-diagram` skill: re-render any saved `diagrams/<slug>/diagram.json` to other formats without agents; apply small edits by editing the JSON directly and re-validating; re-run specialists only when the user asks for a large change.

- [ ] **Step 1: Write failing tests:** both skill files have frontmatter `name` and `description`; the architect skill text mentions confirmation before spawning, all four specialist names, `validate` and `render`; the export skill mentions `diagram.json` and does not mention spawning specialists as the default path.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3: Write both skills.**
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: architect and export skills`.

### Task 12: AWS, GCP and multi-cloud coverage

**Files:**
- Create: `tests/fixtures/aws-three-tier.json`, `gcp-data-platform.json`, `multicloud-hybrid.json`, `tests/clouds.test.ts`
- Modify: `src/icons/aliases.json`, specialist agent prompts (cloud-specific landing-zone patterns)

**Interfaces:**
- Specialist prompts gain provider pattern sections: Azure (management groups, subscriptions, hub-and-spoke), AWS (Organizations, OUs, accounts, Control Tower, Transit Gateway), GCP (organization, folders, projects, Shared VPC).

- [ ] **Step 1: Write failing tests:** each new fixture validates with no `unknown-icon` issues against the real installed catalog and renders to all four formats; the multi-cloud fixture contains groups of at least three providers and its SVG uses each provider colour.
- [ ] **Step 2: Run tests.** Expected: FAIL.
- [ ] **Step 3:** Author the fixtures, extend aliases for AWS and GCP common services, update agent prompts.
- [ ] **Step 4: Run tests.** Expected: PASS; open the three outputs and check them visually.
- [ ] **Step 5: Commit** `feat: AWS, GCP and multi-cloud support`.

### Task 13: Docs, licence notes and plugin validation

**Files:**
- Create: `cloud-architect/README.md`, `cloud-architect/NOTICE.md`

- [ ] **Step 1:** Write the README: install, Node requirement, first-run icon download, `/architect` usage example, export formats, limits (neutral style, no IaC, no pricing). Write `NOTICE.md` with each vendor's icon terms link, attribution wording and a no-endorsement statement.
- [ ] **Step 2:** Run the `plugin-dev:plugin-validator` agent on `cloud-architect/` and fix every reported problem.
- [ ] **Step 3:** Run an end-to-end check in a fresh Claude Code session with the plugin loaded: give a paragraph of requirements for an Azure landing zone, confirm the specialists run in parallel, request PNG then PPT, and check the files and the explanation.
- [ ] **Step 4: Run** `npm test` in `renderer/`. Expected: all tests PASS.
- [ ] **Step 5: Commit** `docs: README, notices and plugin validation`.

---

## Self-Review Notes

- **Spec coverage:** formats (Tasks 6-9), clouds and multi-cloud (Tasks 3, 12), agents and orchestration (Tasks 10-11), icons and fallback (Tasks 3, 5), explanation and assumptions (Tasks 2, 7, 8, 10), change requests and resume (Task 11), licence notes (Tasks 3, 13), first-slice size (Task 9). Neutral style: Task 5 palette and Task 8.
- **Types:** `Diagram`, `Layout`, `IconCatalog` and `numbering` are defined once (Tasks 2-4) and used with the same names later.
- **Open build-time item:** the real icon download URLs and vendor terms are checked in Task 3 Step 3, not assumed here.
