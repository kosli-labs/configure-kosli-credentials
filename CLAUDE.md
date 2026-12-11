# configure-kosli-credentials

A JavaScript GitHub Action (Node 24, ES modules) that exchanges a job's GitHub OIDC identity
token for a short-lived Kosli access token and exports it as `KOSLI_API_TOKEN`. Inputs and outputs
are in `action.yml`, user documentation in `README.md`, and the reasons behind the design in
`docs/decisions.md`. Read that file before changing behaviour, and add to it when a decision is
made: it is the lasting record, not the commit history.

## Layout

- `src/index.js`: the composition root. The only place that supplies the real environment,
  `fetch`, clock, stdout and files.
- `src/run.js`: the action between those edges, all of them passed in. Retries live here.
- `src/inputs.js`, `src/exchange.js`, `src/messages.js`, `src/workflow.js`: pure functions for
  validating inputs, building requests and reading answers, wording messages, and formatting
  workflow commands and command-file entries.
- `src/http.js`: the HTTP port over `fetch`.
- `test/support/world.js`: the in-memory stand-in for GitHub, Kosli, the runner's files, the log
  and the clock. `test/e2e/stub-kosli.js`: the Kosli stub the end-to-end job runs.

## Testing

- `npm test` runs `node --test` over `test/*.test.js`. There is nothing to install.
- Code is test-driven. A test must fail when behaviour changes; do not write tests that restate
  a constant. Tests check what the action did with values (exported, masked, logged, how many
  identity tokens it asked for) through the in-memory world, not which calls it made.
- A change to `src/http.js` or `src/index.js` is proven in `test/http.test.js` and
  `test/index.test.js`, which use a real `node:http` server on a loopback port.
- `.github/workflows/test.yaml` also runs the action (`uses: ./`) against the stub with a real
  GitHub identity token. No job talks to a real Kosli host.

## Rules

- **No dependencies**, runtime or development. No `node_modules`, no `dist/`, no lock file. If
  something seems to need `@actions/core` or any other package, stop and ask.
- **Never log a token or any part of one**, identity or access. Mask a token before doing
  anything else with it. Never print a response body, a library's error message, or any claim of
  an identity token other than `sub`, `aud` and `iss`. This repository's logs are public, and
  that goes for workflow steps as well as the action.
- **An identity token is good for one exchange.** Every retry fetches a new one.
- **Nothing is exported unless every host succeeded**, and no output carries the token.
- Source files are ASCII; write other characters as `\u` escapes.

## Conventions

- Commit messages have a title and a body: an imperative title starting with a capital letter,
  and a body that says why. Not Conventional Commits (this differs from `setup-cli-action`).
- Pin third-party actions in workflows to a full commit SHA with a `# vX.Y.Z` comment.
- Markdown wraps at column 100, except tables, URLs and code. Every file ends with a newline.
