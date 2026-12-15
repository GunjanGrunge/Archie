<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/archie-transparent-512.png">
    <img src="assets/archie-light-bg-transparent-512.png" alt="Archie logo" width="200">
  </picture>
</p>

<h1 align="center">Archie</h1>

Archie is a Claude Code plugin for solution architects. You describe the requirements; a small team of agents designs a cloud architecture for Azure, AWS, GCP, multi-cloud or hybrid estates, and exports it as PNG, JPEG, an interactive HTML page or a PowerPoint deck, drawn with the vendors' official icons.

The result is a first draft for an architect to review and refine. It is not a finished design and does not replace design review. This is an early release.

## Install

In Claude Code:

```
/plugin marketplace add GunjanGrunge/Archie
/plugin install archie@archie
```

To try it from a local clone without installing:

```
git clone https://github.com/GunjanGrunge/Archie.git
claude --plugin-dir Archie/plugins/archie
```

## Use

Ask for a solution architecture diagram in plain words, or run the skill:

```
/archie:architect Azure landing zone for Contoso: hub-and-spoke, an AKS-based
orders API behind Application Gateway with WAF, Key Vault, SQL with private
endpoints, ExpressRoute to a data centre, central logging. PNG and PowerPoint.
```

Archie asks a few questions, restates the requirements and waits for your confirmation, then runs specialist agents for network, identity and security, and compute and data, followed by an operations and cost review and a composer that merges the result. Everything is written to `diagrams/<slug>/` in your current folder: `diagram.json` (the source of every export), `requirements.md`, the agents' fragments, and the files for the formats you asked for.

For client slides where the full diagram is too dense, render one area only with `--view net`, `--view sec` or `--view app` (network, security, application). The PowerPoint deck is capped at 20 slides and, for diagrams with more than 30 nodes, adds a slide for each of the network, security and application views automatically. `/archie:export-diagram` re-exports an existing diagram.

## Requirements

- Claude Code.
- Node.js 20 or newer, with npm.
- Internet access once, on the first run: the plugin installs its renderer and downloads the official Azure, AWS and Google Cloud icon packs to a local cache. The icon packs are never bundled in this repository. After that it works offline, apart from the model conversation.

## Limits

- Early release. It has been exercised mainly by the maintainer, not widely tested against live models.
- The diagrams are first drafts. Check every component, connection and assumption before relying on them.
- Dense diagrams get small text; use the views above or ask for a simpler diagram.
- Some services have no official icon and are drawn as neutral shapes; the summary lists them.
- The agents have shell access and read text you provide. The defences are mitigations, not guarantees. See [SECURITY.md](SECURITY.md).

More detail (commands, icon packs, troubleshooting, how the agents work) is in [plugins/archie/README.md](plugins/archie/README.md).

## Licence

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). The logo and the name Archie are free to use under the same licence. Vendor icon sets are downloaded on your machine under their own terms; third-party notices are in [plugins/archie/NOTICE.md](plugins/archie/NOTICE.md).

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). To run the tests: `cd plugins/archie/renderer && npm ci && npm test`.
