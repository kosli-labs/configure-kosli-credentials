import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../src/run.js";
import {
  ISS,
  REQUEST_TOKEN,
  SUB,
  answer,
  grant,
  jwt,
  refuse,
  secretsOf,
  unreachable,
  world,
} from "./support/world.js";

const KOSLI = "https://app.kosli.com";
const EU = "https://eu.kosli.example";

function assertNothingExported(w) {
  assert.deepEqual(w.exportedEnv(), {});
  assert.deepEqual(w.outputs(), {});
}

// No token, no part of one and no claim but sub, aud and iss, anywhere a reader could see.
function assertNoLeak(w) {
  const visible = [...w.log(), JSON.stringify(w.outputs())];
  for (const secret of secretsOf(w)) {
    for (const text of visible) {
      assert.ok(!text.includes(secret), `"${secret}" appears in: ${text}`);
    }
  }
}

test("one host: the token, the host and the org are exported to later steps", async () => {
  const w = world();

  assert.equal(await run(w.edges), 0);

  assert.deepEqual(w.exportedEnv(), {
    KOSLI_API_TOKEN: w.accessTokens[0],
    KOSLI_HOST: KOSLI,
    KOSLI_ORG: "my-org",
  });
  assert.deepEqual(w.outputs(), { "expires-in": "300" });
});

test("the identity token is asked for with the host as its audience and sent once", async () => {
  const w = world();

  await run(w.edges);

  assert.deepEqual(w.identityTokens.map(({ audience }) => audience), [KOSLI]);
  const [tokenRequest, exchangeRequest] = w.requests();
  assert.equal(
    tokenRequest.url,
    "https://runner.github.test/idtoken?api-version=2.0&audience=https%3A%2F%2Fapp.kosli.com",
  );
  assert.equal(tokenRequest.headers.authorization, `bearer ${REQUEST_TOKEN}`);
  assert.deepEqual([tokenRequest.timeoutMs, exchangeRequest.timeoutMs], [10000, 10000]);
  assert.equal(exchangeRequest.url, "https://app.kosli.com/oauth/token");
  assert.equal(exchangeRequest.headers["content-type"], "application/x-www-form-urlencoded");
  assert.deepEqual(w.exchanges.map(({ form }) => form), [
    {
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: w.identityTokens[0].token,
      org: "my-org",
      service_account: "ci-reporter",
    },
  ]);
});

test("a duration is passed on when asked for, and the answer's expiry is the output", async () => {
  const w = world({ inputs: { "duration-seconds": "900" }, kosli: { [KOSLI]: [grant(900)] } });

  assert.equal(await run(w.edges), 0);

  assert.equal(w.exchanges[0].form.duration_seconds, "900");
  assert.deepEqual(w.outputs(), { "expires-in": "900" });
});

test("several hosts: each gets its own identity token, and the tokens keep the hosts' order", async () => {
  const w = world({
    inputs: { host: `${KOSLI}, ${EU}/` },
    kosli: { [KOSLI]: [grant(600)], [EU]: [grant(120)] },
  });

  assert.equal(await run(w.edges), 0);

  assert.deepEqual(w.identityTokens.map(({ audience }) => audience), [KOSLI, EU]);
  assert.deepEqual(
    w.exchanges.map(({ host, form }) => [host, form.assertion]),
    [
      [KOSLI, w.identityTokens[0].token],
      [EU, w.identityTokens[1].token],
    ],
  );
  assert.deepEqual(w.exportedEnv(), {
    KOSLI_API_TOKEN: `${w.accessTokens[0]},${w.accessTokens[1]}`,
    KOSLI_HOST: `${KOSLI},${EU}`,
    KOSLI_ORG: "my-org",
  });
  assert.deepEqual(w.outputs(), { "expires-in": "120" });
});

test("every token is masked before anything else is done with it", async () => {
  const w = world({ inputs: { host: `${KOSLI},${EU}` } });

  await run(w.edges);

  const tokens = [...w.identityTokens.map(({ token }) => token), ...w.accessTokens];
  assert.equal(tokens.length, 4);
  for (const token of tokens) {
    const firstUse = w.journal.findIndex((event) => JSON.stringify(event).includes(token));
    assert.deepEqual(w.journal[firstUse], { write: `::add-mask::${token}` });
  }
});

test("success says who the credentials are for and the sub presented, and nothing else of the token", async () => {
  const w = world({ inputs: { host: `${KOSLI},${EU}` }, kosli: { [EU]: [grant(60)] } });

  await run(w.edges);

  assert.deepEqual(w.log(), [
    `Kosli credentials from ${KOSLI}: org my-org, service account ci-reporter, ` +
      `expires in 300 seconds, presented sub ${SUB}`,
    `Kosli credentials from ${EU}: org my-org, service account ci-reporter, ` +
      `expires in 60 seconds, presented sub ${SUB}`,
    "Exported KOSLI_API_TOKEN, KOSLI_HOST and KOSLI_ORG to the following steps of this job.",
  ]);
  assertNoLeak(w);
});

test("a refusal fails the step, exports nothing and is not retried", async () => {
  const w = world({ kosli: { [KOSLI]: [refuse()] } });

  assert.equal(await run(w.edges), 1);

  assertNothingExported(w);
  assert.equal(w.identityTokens.length, 1);
  assert.equal(w.exchanges.length, 1);
  assert.deepEqual(w.sleeps(), []);
});

test("a refusal shows what was asked for, the three claims a rule is written against, and what to check", async () => {
  const w = world({
    inputs: { "duration-seconds": "1800" },
    kosli: { [KOSLI]: [refuse()] },
  });

  await run(w.edges);

  const log = w.log();
  assert.equal(log.length, 1, "the whole message is one error command");
  assert.ok(log[0].startsWith("::error::"));
  const message = log[0].slice("::error::".length).replaceAll("%0A", "\n");
  assert.equal(
    message,
    [
      `Kosli at ${KOSLI} refused the identity token (HTTP 400 invalid_grant: The identity ` +
        "token was not accepted for this service account.). Nothing was exported.",
      "",
      "Asked for:",
      `  host:             ${KOSLI}`,
      "  org:              my-org",
      "  service account:  ci-reporter",
      "  duration-seconds: 1800",
      "",
      "The identity token GitHub issued to this job says:",
      `  sub: ${SUB}`,
      `  aud: ${KOSLI}`,
      `  iss: ${ISS}`,
      "",
      "Kosli gives the same answer whatever the reason, and records the reason only in its own",
      "logs. Check that:",
      `  - the service account "ci-reporter" exists in the org "my-org" at ${KOSLI}`,
      `  - it has a trust rule whose issuer is ${ISS} and whose sub is exactly the sub above`,
      "  - every other claim that rule names matches this job (other claims are not printed " +
        "here, because this log may be public)",
      "  - duration-seconds (1800) is not above the rule's max_duration_seconds",
      `  - ${KOSLI} is the URL that Kosli instance knows itself by, since it accepts a token ` +
        "only when aud is exactly that",
    ].join("\n"),
  );
  assertNoLeak(w);
});

test("a refusal with no duration asked for does not blame the duration", async () => {
  const w = world({ kosli: { [KOSLI]: [refuse()] } });

  await run(w.edges);

  const [error] = w.log();
  assert.ok(error.includes("duration-seconds: not set (Kosli chooses)"));
  assert.ok(!error.includes("max_duration_seconds"));
});

for (const [name, failure, reason] of [
  ["a 5xx from Kosli", answer(503, "upstream unavailable"), "the host answered HTTP 503"],
  ["no answer from Kosli", unreachable("ECONNRESET"), "the host could not be reached (ECONNRESET)"],
]) {
  test(`${name} is retried with a new identity token`, async () => {
    const w = world({ kosli: { [KOSLI]: [failure] } });

    assert.equal(await run(w.edges), 0);

    assert.equal(w.identityTokens.length, 2);
    assert.deepEqual(
      w.exchanges.map(({ form }) => form.assertion),
      w.identityTokens.map(({ token }) => token),
    );
    assert.deepEqual(w.sleeps(), [1000]);
    assert.deepEqual(w.exportedEnv().KOSLI_API_TOKEN, w.accessTokens[0]);
    assert.equal(
      w.log()[0],
      `Attempt 1 of 3 for ${KOSLI} failed: ${reason}. ` +
        "Trying again in 1000 ms with a new identity token.",
    );
    assertNoLeak(w);
  });
}

test("a host that keeps failing is given up on after three attempts, with nothing exported", async () => {
  const w = world({ kosli: { [KOSLI]: [answer(503), answer(502), answer(500), grant()] } });

  assert.equal(await run(w.edges), 1);

  assert.equal(w.identityTokens.length, 3);
  assert.equal(w.exchanges.length, 3);
  assert.deepEqual(w.sleeps(), [1000, 2000]);
  assertNothingExported(w);
  assert.equal(
    w.log().at(-1),
    `::error::No Kosli credentials from ${KOSLI} after 3 attempts; the last one failed: ` +
      "the host answered HTTP 500. Nothing was exported.",
  );
});

for (const status of [401, 403, 404, 429]) {
  test(`a ${status} from Kosli is not retried`, async () => {
    const w = world({ kosli: { [KOSLI]: [answer(status, "no")] } });

    assert.equal(await run(w.edges), 1);

    assert.equal(w.exchanges.length, 1);
    assert.deepEqual(w.sleeps(), []);
    assertNothingExported(w);
    assert.ok(w.log()[0].startsWith(`::error::Kosli at ${KOSLI} answered HTTP ${status} `));
  });
}

test("a failure of GitHub's endpoint is retried, and its 4xx is not", async () => {
  const flaky = world({ github: [answer(503), unreachable("ETIMEDOUT")] });
  assert.equal(await run(flaky.edges), 0);
  assert.deepEqual(flaky.sleeps(), [1000, 2000]);
  assert.equal(flaky.exchanges.length, 1);

  const denied = world({ github: [answer(403, "no")] });
  assert.equal(await run(denied.edges), 1);
  assert.equal(denied.requests().length, 1);
  assert.deepEqual(denied.log(), [
    "::error::GitHub did not issue an identity token: its endpoint answered HTTP 403. " +
      "Nothing was exported.",
  ]);
});

test("when a later host fails, the earlier host's token is not exported either", async () => {
  const w = world({ inputs: { host: `${KOSLI},${EU}` }, kosli: { [EU]: [refuse()] } });

  assert.equal(await run(w.edges), 1);

  assert.equal(w.accessTokens.length, 1, "the first host did grant a token");
  assertNothingExported(w);
  assertNoLeak(w);
});

test("without the id-token permission it says how to grant it, and asks nobody for anything", async () => {
  for (const missing of ["ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN"]) {
    const w = world({ env: { [missing]: undefined } });

    assert.equal(await run(w.edges), 1);

    assert.deepEqual(w.requests(), []);
    assertNothingExported(w);
    const [error] = w.log();
    assert.match(error, /^::error::/);
    assert.match(error, /permissions:%0A {6}id-token: write/);
  }
});

test("invalid inputs are all reported, before any request is made", async () => {
  const w = world({
    inputs: { host: "http://kosli.example,", org: "", "duration-seconds": "5m" },
  });

  assert.equal(await run(w.edges), 1);

  assert.deepEqual(w.requests(), []);
  assertNothingExported(w);
  const [error] = w.log();
  for (const expected of [
    'host "http://kosli.example" must start with https://',
    "host has an empty entry",
    "org is required",
    'duration-seconds must be a positive whole number of seconds, not "5m"',
  ]) {
    assert.ok(error.includes(expected), `missing: ${expected}`);
  }
});

test("a 200 that is not the exchange's answer fails without quoting it or retrying", async () => {
  const stray = jwt({ sub: "someone-else", secret_claim: "stray-claim-value" }, "stray-signature");
  const w = world({ kosli: { [KOSLI]: [answer(200, stray)] } });

  assert.equal(await run(w.edges), 1);

  assert.equal(w.exchanges.length, 1);
  assertNothingExported(w);
  assert.deepEqual(w.log(), [
    `::error::${KOSLI} answered HTTP 200 to the token exchange, without a usable access token. ` +
      "That is not the answer of a Kosli token exchange; check the host. Nothing was exported.",
  ]);
});

test("an access token that could not be one item of a comma-separated list is masked and refused", async () => {
  const body = JSON.stringify({ access_token: "two,tokens", token_type: "Bearer", expires_in: 300 });
  const w = world({ kosli: { [KOSLI]: [answer(200, body)] } });

  assert.equal(await run(w.edges), 1);

  assert.ok(w.lines().includes("::add-mask::two,tokens"));
  assert.ok(w.log().every((line) => !line.includes("two,tokens")));
  assertNothingExported(w);
});

test("a redirect is not followed and says why", async () => {
  const w = world({ kosli: { [KOSLI]: [answer(307)] } });

  assert.equal(await run(w.edges), 1);

  assert.equal(w.exchanges.length, 1);
  assert.match(w.log()[0], /answered HTTP 307 .* Redirects are not followed/);
});

test("a server's error text cannot start a line or a workflow command of its own", async () => {
  const body = JSON.stringify({ error: "invalid_grant", error_description: "no\n::add-mask::x" });
  const w = world({ kosli: { [KOSLI]: [answer(400, body)] } });

  await run(w.edges);

  assert.equal(w.lines().filter((line) => line.startsWith("::add-mask::")).length, 1);
  assert.ok(w.log()[0].includes("invalid_grant: no\\u000a::add-mask::x"));
});

test("a bug is reported by name only, and a failed write leaves no token exported", async () => {
  const w = world();
  const appendFile = w.edges.appendFile;
  w.edges.appendFile = (path, text) => {
    if (path === w.edges.env.GITHUB_OUTPUT) {
      throw Object.assign(new Error(`cannot write ${w.accessTokens[0]}`), { code: "EACCES" });
    }
    appendFile(path, text);
  };

  assert.equal(await run(w.edges), 1);

  assert.deepEqual(w.exportedEnv(), {});
  assert.equal(
    w.log().at(-1),
    "::error::configure-kosli-credentials stopped on an unexpected Error (EACCES); this is a " +
      "bug in the action. Its message is withheld because it could quote a token.",
  );
  assertNoLeak(w);
});
