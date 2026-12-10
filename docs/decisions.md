# Decisions

The reasons behind this action that its code cannot give. One section per decision. Add to it
when a decision is made; a commit message is not a lasting record here.

## The exchange it speaks

The action implements one exchange, as the Kosli server defines it:

- GitHub's identity token comes from `GET $ACTIONS_ID_TOKEN_REQUEST_URL&audience=<host>` with
  `Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN`; the token is `.value` of the JSON.
- The exchange is `POST <host>/oauth/token`, form-encoded, with
  `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`, `assertion`, `org`, `service_account`
  and optionally `duration_seconds`.
- A grant is a 200 with `access_token`, `token_type` and `expires_in`.
- A refusal is a 400 with `error: invalid_grant`, and it is the same answer whatever the reason.
- An identity token is good for exactly one exchange.

## No runtime dependencies

The action handles a credential, so everything it loads is part of what a user has to trust. Node
24 has `fetch`, `URL`, `AbortSignal.timeout` and `node:test` built in, and writing a workflow
command or a `GITHUB_ENV` entry is a few lines (`src/workflow.js`). With no dependencies there is
no `node_modules` to commit, nothing to bundle, no lock file, and no supply chain to watch.

`kosli-dev/setup-cli-action` does it the other way: it depends on `@actions/core`,
`@actions/github` and `@actions/tool-cache`, commits neither `node_modules` nor `dist/` to its
branches, and has a release workflow that bundles everything with `ncc` into a `dist/` committed
onto each release tag. A branch of it is not usable as an action until its dependencies are
installed. Here every commit is usable as it stands.

Adding a dependency, including `@actions/core`, reverses this decision and brings the bundling
and release machinery with it.

## Only `sub`, `aud` and `iss` are ever printed

A trust rule on the Kosli side is written against the issuer and the claims of the identity
token, chiefly `sub`. Kosli does not say why it refused a token, so the user needs to see what
was presented. Those three claims are not secret and are enough to write or correct a rule.

The other claims (`actor`, `actor_id`, `sha`, `workflow`, `run_id` and more) name the person who
triggered the run and describe the run. The action is meant for public repositories too, whose
logs anyone can read, so it prints none of them. `claimsOf` in `src/exchange.js` returns only the
three, so no other claim can reach a message by accident.

## The `sub` is shown, never worked out

The action treats `sub` as opaque text and prints the one GitHub issued, on success as well as
on refusal, and the documentation tells users to copy it into their trust rule. It does not
build or check a `sub` from the repository and ref, because the format is not fixed. A
repository created, renamed or transferred after 15 July 2026, or opted in to GitHub's immutable
subject claims, has `repo:<owner>@<owner-id>/<repo>@<repo-id>:...` where older ones have
`repo:<owner>/<repo>:...`, and an organization or repository can change which claims make up
`sub`. The end-to-end job showed the first of these: this repository presents
`repo:kosli-labs@310659417/configure-kosli-credentials@1491590193:pull_request`.

## No token, or part of one, is ever logged

Both tokens are registered with `::add-mask::` the moment they arrive, before anything else is
done with them. The identity token is masked as well as the access token: until it is spent it
can be exchanged by whoever holds it.

Masking is only a net. The action never puts a token in a message in the first place:

- A response body is never printed. From a 4xx only the `error` and `error_description` fields
  are shown, and only when they are strings, cut to 300 characters, with control characters
  escaped. Some frameworks echo the rejected input in other fields of a validation error.
- `JSON.parse` quotes the text it could not read in its error message, so parse failures are
  caught where they happen and reported in the action's own words.
- An error the action did not expect is reported by its name (and error code) only, for the same
  reason.
- A network failure is described by its error code, not by the library's message.

## Every retry fetches a new identity token

The Kosli server accepts an identity token once. When an exchange times out or the connection
drops, the action cannot know whether the server consumed the token, so sending it again would be
refused as a replay and reported as a trust rule problem. An attempt is therefore always the
pair: a new identity token, then its one exchange. GitHub issues a new token for every request.

## What is retried

A network error, a timeout and a 5xx are retried, from either GitHub's endpoint or Kosli. A 4xx
is not: a 400 would be answered the same way again, and the others (401, 403, 404, 429) are not
going to change within seconds. A 2xx that cannot be used and a 3xx are not retried either.

## The retry and timeout numbers

Three attempts for each host, waiting 1 second and then 2 seconds between them, and a 10 second
timeout on each request (the body included). The numbers are `POLICY` in `src/run.js`.

They are small on purpose. The step sits in front of every Kosli command of a job, so a Kosli
outage should fail it in about a minute at worst (three attempts of two 10 second requests, plus
3 seconds of waiting) and not hold a runner for longer. Two retries are enough to ride out a
dropped connection or a restart behind a load balancer, which is what they are for. The waits
are fixed, with no jitter: an attempt costs a new identity token and one small request, and
there is no thundering herd to spread.

The numbers were chosen by judgement, not measured against the Kosli server.

## No output carries the token

The Kosli CLI reads the environment variable, so that is how the token is handed on. An output
would be a second copy of the secret, reachable through expressions that paste it into command
lines and into other actions' inputs. Nothing needs one yet, so there is none. The only output is
`expires-in`.

## The audience is the host URL

A Kosli instance accepts an identity token only when its `aud` is that instance's own URL. That
is what stops a token issued for one instance from being replayed at another. The action
therefore asks GitHub for a token whose audience is the host it is about to send it to, and with
several hosts each host gets its own token.

It is also why a host is reduced to its origin (`https://name[:port]`, lower case, no trailing
slash) and why anything more is refused instead of trimmed: a path, a query or a default port
written out would make the audience differ from what the instance expects, and the refusal that
followed would not say so.

## http is allowed for localhost only

The identity token and the access token travel in these requests, so the scheme must be
`https`. `http://localhost` and `http://127.0.0.1` are the exception because the tests and the
end-to-end job run a stand-in on the loopback interface, where there is no network to listen on.
No other name is accepted, including other loopback addresses.

## A redirect is not followed

`fetch` is called with `redirect: "manual"`. Following a 307 or 308 would send the form, with
the identity token in it, to wherever the answer pointed. A redirect fails the step with a
message saying to give the host's own URL.

## Several hosts: all or nothing, one at a time

The hosts are asked in order, one after another, and nothing is exported until every one has
granted a token. A partial export would leave `KOSLI_API_TOKEN` and `KOSLI_HOST` with different
numbers of entries, which the Kosli CLI matches by position. When a later host fails, the tokens
already granted by earlier hosts are masked and dropped; they cannot be revoked and expire on
their own.

`org`, `service-account` and `duration-seconds` are single values asked of every host. `KOSLI_ORG`
is a single value for the CLI, so a list of orgs would have nowhere to go.

`expires-in` is the smallest across hosts, because that is when the set of credentials stops
being whole.

## An access token must fit in a comma-separated list

An access token that contains a comma, white space or a control character is masked and refused.
It is exported as one item of a comma-separated value on one line, and such a token would break
the list or the line. A token from Kosli is not expected to look like that; the check is there so
that a wrong host answering 200 cannot write something unexpected into `GITHUB_ENV`.

## Writing to the runner's files

`GITHUB_ENV` and `GITHUB_OUTPUT` entries use the delimiter form with a random delimiter
(`ghadelimiter_<uuid>`, as `@actions/core` does), which a value cannot guess and so cannot end
early. The output is written before the environment file, so that if a write fails no token has
been exported. Both files, and the identity token variables, are checked for before any request
is made.

## Inputs are validated here, limits are left to Kosli

Everything that can be checked without the network is checked first, and all the problems are
reported together. `duration-seconds` is checked for being a positive whole number and no more:
the limit belongs to the trust rule (60 to 3600 today), and the server is the authority on it.
`org` and `service-account` are refused only when empty or holding control characters; what
makes a valid name is Kosli's to say.

## The refusal message

Every 400 gets the full message: what was asked for, the three claims, and each thing that can
cause a refusal, including the host itself (a wrong audience is refused like anything else). The
duration is listed as a thing to check only when one was asked for, because without one Kosli
chooses a duration the rule allows. The whole message is one `::error::` command, so it appears
as the step's annotation as well as in the log.

## Structure and tests

The code follows ports and adapters. `src/run.js` is the action between its edges; the
environment, the HTTP client, the clock, the log and the files are passed in, and
`src/index.js` is the only place that supplies the real ones. `src/inputs.js`,
`src/exchange.js`, `src/messages.js` and `src/workflow.js` are pure.

Tests use Node's own runner, so there are no development dependencies either. They check what
the action did with values (what it exported, masked and logged, and how many identity tokens it
asked for) against one in-memory stand-in (`test/support/world.js`) that behaves like the real
things: its Kosli refuses an identity token it has seen before, so reusing one fails a test
without any test asserting on calls. The real edges get their own tests against a `node:http`
server on a loopback port: `test/http.test.js` for the adapter and `test/index.test.js` for the
entry point run as a process.

The end-to-end job in `.github/workflows/test.yaml` runs the action with `uses: ./` against
`test/e2e/stub-kosli.js`. It is the only place a real GitHub identity token is used. The stub
does not verify the token's signature and knows nothing of trust rules. No job talks to a real
Kosli host.

## Not done yet

- **No release workflow and no tags.** `setup-cli-action`'s release workflow exists to build and
  commit `dist/`, and uses a Slack token and a shared notification action. There is nothing to
  build here, so a release is only a tag; how tags and a rolling major tag are made is undecided.
- **No job against a real Kosli host.** It needs a service account and a trust rule for this
  repository.
- **Linux only in CI.** The action uses nothing specific to an operating system, but it has not
  been run on Windows or macOS runners.
- **No proxy support.** Node's `fetch` does not read `HTTPS_PROXY` unless Node is told to
  (`NODE_USE_ENV_PROXY=1`), so a self-hosted runner that reaches the internet only through a
  proxy cannot use the action as it is. `@actions/http-client` handles proxies; doing the same
  here without a dependency is undecided.
- **The token is not renewed or removed.** There is no post step; the token expires on its own.
