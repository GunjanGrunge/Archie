> Historical design document written under the working name "cloud-architect"; the product is now called Archie.

# Solution Architecture Diagram Plugin: Design

Date: 2026-12-09
Status: draft for approval

Legend: **[Decided]** = said by the user. **[My call]** = assumed by the author; the user has not confirmed it.

## 1. Intent

Solution architects spend hours drawing cloud architecture diagrams (for example an Azure landing zone) by hand and then re-explaining them to clients. This plugin lets an architect describe requirements and use cases to Claude Code and get back a client-ready architecture diagram, with an explanation, for Azure, AWS and GCP. It uses the official icon sets of each cloud.

**[Decided]**
- Users are solution architects who work interactively with the plugin.
- The plugin spawns multiple sub-agents that together produce the diagram from requirements and use cases.
- It covers Azure, AWS and GCP, using each provider's official service icons.
- Output is for presenting to clients, not for further editing in draw.io. Required formats are PNG, JPEG, HTML and PPT, produced on request from the same diagram.
- Output may include an explanation.

## 2. Goals

1. From requirements and use cases (typed or pasted), produce a correct, readable architecture diagram.
2. Use real official icons for the correct service, automatically; the architect never places icons.
3. Produce any requested format (PNG, JPEG, HTML, PPT) from one source diagram without redrawing or re-running the agents.
4. Provide a per-component and overall explanation: why the design is shaped this way, assumptions, risks, and open questions.
5. Support landing-zone style layouts (management groups/accounts/projects, hub-and-spoke, subscriptions/OUs/folders) as first-class patterns, plus general application architectures.
6. **[My call]** Allow multi-cloud and hybrid diagrams (e.g. Azure plus on-prem plus AWS) in one picture.

## 3. Non-goals

- Editing diagrams in draw.io, Visio or Lucidchart. Changes happen by telling the plugin what to change and re-exporting.
- Generating infrastructure-as-code, deploying anything, or reading a live cloud account.
- Exact pricing. Cost appears only as qualitative notes (cost drivers, rough tiers) unless the architect supplies figures.
- Being a general drawing tool for arbitrary non-cloud diagrams.

## 4. Anti-goals (failure even if it technically runs)

- Invented or misnamed services, or a wrong icon on a service. A diagram that is visually pretty but architecturally wrong is a failure.
- Cluttered output: overlapping boxes, crossing lines, unreadable labels at slide size.
- Altering, recoloring or distorting official icons, or implying the diagram is endorsed by a cloud vendor.
- Silent assumptions. Every assumption the agents make must appear in the explanation.

## 5. How it works (user-facing behaviour)

**[My call]** unless noted.

1. Architect invokes the plugin's main command/skill (working name `/architect`) and describes the need in their own words, or points to a requirements document.
2. The lead agent asks a small number of clarifying questions (target cloud(s), scale, compliance, connectivity, environments) and restates the requirements and use cases back for confirmation.
3. After confirmation it spawns specialist sub-agents in parallel. Suggested split: (a) network and topology, (b) identity, security and governance, (c) compute, data and integration, (d) operations, resilience and cost review. Each returns a structured fragment (components, groupings, connections, rationale, assumptions).
4. A composer agent merges the fragments into one diagram description, resolving conflicts and duplicates.
5. A validator checks the description (every service has a known icon, no dangling connections, no unknown groupings) and sends problems back to the right agent.
6. A renderer lays out the diagram and exports the formats requested. The architect can ask for more formats later, or ask for changes ("add a DR region", "move shared services to the hub"), which update the description and re-render.
7. Outputs land in a project folder (e.g. `diagrams/<name>/`) with the diagram description saved alongside, so work can be resumed.

## 6. Output formats

**[Decided]** PNG, JPEG, HTML, PPT, as requested, from the same diagram.

- **PNG / JPEG:** one-page diagram with legend, high resolution (suitable for slides and print). No explanation text unless asked.
- **HTML:** single self-contained file (no external network needed). Diagram plus numbered explanations; hovering or clicking a component highlights its note.
- **PPT:** short deck: title, requirements/use cases summary, the diagram slide, component walkthrough, security/compliance, cost and risks, next steps. The diagram itself is a high-quality image (or native shapes if feasible; builder's call).
- Visual direction shown to the user was three layouts (one-page image, HTML with side explanation, deck). The user chose "all three".

## 7. Icons

**[Decided]** Official AWS, Azure and GCP icon sets are used.

- Sources: Microsoft's Azure Architecture Icons (Microsoft Learn), AWS Architecture Icons (aws.amazon.com/architecture/icons), Google Cloud icons (cloud.google.com/icons).
- **[My call]** Icons are bundled in the plugin as SVG, with a catalog that maps a canonical service ID (e.g. `azure.firewall`, `aws.vpc`, `gcp.cloud-run`) plus aliases to the file. Agents refer only to catalog IDs, never file paths.
- Each vendor's icon terms of use must be checked and followed before bundling or redistributing; include attribution/licence notes in the plugin. If a vendor's terms prohibit redistribution, the plugin should instead download the pack on first use. This is a risk to resolve during planning, not something assumed here.
- Icons are used unmodified. Generic shapes (user, on-prem, internet) come from a small neutral set.

## 8. Technical choices (all **[My call]**; user said "use sensible defaults")

- **Form:** a Claude Code plugin: skills for the main workflow, sub-agent definitions for the specialists, and a bundled renderer tool the agents call.
- **One language for the renderer: TypeScript/Node.** Reason: the best options for each export format are in the same ecosystem.
- **Diagram description:** a JSON schema (components, groups/containers, connections, notes, provider, layout hints). This is the single source of truth.
- **Layout:** automatic layered/nested layout (ELK via `elkjs`) so containers like management groups, VNets and subnets nest properly and lines route cleanly.
- **Drawing:** layout output rendered to SVG with embedded icons; SVG is the master visual.
- **PNG/JPEG:** rasterised from SVG (e.g. `@resvg/resvg-js` or `sharp`).
- **HTML:** SVG inlined into a single file with explanation panel and small amount of vanilla JS.
- **PPT:** `pptxgenjs`.
- **Sub-agents:** Markdown agent definitions in the plugin, run in parallel by the lead skill.
- Alternatives considered and set aside: Mermaid/Graphviz (cannot use official icons well, limited nesting control), Python stack (fine, but weaker for pptx and HTML interactivity), draw.io files (user explicitly does not need them).

## 9. Constraints

- Works offline after first run (icons downloaded once, or bundled where the vendor terms allow), apart from Claude itself. See section 12.
- Must run on Windows (the user's files are on a Windows desktop via WSL) as well as Linux/macOS.
- Output must remain legible at 16:9 slide size.
- No cloud credentials required or requested.

## 10. Success

**[My call]** An architect can go from a paragraph of requirements to a client-presentable diagram in one session, ask for the deck, and the result needs no manual icon placement. A senior architect reviewing the output finds no wrong services or wrong icons, and the layout needs at most light tweaking via follow-up instructions.

## 10a. Calls made after reviewer questions (all **[My call]**)

- **Service accuracy:** the icon catalog is the allowed-service list. Agents may only reference catalog IDs. A service not in the catalog is drawn as a generic labelled shape and listed in the explanation as "no official icon". The catalog is generated from the full vendor packs, with a hand-curated alias layer (e.g. "Azure Firewall", "AzFW") for the roughly 150 most common services per cloud. The validator rejects unknown IDs and dangling connections.
- **First slice size:** an Azure landing zone of about 40-60 components, 3-4 levels of nesting (management group, subscription, VNet, subnet), and about 30 connections, legible at 16:9. Golden-image tests use this sample.
- **Runtime:** requires Node.js on the architect's machine. Dependencies are installed with npm at plugin setup. Prefer pure-JS or WASM dependencies (`elkjs`, `resvg-wasm`, `pptxgenjs`) to avoid native-module problems on Windows, Linux and macOS.
- **PPT:** the diagram is an image. The deck uses a clean neutral style. Neutral style only; branding is out of scope for the first release (section 12).
- **Multi-cloud:** supported in the first release. Each component and group carries its provider, so mixed diagrams need no extra work in the schema.
- **Changes and resume:** the lead agent edits the saved JSON for small changes and re-runs specialists only for large ones. Layout may reflow, but the schema supports optional ordering hints.
- **Explanations:** each agent returns an assumptions list, which the composer merges. The operations/cost review agent can flag content but the architect has the final say.

## 12. User decisions after review

**[Decided]**
- **Icons:** downloading the official icon packs on first run is acceptable. The plugin needs internet once, then works offline. If a vendor's terms allow bundling, the builder may bundle instead. This supersedes the "works offline after install" line in section 9, which now means "after first run".
- **Branding:** the PPT and other outputs use a neutral style for now. Custom branding or templates are out of the first release.

## 11. Left to the builder

- Exact sub-agent split and prompts; names of commands/skills.
- Diagram JSON schema details and the canonical icon ID scheme.
- Layout rules and visual style (colours, fonts, legend design), within the anti-goals above.
- Whether PPT diagram slide uses an image or native shapes.
- Build order; recommended: Azure landing-zone vertical slice end to end first, then AWS and GCP icon sets and patterns.
- Test strategy, including golden-image tests and a sample requirements set.
