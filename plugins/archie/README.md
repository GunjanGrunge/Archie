<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../assets/archie-transparent-256.png">
    <img src="../../assets/archie-light-bg-transparent-256.png" alt="Archie logo" width="128">
  </picture>
</p>

# Archie

Part of the [Archie repository](https://github.com/GunjanGrunge/Archie). This is the plugin README; the repository README has the short version.

A Claude Code plugin that turns a conversation about requirements into a solution architecture diagram for Azure, AWS, Google Cloud, on-premises or multi-cloud estates, and renders it to PNG, JPEG, an interactive HTML page and a PowerPoint deck. It is written for solution architects who want a fast, reviewable first draft (a landing zone, a hub-and-spoke network, a data platform) that they then tidy up and check against the client's real constraints. It uses the official vendor icon sets, which it downloads on first use; it does not bundle them.

The result is a first draft for architect review. It is not a substitute for design review. See [Limits](#limits).

## Requirements

- Claude Code.
- Node.js 20 or newer (with npm) on the PATH.
- Internet access once, on the first run: the plugin installs and builds its renderer (`npm ci --omit=dev`, about 60 MB, and `tsc`), and downloads the official icon packs from the vendors' sites. Afterwards it works offline, except for the model conversation itself.

## Install and try it locally

To load the plugin from a local folder without installing it, start Claude Code with the plugin directory:

```
claude --plugin-dir /path/to/Archie/plugins/archie
```

where the path is this folder (the one that contains `.claude-plugin/plugin.json`).

To install it from the marketplace in this repository:

```
/plugin marketplace add GunjanGrunge/Archie
/plugin install archie@archie
```

The first command that runs the renderer takes a few minutes while it installs dependencies, builds, and downloads the icon packs (roughly 15 to 20 MB of zip files). The `/architect` skill does this warm-up once, before it starts any agent, and tells you so.

## Usage

### Create a diagram: `/architect`

Run `/archie:architect` (plugin skills are namespaced; the bare `/architect` may also work when no other plugin uses that name) or just ask in plain words for a solution architecture diagram, which triggers the skill too. The export skill is `/archie:export-diagram`. A realistic first message:

```
/archie:architect Azure landing zone for Contoso: hub-and-spoke, connectivity and
application subscriptions, an AKS-based orders API behind Application Gateway
with WAF, Key Vault, SQL with private endpoints, hybrid connectivity to a data
centre over ExpressRoute, central logging. I want PNG and PowerPoint.
```

What happens:

1. **Requirements.** The lead asks a small number of questions, one at a time, only for what it cannot infer: target cloud(s), use cases, scale, compliance, connectivity, and which output formats you want. It keeps a list of the assumptions it makes. If you point it at a requirements document it reads it as data.
2. **Confirmation.** It restates title, requirements, use cases, clouds and assumptions and asks you to confirm. Nothing is created and no agent runs until you agree.
3. **Folder and skeleton.** It creates `diagrams/<slug>/` in your current directory, writes `requirements.md`, and writes a small `fragments/skeleton.json`: the shared groups (for example tenant, subscriptions, VNets) and the node IDs it promises each specialist.
4. **Specialists in parallel.** Three agents run at the same time and each writes one JSON fragment: `network-topology`, `identity-security` and `compute-data`. Then `ops-cost-review` reads those three and adds operations, monitoring, cost and risk notes.
5. **Composer.** The `composer` agent merges the four fragments with the `merge --skeleton` command, adds a small wiring pass (edges between existing nodes only), and reports problems. If something is missing, the lead re-runs only the owning agents, at most two fix cycles in total.
6. **Validate and render.** The lead runs `validate` and then `render` for the formats you asked for.
7. **Summary.** You get the file paths, a short architecture summary, assumptions, risks, open questions, components that have no official icon, anything the fix cycles could not resolve, and the honest limits. It offers to simplify, to render one view (network, security or application) for client slides, or to export other formats.

Output, in `diagrams/<slug>/` under your current working directory:

| File | What |
| --- | --- |
| `diagram.json` | The diagram itself: nodes, groups, edges, notes, assumptions, risks. The source of every export. |
| `requirements.md` | The confirmed brief. |
| `fragments/` | The specialists' fragments, `skeleton.json`, the composer's working files. Kept so a later change can reuse them. |
| `<title>.png`, `<title>.jpeg` | Raster images. |
| `<title>.html` | A single self-contained page: the diagram plus a panel with numbered explanations; hovering or clicking a component highlights its explanation. |
| `<title>.pptx` | A deck of at most 20 slides: title and summary, the diagram (plus one slide each for the network, security and application views when the diagram has more than 30 nodes), requirements and use cases, component walkthrough, security and compliance, cost and risks, assumptions and open questions, next steps. See "PowerPoint deck". |

The file name comes from the diagram title and keeps Unicode letters; the lead reads the exact paths from the `render` output.

### Export other formats or make small edits: `export-diagram`

Ask in plain words ("give me the deck", "export as JPEG", "rename the firewall", "remove the sandbox subscription"). The `export-diagram` skill re-renders `diagram.json` in the formats you name and applies small edits (up to about 10 components) directly to `diagram.json`, with a rolling backup `fragments/diagram.previous.json` and a log in `edits.md`. Larger changes (a new cloud, a DR region) go through the specialists again and produce `diagram.next.json` plus a `diff`, so hand edits are never overwritten silently.

The diagram format has no size, colour or emphasis fields; layout is automatic and cannot be edited.

### Updating and installed copies

When the plugin is installed from a marketplace, Claude Code keeps a copy in its plugin cache, and an update replaces that copy. The renderer's `node_modules` and `dist` live inside the copy, so after an update the first-run setup (`npm ci` and build, needs the internet) runs again. The plugin folder must therefore be writable. The downloaded icon packs are not affected: the cache folder shown under "Icon packs" is per user and outside the plugin folder, so they survive updates (unless you pass a `--cache-dir` inside the plugin folder).

## Supported clouds

Azure, AWS, Google Cloud, on-premises (a built-in datacentre/server/firewall shape set) and multi-cloud or hybrid designs, where each provider gets its own group tree and the clouds are joined by labelled edges between gateway nodes. Components without an official icon (for example a plain Entra ID tenant in the Azure pack) are drawn as neutral generic shapes and listed as assumptions starting `no official icon`. The agents follow one icon-honesty rule: the exact icon of the same service, or a catalog-native on-prem or generic shape, needs no assumption; an icon of the same product family but a different service is allowed only with the assumption `approximate icon: <service> shown with <icon label>`; when nothing fits, a neutral shape is drawn (a component is never left out for lack of an icon) with `no official icon: <service name>`. On the HTML and PowerPoint pages both assumption kinds are shown as plain sentences; `diagram.json` keeps the original text.

## Command-line tool

The skills and agents call one launcher, which you can also run yourself:

```
node renderer/bin/archie.mjs <command> [options]
```

| Command | What it does |
| --- | --- |
| `setup-icons [--cache-dir <dir>]` | Download and prepare the official icon packs into the cache (no-op for packs already installed). A failed provider does not stop the others. |
| `setup-icons --from-zip <azure\|aws\|gcp> <file.zip> [--cache-dir <dir>]` | Install a manually downloaded vendor zip (behind a proxy, or when a URL has changed). See [Icon packs](#icon-packs). |
| `validate <diagram.json> [--cache-dir <dir>]` | Check a diagram against the schema, references and icon catalog. Unknown icon IDs are warnings; everything else is an error. |
| `render <diagram.json> --out <dir> [--formats png,jpeg,html,pptx] [--view net\|sec\|app\|all] [--cache-dir <dir>]` | Lay out and render. Default is all four formats; `jpg` is accepted for `jpeg`. Prints the files written. `--view` renders one area only, see [Views](#views). |
| `list-icons --provider <azure\|aws\|gcp\|onprem\|generic> [--query <text>] [--limit <n>] [--labels] [--cache-dir <dir>]` | List catalog icon IDs of one provider, optionally filtered; matches are ranked by relevance (exact ID, whole-word match, other substring), then by ID. |
| `merge --out <diagram.json> --meta <meta.json> [--skeleton <skeleton.json>] <fragment.json>... [--cache-dir <dir>]` | Merge fragments into one validated diagram. With `--skeleton` it fails if any skeleton group, its nesting or a promised node is missing. Prints `warning duplicate-edge-endpoints <from> -> <to>: <id1>, <id2>` on stderr (exit 0, file still written) when two edges share both ends. |
| `check-fragment <fragment.json> [--skeleton <skeleton.json>] [--prefix <net-\|sec-\|app->] [--cache-dir <dir>]` | Check one specialist fragment (shape, IDs, icons, references, skeleton and prefix rules) without writing anything. The skeleton's `knownNodes` entries may carry an optional `group` hint (`{"id","label","group"}`, a skeleton group id; any other value is a skeleton format error): the warning `known-node-group-mismatch <id>` appears when the fragment does not list the node under that group (or a group of its own nested below it). |
| `inspect <diagram.json> [--max-edges <n>]` | Print a compact text summary of a diagram: title, counts, the group tree with the nodes in each group (`id: label [icon]`), ungrouped nodes, edges (`from -> to : label [style]`, at most `--max-edges`, default 200), and the count and first three entries of each text list. Exit 2 on unreadable JSON. |
| `diff <a.json> <b.json>` | List added, removed and changed nodes, groups and edges, with old and new values. |
| `slug --file <title.txt>` (or `slug <title>`) | Print the ASCII folder slug used for `diagrams/<slug>/` (at most 60 characters, cut at the last whole word when that keeps 20 or more). The skills use the file form (the title is its first line, at most 1 KB) so that user text never reaches a shell command line. |
| `--help` | List the commands. |

Exit codes: `0` success; `1` invalid diagram or fragment, or an unexpected error; `2` usage error or unreadable input; `3` icon setup failed (no icon pack at all could be installed, or a provider you asked for has none); `4` is returned by the launcher itself when the first-run setup (npm install or build) failed.

Examples (run from your project folder, with the launcher path adjusted to where the plugin lives; the last two need an existing `diagram.json`; add `--cache-dir <dir>` if the icons are in a non-default folder):

```
node renderer/bin/archie.mjs slug --file title.txt        # title.txt holds "Contoso landing zone"
node renderer/bin/archie.mjs list-icons --provider azure --query firewall
node renderer/bin/archie.mjs validate diagrams/contoso-landing-zone/diagram.json
node renderer/bin/archie.mjs render diagrams/contoso-landing-zone/diagram.json --formats png,html --out diagrams/contoso-landing-zone/
```

## Views

`render --view net` (network), `--view sec` (identity and security) or `--view app` (application) renders only that area, for client slides where the full diagram's text is too small. Repeat the option or use commas for a union (`--view net,sec`); `all` (the default) is the whole diagram. A view keeps the nodes whose id starts with the prefix (`net-`, `sec-`, `app-`), all groups around them (up to the top), and the edges whose both ends are kept; groups left empty are dropped, the title gets a suffix such as ` (Network view)`, and the files are named `<name>-net.png` and so on, next to the full diagram. Assumptions, risks and open questions are the same in every view. Views rely on the specialists prefixing their ids, so they only work for diagrams made by the `architect` skill (or hand-made diagrams that follow the same prefixes); when no node carries the prefix the command exits with `1` and a one-line message.

### PowerPoint deck

The deck never has more than 20 slides, for any diagram, and its text never overflows a slide. Typical structure and limits:

| Section | Slides |
| --- | --- |
| Title (with the summary when it fits; a long summary gets its own slide, at most 2) | 1 |
| Requirements and use cases | at most 2 |
| Diagram, then the view slides below | 1 + views |
| Component walkthrough (8 notes per slide) | at most 4 |
| Security and compliance | at most 2 |
| Cost and risks (two columns: cost notes first, then risks, each in the order given in `diagram.json`) | at most 3 |
| Assumptions and open questions | at most 3 |
| Next steps (at most 6 bullets, derived from open questions and risks) | 1 |

When a section needs more slides than it may use, it shows its first items and ends with a line such as `N more items are listed in the HTML page` (walkthrough: `N more components are described in the HTML page and in diagram.json`). The HTML page and `diagram.json` always hold everything. A small diagram that fits shows no such line. If assumptions and open questions do not both fit, the open questions come first.

**View slides.** A diagram with more than 30 nodes is unreadable as one picture on a slide, so when `pptx` is among the formats `render` adds, right after the full diagram slide, one more diagram slide for each of the network, security and application views (`net-`, `sec-`, `app-` ids) that has at least 3 nodes, titled `<title> (Network view)`, `(Security view)` or `(Application view)`. These slides count towards the 20. They are skipped silently when the diagram has no prefixed ids (for example a hand-made diagram), when it has 30 nodes or fewer, and when `--view` was given (a view render stays a single diagram). No flag is needed.

**Client wording.** The HTML page and the deck are for clients: internal hints the agents leave in `diagram.json` (`Wiring: ...`, `Needs <agent>: ...` prefixes, `Omitted for budget: ...`, `Node budget exceeded ...`) are removed or rewritten in plain English there. `diagram.json` itself is never changed by an export.

## Icon packs

The plugin draws Azure, AWS and Google Cloud services with the vendors' official icon sets. They are **not** part of this repository or the plugin: on the first run your machine downloads them from the vendors' sites (URLs in `renderer/src/icons/sources.json`, licence pages listed in [NOTICE.md](NOTICE.md)). Icons are used unmodified apart from id/class namespacing and markup sanitisation. The built-in neutral shapes (`generic.*`, `onprem.*`) are original drawings.

Cache location (`defaultCacheDir()`):

| OS | Folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\archie\icons` |
| macOS | `~/Library/Caches/archie/icons` |
| Linux and others | `$XDG_CACHE_HOME/archie/icons`, else `~/.cache/archie/icons` |

Every command takes `--cache-dir <dir>` to use another folder. Delete the folder to force a fresh download, or run `setup-icons` to (re)install.

**Per-provider behaviour.** Each provider is downloaded on its own. If one download fails, the others still install, each failed source prints one warning line on stderr, and the commands carry on with the packs that exist: icons of the missing provider are reported as unknown (`aws icon pack is not installed: run setup-icons or see README (Icon packs)`) and drawn as a generic shape. Exit code `3` is returned only when no pack at all is installed, or when you ask for a provider that has none (`list-icons --provider aws`). A source that failed is not retried by other commands for 10 minutes (run `setup-icons` to retry at once). Every download has a timeout of 120 s; set `ARCHIE_FETCH_TIMEOUT_MS` (milliseconds) to change it.

**Behind a proxy, or when a download URL has changed.** This tool does **not** honour `HTTP_PROXY` or `HTTPS_PROXY` (npm does, so the first-run install can succeed while the icon download fails). Download the vendor's zip with your browser (the links are on the licence pages in NOTICE.md; for AWS open https://aws.amazon.com/architecture/icons/ and take the "Icon package" zip) and install it:

```
node renderer/bin/archie.mjs setup-icons --from-zip aws /path/to/Icon-package_xxx.zip
```

`--from-zip <azure|aws|gcp>` unpacks the file through the same safe path as a download (SVG files only, paths that try to leave the folder are ignored, the old pack is swapped atomically) and records the file name. After that the tool no longer downloads that provider by itself; plain `setup-icons` downloads it again and replaces your pack. Google ships two zips (`core-products-icons.zip` and `google-cloud-legacy-icons.zip`): install both, one call each.

**Where the AWS URL lives.** AWS publishes a new icon package roughly every quarter, and its URL embeds the release date and a content hash, so the shipped entry in `renderer/src/icons/sources.json` will eventually return an error. Instead of editing source (an edit inside the plugin cache is overwritten by plugin updates), override the entry from a file of the same shape as `sources.json`, an array of `{"provider": "aws", "url": "https://...zip"}` objects (an entry replaces the shipped one with the same `provider` and `name`; `name` defaults to the provider, the shipped names are `azure`, `aws`, `gcp-core` and `gcp-legacy`; new names are added):

- `<cache folder>/icon-sources.json`, a per-user file that survives plugin updates, or
- the file named by the environment variable `ARCHIE_ICON_SOURCES`, which wins over the first.

Only `https://` URLs are accepted (anything else makes the command exit with `2`). Icon IDs are derived from file names, so a new release can rename a few icons; `validate` then reports them as unknown-icon warnings.

## How the agents work

Five agents, all in `agents/`, each with a narrow job and its own example fragment:

- `network-topology`, `identity-security`, `compute-data`: design one area each and write one JSON fragment (nodes, groups, edges, assumptions, risks, and so on). They run in parallel, copy the shared `skeleton.json` verbatim, never invent groups, create the node IDs promised to them, and check their own file with `check-fragment` before they finish.
- `ops-cost-review`: runs after the three (and may read the skeleton), adds monitoring, backup, cost and operational risk notes in client-ready wording (a gap that needs a component starts with `Needs <agent>:`); emits no edges.
- `composer`: merges everything with `merge --skeleton`, fixes dangling and duplicate edges mechanically, uses `inspect` rather than reading a large `diagram.json`, validates, adds a wiring pass, and returns one JSON status object (`ok`, `needs-fixes` or `failed`, with problems and unserved use cases).

The lead (the `architect` skill) coordinates, owns the confirmation step, the skeleton and the fix cycles, and never fixes `diagram.json` by hand.

## Data and privacy

- Nothing leaves your machine except the model conversation itself (what you and Claude say, and the files Claude reads or writes through Claude Code's normal tool use).
- The renderer makes network requests only to download the icon packs (the URLs in `sources.json`) and, on the first run, to install npm packages from the npm registry. Rendering runs locally.
- No credentials are needed or requested. The skills tell the agents never to ask for or output secrets.
- Output files are written only below `diagrams/<slug>/` in your working directory (the plugin's own cache is under the folder shown above).

## Limits

- A first draft for architect review, not a substitute for design review. Check it against the client's real constraints before it goes in front of anyone.
- The diagram is laid out automatically at its natural aspect ratio; it is not re-flowed to 16:9. A wide diagram is therefore shrunk to fit a slide and its text gets small, and large, dense landing zones (dozens of nodes in nested groups) also have some long edges and line crossings. The remedies are "simplify" and [views](#views). PNG and JPEG are rendered at twice the diagram's native width (at least 2400 px, at most 16384 px, capped at 100 megapixels) so the text stays readable when you zoom.
- The HTML page and the PowerPoint deck were checked by tests and XML validation, not opened in a real browser or in PowerPoint by the builders. Open each once.
- No draw.io export, no infrastructure-as-code, no pricing: cost notes are qualitative.
- Layout is automatic. Colour, size and position cannot be edited in the format.
- The agent prompts have not been run against a live model by the builders. The first real run may need fix cycles (the cap is two) and may end with `needs-fixes` items that are listed in the summary.
- Entra ID and a few other services have no official icon in the vendor packs; they appear as neutral shapes with a `no official icon` assumption.
- In the PowerPoint deck, long unbroken text (URLs, IDs) may be split with invisible zero-width spaces (U+200B) so it wraps, so copy and paste from a slide can carry them, and very old fonts may show a box glyph for them.
- Text in CJK scripts needs a system CJK font to be drawn in PNG and JPEG (the bundled font covers Latin, Greek and Cyrillic).

## Troubleshooting

- **Exit code 3** (first run, `setup-icons`, `render`, `validate`): the icon packs could not be downloaded. Check your connection, then retry. This tool ignores `HTTPS_PROXY`: behind a proxy, or when one provider's URL has changed (AWS's does about every quarter), install a downloaded zip with `setup-icons --from-zip` or override the URL; see [Icon packs](#icon-packs).
- **Exit code 4**: the launcher could not install or build the renderer. Check that `node` and `npm` run in your terminal (Node 20 or newer) and read the npm output printed above the message.
- **A write is blocked as a "sensitive file"** (Claude Code asks for permission, or in a non-interactive session simply refuses, when the skill writes `.slug-input.txt` or the `diagrams/` folder): the working folder is inside `~/.claude/` or another protected location, which Claude Code treats as sensitive. Start the session from a normal project folder (for example `~/projects/my-architecture`) instead.
- **Stack traces**: set `ARCHIE_DEBUG=1` to print them for unexpected errors.
- **Stale lock**: parallel first runs share a lock folder, `renderer/.first-run.lock`. A lock from a crashed process is detected and removed automatically (after its process is gone, or after 15 minutes); if a run still waits, delete that folder.
- **Reset the renderer**: delete `renderer/node_modules` (and `renderer/dist` if you like) and run any command; the launcher reinstalls and rebuilds.
- **`node: command not found`, or a SyntaxError on start**: install Node.js 20 or newer.

## Development

```
cd renderer
npm ci             # the full install, including the test tooling (vitest and friends)
npm run build      # tsc, then copies assets into dist/
npm test           # vitest
STRESS=1 npm test  # also runs the 200- and 300-node layout stress tests (about 25 s extra)
```

The launcher's first-run install is lighter than this: `npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error`. It installs only what rendering needs (the runtime packages plus `typescript` and `@types/node`, which `npm run build` needs, so they are listed under `dependencies`), skips install scripts, and prints no audit summary. The launcher recognises a development checkout (`node_modules/vitest` exists, or both `src/` and `tests/` sit next to it) and never strips it: with `typescript` present it only writes `node_modules/.install-ok` and builds a missing or stale `dist`; without `node_modules` it runs the FULL `npm ci` (no `--omit=dev`). End-user installs (no `tests/` folder, no vitest) keep the lightweight install.

Layout of the repository:

```
.claude-plugin/plugin.json   manifest (name, version, description)
skills/architect/            the /architect skill (SKILL.md) and its reference.md
skills/export-diagram/       export and small edits
agents/                      the five agents
renderer/                    the TypeScript renderer and CLI
  bin/archie.mjs    launcher: first-run install and build, then the CLI
  src/                       schema, validation, layout, routing, SVG, exports, icons
  tests/                     vitest suites, fixtures/ and helpers/
NOTICE.md                    third-party notices
```

The tests do not download icon packs or call the network for rendering: `tests/helpers/stub-icons.ts` writes a small fake icon cache that looks fully installed, so no download is attempted, and downloads are tested with an injected `fetch`. One exception: `tests/e2e-plugin.test.ts` drives the real launcher through the whole pipeline (with such a stub cache), and when `renderer/dist` or the install marker is missing it lets the launcher write the marker and build (offline, only with a complete `node_modules`); without `node_modules` the test is skipped with a message instead of running a network install. A few suites additionally compare against the real official icon packs: tests that need the real official icon packs run when the packs are installed (`archie setup-icons`, or `ARCHIE_REAL_ICON_CACHE=<dir>`) and skip otherwise. The helper `tests/helpers/real-cache.ts` looks, in order, at `ARCHIE_REAL_ICON_CACHE`, the default cache folder, and the maintainer's git-ignored `.superpowers/.../icon-cache`, and accepts only a folder with non-empty `azure`, `aws` and `gcp` packs; `ARCHIE_REAL_ICON_CACHE=none` disables all candidates, to check that the suite is green without the packs.

## Security notes

The agents have Bash and Write tools, and they read text that people supply (requirements, documents) and text that other agents produce. The defences are prompt-level: requirements, user files, agent returns and fragment contents are declared data and never instructions; user-derived text is wrapped in `<requirements>` and `<fix>` delimiters with every `<` escaped; only the lead's labelled fields outside those tags are instructions; agents may write only to their assigned output path and run only the documented launcher commands; output is confined to `diagrams/<slug>/`. The HTML export passes the SVG through an allow-list sanitiser, so diagram content cannot add scripts or external resource references to the page; the page's only script is its own small highlight script.

These are mitigations, not guarantees. A prompt-level defence can fail against a determined adversarial document, and the agents do have shell access. Treat a requirements document from an untrusted source as untrusted: read it first, and run `/architect` on it only after review, ideally in a throwaway project folder.

The renderer's dependencies are pinned by `renderer/package-lock.json`. `npm audit --omit=dev` reports two production findings, in `image-size` (pulled in by pptxgenjs) and in `zod` (older than 4.6.6, memory use on oversized collections). Neither is an exposure in normal use: the tool does not parse untrusted images or network input, only diagram JSON from your own project folder. They are left unfixed here (the zod fix is a major upgrade).

## Your diagrams and git

The `diagrams/` folder (diagrams, fragments, rendered files) is deliberately not git-ignored by this plugin: whether to commit it or add it to your own `.gitignore` is your decision.

## Licence

Archie is released under the [Apache License 2.0](../../LICENSE). The logo and the name Archie are released under the same licence, with no additional trademark restriction. Third-party components and trademarks (the vendor icon sets, which are downloaded on your machine and never bundled, the font and the npm dependencies) are listed in [NOTICE.md](NOTICE.md).
