// An in-memory stand-in for everything the action touches: GitHub's identity token
// endpoint, one or more Kosli hosts, the runner's command files, the log and the clock.
// Tests look at what the action did with these, in the order it did it (`journal`).

import { Unreachable } from "../../src/failure.js";

export const REQUEST_URL = "https://runner.github.test/idtoken?api-version=2.0";
export const REQUEST_TOKEN = "runner-request-token-5b1f";
export const SUB = "repo:octo-org/octo-repo:ref:refs/heads/main";
export const ISS = "https://token.actions.githubusercontent.com";

// Claims a real identity token carries that must never reach a log. Each value is unlike
// anything else in a test, so finding one in the output can only mean it leaked.
export const PRIVATE_CLAIMS = Object.freeze({
  actor: "mona-the-committer",
  actor_id: "7654321",
  sha: "f00dfacef00dfacef00dfacef00dfacef00dface",
  run_id: "998877665544",
  workflow: "Deploy The Private Thing",
  job_workflow_ref: "octo-org/octo-repo/.github/workflows/ship-it.yml@refs/heads/main",
});

const segment = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function jwt(claims, signature = "c2lnbmF0dXJlLW9mLXRoZS1pZGVudGl0eS10b2tlbg") {
  return `${segment({ alg: "RS256", typ: "JWT", kid: "test-key" })}.${segment(claims)}.${signature}`;
}

// Reads a GITHUB_ENV / GITHUB_OUTPUT file the way the runner does, for the delimiter form.
export function readCommandFile(text) {
  const entries = {};
  const lines = text.split("\n");
  if (lines.pop() !== "") throw new Error("a command file must end with a line break");
  for (let i = 0; i < lines.length; i++) {
    const at = lines[i].indexOf("<<");
    if (at < 1) throw new Error(`not a delimiter entry: ${lines[i]}`);
    const name = lines[i].slice(0, at);
    const delimiter = lines[i].slice(at + 2);
    const value = [];
    for (i++; lines[i] !== delimiter; i++) {
      if (i >= lines.length) throw new Error(`entry ${name} is never closed`);
      value.push(lines[i]);
    }
    entries[name] = value.join("\n");
  }
  return entries;
}

const json = (status, body) => ({ status, text: JSON.stringify(body) });

// What a Kosli host can be told to do with the next exchange it receives.
export const grant = (expiresIn = 300) => ({ grant: expiresIn });
export const refuse = () =>
  json(400, {
    error: "invalid_grant",
    error_description: "The identity token was not accepted for this service account.",
  });
export const answer = (status, text = "") => ({ status, text });
export const unreachable = (reason = "ECONNRESET") => ({ unreachable: reason });

export function world({ inputs = {}, env = {}, kosli = {}, github = [] } = {}) {
  const journal = [];
  const files = { "/runner/env": "", "/runner/output": "" };
  const identityTokens = [];
  const accessTokens = [];
  const exchanges = [];
  const spent = new Set();
  const githubScript = [...github];
  const kosliScripts = Object.fromEntries(
    Object.entries(kosli).map(([host, script]) => [host, [...script]]),
  );
  let delimiters = 0;

  function issueIdentityToken(url) {
    const audience = url.searchParams.get("audience");
    const token = jwt(
      { sub: SUB, aud: audience, iss: ISS, jti: `jti-${identityTokens.length + 1}`, ...PRIVATE_CLAIMS },
      Buffer.from(`signature-${identityTokens.length + 1}`).toString("base64url"),
    );
    identityTokens.push({ token, audience });
    return json(200, { value: token });
  }

  function exchange(host, request) {
    const form = Object.fromEntries(new URLSearchParams(request.body));
    exchanges.push({ host, form, headers: request.headers });
    const step = (kosliScripts[host] ?? []).shift() ?? grant();
    // As the server does: an identity token is good for one exchange, whatever came of it.
    if (spent.has(form.assertion)) return refuse();
    spent.add(form.assertion);
    if (step.unreachable) throw new Unreachable(step.unreachable);
    if (step.grant === undefined) return step;
    const accessToken = `kosli-access-token-${accessTokens.length + 1}-x9Qw`;
    accessTokens.push(accessToken);
    return json(200, { access_token: accessToken, token_type: "Bearer", expires_in: step.grant });
  }

  async function http(request) {
    journal.push({ http: request });
    const url = new URL(request.url);
    if (request.url.startsWith(`${REQUEST_URL}&`)) {
      if (request.method !== "GET" || request.headers.authorization !== `bearer ${REQUEST_TOKEN}`) {
        return answer(401);
      }
      const step = githubScript.shift();
      if (step?.unreachable) throw new Unreachable(step.unreachable);
      return step ?? issueIdentityToken(url);
    }
    if (request.method === "POST" && url.pathname === "/oauth/token") {
      return exchange(url.origin, request);
    }
    return answer(404);
  }

  const edges = {
    env: {
      INPUT_HOST: "https://app.kosli.com",
      INPUT_ORG: "my-org",
      "INPUT_SERVICE-ACCOUNT": "ci-reporter",
      "INPUT_DURATION-SECONDS": "",
      ACTIONS_ID_TOKEN_REQUEST_URL: REQUEST_URL,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN,
      GITHUB_ENV: "/runner/env",
      GITHUB_OUTPUT: "/runner/output",
      ...Object.fromEntries(
        Object.entries(inputs).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value]),
      ),
      ...env,
    },
    http,
    sleep: async (ms) => {
      journal.push({ sleep: ms });
    },
    write: (line) => {
      journal.push({ write: line });
    },
    appendFile: (path, text) => {
      journal.push({ append: path, text });
      files[path] = (files[path] ?? "") + text;
    },
    newDelimiter: () => `delimiter-${++delimiters}`,
  };

  return {
    edges,
    journal,
    identityTokens,
    accessTokens,
    exchanges,
    lines: () => journal.filter((event) => "write" in event).map((event) => event.write),
    // The log as a reader of it sees it: the runner consumes mask commands.
    log: () =>
      journal
        .filter((event) => "write" in event && !event.write.startsWith("::add-mask::"))
        .map((event) => event.write),
    sleeps: () => journal.filter((event) => "sleep" in event).map((event) => event.sleep),
    requests: () => journal.filter((event) => "http" in event).map((event) => event.http),
    exportedEnv: () => readCommandFile(files["/runner/env"]),
    outputs: () => readCommandFile(files["/runner/output"]),
  };
}

// Every string that would be a leak if it appeared in a log or an output: each token whole,
// each of a JWT's three parts, and the value of every claim that is not sub, aud or iss.
export function secretsOf(w) {
  const secrets = [REQUEST_TOKEN, ...w.accessTokens, ...Object.values(PRIVATE_CLAIMS)];
  for (const { token } of w.identityTokens) {
    secrets.push(token, ...token.split("."));
    secrets.push(JSON.parse(Buffer.from(token.split(".")[1], "base64url")).jti);
  }
  return secrets;
}
