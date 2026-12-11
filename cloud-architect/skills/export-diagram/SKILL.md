---
name: export-diagram
description: "Re-exports or converts a saved architecture diagram (diagrams/<slug>/diagram.json) to PNG, JPEG, HTML or PowerPoint, and applies small edits such as renaming, adding or removing a component. Use for requests like 'give me the deck', 'export as PNG' or 'remove the firewall'."
---

# Export and edit a saved diagram

A saved diagram lives in `diagrams/<slug>/diagram.json` in the user's working directory. This skill re-renders it and applies small edits. It runs the renderer's command-line tool (the launcher) directly and uses no agents unless the user approves a large change (see "Large changes").

The launcher is `${CLAUDE_PLUGIN_ROOT}/renderer/bin/cloud-architect.mjs` (replaced by the real absolute path when the skill loads; if the literal variable still shows, run `echo "$CLAUDE_PLUGIN_ROOT"` and build the path). Always run it as `node "<launcher>" <command> ...`. The first call on a new machine can take minutes (it installs the renderer and downloads the icon packs, needing the internet once), so pass Bash `timeout: 600000`. On exit code 3 or 4 explain plainly: connect to the internet and retry, or install Node 20 or newer.

Rules: never write outside `diagrams/<slug>/`; never invent icon IDs; never claim vendor endorsement; always run `validate` before `render`.

## Locate the diagram

1. If the user named a slug or a path, use it. Otherwise list `diagrams/*/diagram.json` (Glob). One match: use it. Several: ask which. None: tell the user there is no saved diagram and offer the `architect` skill.
2. Run `node "<launcher>" validate diagrams/<slug>/diagram.json`. If it reports errors, show them and stop (offer to fix them as an edit). Show warnings as they are.
3. Read the formats wanted (png, jpeg, html, pptx; any subset). Ask if unstated.

## Default path (no agents)

Use this for every export and every small edit. No agents are involved.

**Export only:**
1. Run `node "<launcher>" render diagrams/<slug>/diagram.json --formats <list> --out diagrams/<slug>/` with only the requested formats.
2. Read the printed output and report the file paths, plus any missing-icon or alias warning. If a PNG was written, ask the user to open it; do not claim it looks perfect. A first PowerPoint or HTML export should be opened once to check.

**Small edit** ("add a DR region", "move shared services into the hub", "rename X", "remove the firewall"; up to about 10 components added, removed or moved):
1. Copy `diagrams/<slug>/diagram.json` to `diagrams/<slug>/diagram.json.bak` (one rolling backup, overwrite it each time).
2. Make the change with the Edit tool on `diagram.json`; keep it valid JSON with the same shape: `nodes` (`id`, `label`, `icon`, optional `note`), `groups` (`id`, `label`, `provider`, `kind`, `children`), `edges` (`id`, `from`, `to`, optional `label`, optional `style` of `solid` or `dashed`) and the text lists. IDs are unique lowercase kebab-case. Every node sits in a group's `children` when it belongs to one; removing a component also removes its edges and its entry in `children`.
3. Icons: use exact catalog IDs only. Look each up with `node "<launcher>" list-icons --provider <azure|aws|gcp|onprem|generic> --query <one word>` and copy the ID as printed. If none fits, use a `generic.*` shape and add an assumption `no official icon: <name>`.
4. Add an assumption, risk or open question when the edit introduces one; update `summary` only if it is now wrong.
5. Run `validate`; fix errors with Edit (if you cannot, restore from `diagram.json.bak` and say so). Then `render` the formats the user wants (the same ones as before when they did not say).
6. Show what changed: list the components added, removed and renamed (label, id), edges changed, and any validation warnings. Mention that `diagram.json.bak` holds the previous version.

## Large changes

A new cloud, a new subsystem, or more than about 10 components is a design task, not an edit. Explain this to the user and ask first. If they agree, go back to the `architect` skill's flow but reuse what exists: keep `requirements.md` and the fragments in `diagrams/<slug>/fragments/`, update the confirmed requirements, then re-run only the relevant specialists (`network-topology`, `identity-security` or `compute-data`; then `ops-cost-review` if anything changed) with the existing fragments as context, and `composer` to merge again. Keep `diagram.json.bak` before the composer overwrites `diagram.json`. Then `validate`, `render` and show what changed as above.
