# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub security advisories: open the repository's Security tab and choose "Report a vulnerability". Do not open a public issue for a security problem.

## What exists, and its limits

Archie's agents have Bash and Write tools and read text that people supply (requirements, documents) and text that other agents produce. The defences are mitigations, not guarantees:

- Requirements, user files and agent output are declared data, never instructions, and user-derived text is wrapped in delimiters with `<` escaped. These are prompt-level defences and can fail against a determined adversarial document.
- Agents may write only to their assigned output path and run only the documented launcher commands; output is confined to `diagrams/<slug>/`.
- The HTML export passes the SVG through an allow-list sanitiser, so diagram content cannot add scripts or external resource references to the page.
- Downloaded icon packs are fetched over https from the vendors' sites and sanitised before use.

Treat a requirements document from an untrusted source as untrusted: read it first, and use it in a throwaway project folder. More detail is in the "Security notes" section of [plugins/archie/README.md](plugins/archie/README.md).
