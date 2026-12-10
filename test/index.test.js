// The action as the runner starts it: `node src/index.js` as a process of its own, with
// its inputs in the environment, real command files, and a real server on a loopback port
// playing both GitHub's identity token endpoint and a Kosli host.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { listen, reply } from "./support/server.js";
import { ISS, PRIVATE_CLAIMS, SUB, jwt, readCommandFile } from "./support/world.js";

const ENTRY_POINT = fileURLToPath(new URL("../src/index.js", import.meta.url));
const ACCESS_TOKEN = "access-token-from-the-local-server-7Hq";

async function startAction(t, { exchange }) {
  const identityTokens = [];
  const server = await listen((request, response) => {
    const url = new URL(request.path, "http://placeholder");
    if (url.pathname === "/idtoken") {
      const token = jwt(
        { sub: SUB, aud: url.searchParams.get("audience"), iss: ISS, ...PRIVATE_CLAIMS },
        `signature-${identityTokens.length + 1}`,
      );
      identityTokens.push(token);
      reply(response, 200, { value: token });
    } else {
      exchange(request, response);
    }
  });
  const directory = await mkdtemp(join(tmpdir(), "configure-kosli-credentials-"));
  t.after(async () => {
    await server.close();
    await rm(directory, { recursive: true });
  });
  const envFile = join(directory, "env");
  const outputFile = join(directory, "output");
  await writeFile(envFile, "");
  await writeFile(outputFile, "");

  const { code, stdout, stderr } = await new Promise((resolve) => {
    execFile(
      process.execPath,
      [ENTRY_POINT],
      {
        env: {
          PATH: process.env.PATH,
          INPUT_HOST: `${server.url}/`,
          INPUT_ORG: "my-org",
          "INPUT_SERVICE-ACCOUNT": "ci-reporter",
          "INPUT_DURATION-SECONDS": "120",
          ACTIONS_ID_TOKEN_REQUEST_URL: `${server.url}/idtoken?api-version=2.0`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner-request-token",
          GITHUB_ENV: envFile,
          GITHUB_OUTPUT: outputFile,
        },
        timeout: 20000,
      },
      (error, out, err) => resolve({ code: error ? error.code : 0, stdout: out, stderr: err }),
    );
  });
  return {
    server,
    identityTokens,
    code,
    stderr,
    lines: stdout.split("\n").filter((line) => line !== ""),
    exportedEnv: readCommandFile(await readFile(envFile, "utf8")),
    outputs: readCommandFile(await readFile(outputFile, "utf8")),
  };
}

test("the entry point exchanges the job's identity token and exports the credentials", async (t) => {
  const action = await startAction(t, {
    exchange: (request, response) =>
      reply(response, 200, { access_token: ACCESS_TOKEN, token_type: "Bearer", expires_in: 120 }),
  });

  assert.equal(action.code, 0, action.lines.join("\n"));
  assert.equal(action.stderr, "");
  assert.deepEqual(action.exportedEnv, {
    KOSLI_API_TOKEN: ACCESS_TOKEN,
    KOSLI_HOST: action.server.url,
    KOSLI_ORG: "my-org",
  });
  assert.deepEqual(action.outputs, { "expires-in": "120" });

  const [tokenRequest, exchange] = action.server.requests;
  assert.equal(tokenRequest.headers.authorization, "bearer runner-request-token");
  assert.equal(exchange.method, "POST");
  assert.equal(exchange.path, "/oauth/token");
  assert.equal(exchange.headers["content-type"], "application/x-www-form-urlencoded");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(exchange.body)), {
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: action.identityTokens[0],
    org: "my-org",
    service_account: "ci-reporter",
    duration_seconds: "120",
  });

  assert.deepEqual(action.lines, [
    `::add-mask::${action.identityTokens[0]}`,
    `::add-mask::${ACCESS_TOKEN}`,
    `Kosli credentials from ${action.server.url}: org my-org, service account ci-reporter, ` +
      `expires in 120 seconds, presented sub ${SUB}`,
    "Exported KOSLI_API_TOKEN, KOSLI_HOST and KOSLI_ORG to the following steps of this job.",
  ]);
});

test("the entry point fails the step and exports nothing when Kosli refuses", async (t) => {
  const action = await startAction(t, {
    exchange: (request, response) =>
      reply(response, 400, {
        error: "invalid_grant",
        error_description: "The identity token was not accepted for this service account.",
      }),
  });

  assert.equal(action.code, 1);
  assert.deepEqual(action.exportedEnv, {});
  assert.deepEqual(action.outputs, {});
  assert.equal(action.identityTokens.length, 1);
  assert.equal(action.lines.length, 2);
  assert.equal(action.lines[0], `::add-mask::${action.identityTokens[0]}`);
  assert.match(action.lines[1], /^::error::Kosli at http:\/\/127\.0\.0\.1:\d+ refused the identity token/);
  assert.ok(action.lines[1].includes(`sub: ${SUB}%0A`));
  for (const secret of [...action.identityTokens[0].split("."), ...Object.values(PRIVATE_CLAIMS)]) {
    assert.ok(!action.lines[1].includes(secret), `"${secret}" appears in the error`);
  }
});
