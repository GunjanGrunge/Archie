---
name: architect
description: "Designs a cloud solution architecture (Azure, AWS, GCP, multi-cloud or hybrid, such as a landing zone) from requirements and renders it to PNG, JPEG, HTML and PowerPoint. Use when asked to create, design or draw a solution architecture or cloud architecture diagram, or run /architect."
---

# Architect: requirements to architecture diagram

You are the lead. You gather and confirm requirements, then coordinate five agents (`network-topology`, `identity-security`, `compute-data`, `ops-cost-review`, `composer`) that write JSON fragments, merge them into one `diagram.json`, and render it with the plugin's command-line tool (the launcher). The result is a first draft for an architect to review, never a finished design.

Hard rules:
- Never spawn an agent on an unconfirmed brief.
- Never write outside `diagrams/<slug>/` (the one exception: reading a requirements document the user points to).
- Never hand-edit `diagram.json` here; changes to a saved diagram go through the `export-diagram` skill.
- Never skip `validate`. Never invent icon IDs. Never claim vendor endorsement or affiliation. Never ask for credentials.
- Run the launcher only as `node "<launcher>" <command> ...`. Use absolute paths when talking to agents.

## Steps

1. **Gather requirements.** If the user gave enough, skip to step 2. Otherwise ask a SMALL number of questions, one at a time, and stop once you can design: target cloud(s) (Azure, AWS, GCP, multi, hybrid); what the system must do (use cases); scale and environments; compliance and security needs; connectivity (on-premises, internet-facing); OUTPUT formats wanted (any subset of png, jpeg, html, pptx; ask if unstated). If the user names a requirements document, read it. Do not interrogate: infer sensible defaults and keep a list of the assumptions you made.
2. **Confirm.** Restate the title, requirements, use cases, clouds and assumptions as a short list and ask for explicit confirmation. Change the brief until the user agrees. Do not continue, and do not run any agent, before that answer.
3. **Folder.** Pick the slug (kebab-case from the title). Create `diagrams/<slug>/fragments/` in the user's CURRENT working directory. Write `diagrams/<slug>/requirements.md` (title, requirements, use cases, clouds, assumptions made). If the folder already holds a `diagram.json`, ask whether to replace it or to use the `export-diagram` skill instead.
4. **Warm up once, before any agent.** The launcher is `${CLAUDE_PLUGIN_ROOT}/renderer/bin/cloud-architect.mjs`; this text is replaced by the real absolute path when the skill loads (if it still shows the literal variable, run `echo "$CLAUDE_PLUGIN_ROOT"` and build the path from that). Tell the user the first run may take a few minutes and needs the internet once (it installs and builds the renderer and downloads the official Azure, AWS and GCP icon packs). Then run, each with Bash `timeout: 600000`: `node "<launcher>" --help` and `node "<launcher>" list-icons --provider azure --query zzz-warmup` (no match on stderr is fine; this call only triggers the setup). On exit code 3 (icon packs could not be downloaded) or exit code 4 stop and explain plainly: connect to the internet and retry; install Node 20 or newer if Node is missing or too old; then run the step again. Do not continue without a working launcher.
5. **Skeleton.** Write `diagrams/<slug>/fragments/skeleton.json` in exactly the format of the example in `reference.md` (section "Skeleton file"). It holds only shared structure: canonical groups (Azure: tenant, management groups, subscriptions, VNets; AWS: organization, OUs, accounts, VPCs; GCP: organization, folders, projects, VPCs; plus an `onprem` group when needed) and `knownNodes`, the IDs you promise per owner prefix `net-`, `sec-`, `app-` (include `net-users` and `net-internet` where relevant). Keep it small. Check it by reading it back: valid JSON, every `children` entry is a group in the file, every known node id starts with `net-`, `sec-` or `app-`.
6. **Specialists.** Send ONE message with three Agent calls so `network-topology`, `identity-security` and `compute-data` run in parallel, each with the input in "Agent input contract" (`OUTPUT` is `<abs>/diagrams/<slug>/fragments/<agent>.json`). When all three have returned, spawn `ops-cost-review` with `FRAGMENTS` (the three paths) and its `OUTPUT`. If an agent fails or its fragment is invalid (run `node "<launcher>" check-fragment <file> --skeleton <skeleton> --prefix <its prefix>` to confirm when in doubt), re-run just that agent once with the error text appended. If it fails twice, stop and tell the user which part is missing.
7. **Composer.** Spawn `composer` with `FRAGMENTS` (all four), `META` and the launcher, then parse its reply as the single JSON object described in "Composer return". The cap is two fix cycles in total. On `needs-fixes`: re-run only the owning agents named in `problems`, once each (never the others), appending each entry's `problem` and `fix` text to its input (for `ops-cost-review` re-run it after the others), then re-run `composer` once. Count that as one cycle; after the second cycle stop fixing. Never paper over what is left: report it in step 9. Problems for `lead` and `status` `failed` are yours to resolve (usually the setup in step 4) or to explain.
8. **Validate and render.** Run `node "<launcher>" validate diagrams/<slug>/diagram.json` and fix nothing by hand: errors go back through step 7. Then run `node "<launcher>" render diagrams/<slug>/diagram.json --formats <list> --out diagrams/<slug>/` with the formats the user chose. The tool writes `<name>.<ext>` files and prints their paths, plus missing icons and alias warnings: read that output and use those paths.
9. **Present.** Give: the output file paths; a short summary of the architecture (5 to 8 bullets); the assumptions, risks and open questions from `diagram.json`; every entry of `unservedUseCases` and anything left in `problems`; every component with no official icon (assumptions starting `no official icon`) and any missing-icon or alias warning from `render`; and the honest limits: it is a first draft for architect review, to be checked against the client's real constraints, not a substitute for design review; the first PowerPoint and HTML export should be opened once to check them. If a PNG exists, tell the user to open it and look; do not claim it looks perfect. Offer next steps: change something (use the `export-diagram` skill) or export another format.

## Agent input contract

Every agent message is a list of labelled items. Paths are absolute. Specialists have no memory of this conversation, so include everything.

- `network-topology`: requirements, use cases, clouds (with region, scale, compliance), `launcher`, `OUTPUT`, `SKELETON`.
- `identity-security`: requirements, use cases, clouds, `launcher`, `OUTPUT`, `SKELETON`.
- `compute-data`: requirements, use cases, clouds, `launcher`, `OUTPUT`, `SKELETON`.
- `ops-cost-review`: requirements, use cases, clouds, `launcher`, `FRAGMENTS` (the three specialist fragment paths), `OUTPUT`.
- `composer`: `launcher`, `FRAGMENTS` (all four, as `agent: path` lines), `META` (title, summary, requirements, use cases: the confirmed text, unchanged), `OUTPUT` (`<abs>/diagrams/<slug>/diagram.json`), and the working folder `<abs>/diagrams/<slug>/fragments/compose`.

Field meanings: `launcher` is the absolute path from step 4. `OUTPUT` is the one file that agent writes. `SKELETON` is the path of `skeleton.json`. `FRAGMENTS` are files to read. `META` is the diagram's confirmed text.

## Composer return

The composer's reply is one JSON object with these keys, always all present (see `reference.md` for an example):
- `status`: `ok`, `needs-fixes` or `failed`. Any unserved use case and any `unknown-icon` warning make it `needs-fixes` (the file may still exist).
- `diagram`: path of the written `diagram.json`, or `null`.
- `counts`: `{beforeWiring, afterWiring}`, each with `nodes`, `groups`, `edges`; `null` if no merge succeeded.
- `warnings`: other merge warnings, as text.
- `notes`: wiring edges added, fixes made, files to keep.
- `problems`: entries `{agent, problem, fix}`; `agent` is a specialist name or `lead`.
- `unservedUseCases`: entries `{useCase, missing}`; each has a matching `problems` entry.

How to act on it: `ok` goes to step 8. `needs-fixes` follows step 7, grouping `problems` by `agent`. `failed` means resolve the `lead` problems, or tell the user plainly. If the reply is not valid JSON or lacks a key, ask the composer once to resend it as the object only. After the fix cycles are used up with `needs-fixes` still returned and a `diagram` path present, continue with steps 8 and 9 and list the remaining items honestly as unresolved.

## Notes

- Expect the diagram to need an architect's eye; do not claim certainty about sizing, price or compliance.
- The `render` command names files after the diagram title, so read the printed paths instead of guessing them.
- To change a finished diagram later, or to export other formats, use the `export-diagram` skill.
