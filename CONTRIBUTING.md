# Contributing

Issues and pull requests are welcome.

## Running the tests

```
cd plugins/archie/renderer
npm ci
npm run build
npm test
```

The tests use a small fake icon cache and do not download the vendor icon packs or call the network. A few suites compare against real icon packs only when a developer-only cache folder exists, and skip otherwise.

## Changing prompts (skills and agents)

The skills and agents in `plugins/archie/skills` and `plugins/archie/agents` are tested as text and by running their worked examples through the command-line tool.

- Examples in prompts must stay valid: every JSON example has to validate against the schema and every command has to run as written.
- Keep the worked examples tested. If you change an example, update the test that checks it; if you add one, add a test.
- Keep names and paths consistent: the plugin is `archie`, the launcher is `plugins/archie/renderer/bin/archie.mjs`, agents are referenced as `archie:<agent>`.
- Do not add vendor icons, fonts or other third-party files to the repository; record any new dependency or source in `plugins/archie/NOTICE.md`.

## Pull requests

Keep a change focused, run the full test suite, and describe what you changed and why. By contributing you agree that your contribution is licensed under the Apache License 2.0, as the rest of the project.
