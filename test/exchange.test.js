import assert from "node:assert/strict";
import { test } from "node:test";
import {
  claimsOf,
  exchangeRequest,
  identityTokenRequest,
  readExchange,
  readIdentityToken,
} from "../src/exchange.js";
import { jwt } from "./support/world.js";

const ok = (body) => ({ status: 200, text: JSON.stringify(body) });

test("the audience is appended to the runner's request URL, encoded", () => {
  const request = identityTokenRequest({
    requestUrl: "https://runner.test/token?api-version=2.0",
    requestToken: "t0ken",
    audience: "http://localhost:8080",
  });

  const url = new URL(request.url);
  assert.equal(url.searchParams.get("api-version"), "2.0");
  assert.equal(url.searchParams.get("audience"), "http://localhost:8080");
  assert.ok(request.url.endsWith("&audience=http%3A%2F%2Flocalhost%3A8080"));
});

test("form fields survive characters that mean something in a form", () => {
  const request = exchangeRequest({
    host: "https://app.kosli.com",
    org: "a&b=c",
    serviceAccount: "d e+f%",
    durationSeconds: 60,
    assertion: "h.p.s",
  });

  assert.deepEqual(Object.fromEntries(new URLSearchParams(request.body)), {
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: "h.p.s",
    org: "a&b=c",
    service_account: "d e+f%",
    duration_seconds: "60",
  });
});

test("only sub, aud and iss are read from an identity token", () => {
  const token = jwt({
    sub: "repo:o/r:pull_request",
    aud: "https://app.kosli.com",
    iss: "https://token.actions.githubusercontent.com",
    actor: "someone",
    repository_owner: "o",
    jti: "abc",
  });

  assert.deepEqual(claimsOf(token), {
    sub: "repo:o/r:pull_request",
    aud: "https://app.kosli.com",
    iss: "https://token.actions.githubusercontent.com",
  });
});

for (const [name, token] of [
  ["two parts", "aGVhZGVy.cGF5bG9hZA"],
  ["a payload that is not JSON", "aGVhZGVy.bm90LWpzb24.c2ln"],
  ["a payload that is not an object", `aGVhZGVy.${Buffer.from('"text"').toString("base64url")}.c2ln`],
  ["nothing", ""],
]) {
  test(`a token with ${name} has no claims to show`, () => {
    assert.deepEqual(claimsOf(token), {});
  });
}

test("GitHub's answer holds the token in `value`", () => {
  assert.deepEqual(readIdentityToken(ok({ value: "a.b.c" })), { kind: "issued", token: "a.b.c" });
});

for (const [name, response, kind] of [
  ["a 5xx", { status: 502, text: "" }, "retry"],
  ["a 4xx", { status: 401, text: "{}" }, "failed"],
  ["a 200 with no value", ok({ count: 1 }), "failed"],
  ["a 200 with an empty value", ok({ value: "" }), "failed"],
  ["a 200 that is not JSON", { status: 200, text: "<html>" }, "failed"],
]) {
  test(`GitHub answering ${name} is ${kind}`, () => {
    assert.equal(readIdentityToken(response).kind, kind);
  });
}

test("a grant is its token and how long it lasts", () => {
  const result = readExchange(ok({ access_token: "tok", token_type: "Bearer", expires_in: 300 }));

  assert.deepEqual(result, { kind: "granted", accessToken: "tok", expiresIn: 300 });
});

test("a refusal carries the OAuth error fields, when they are text", () => {
  const refusal = { status: 400, text: JSON.stringify({ error: "invalid_grant", error_description: "no" }) };
  assert.deepEqual(readExchange(refusal), {
    kind: "refused",
    status: 400,
    error: "invalid_grant",
    description: "no",
  });

  const odd = { status: 422, text: JSON.stringify({ error: { input: "a.b.c" }, detail: "a.b.c" }) };
  assert.deepEqual(readExchange(odd), {
    kind: "refused",
    status: 422,
    error: undefined,
    description: undefined,
  });
});

for (const [name, response, expected] of [
  ["a 500", { status: 500, text: "" }, { kind: "retry", status: 500 }],
  ["a 302", { status: 302, text: "" }, { kind: "failed", status: 302 }],
  ["a 200 that is not JSON", { status: 200, text: "tok" }, { kind: "failed", status: 200 }],
  ["a 200 with no token", ok({ expires_in: 300 }), { kind: "failed", status: 200 }],
  [
    "a token with no expiry",
    ok({ access_token: "tok" }),
    { kind: "failed", status: 200, unusableToken: "tok" },
  ],
  [
    "an expiry that is not a number",
    ok({ access_token: "tok", expires_in: "300" }),
    { kind: "failed", status: 200, unusableToken: "tok" },
  ],
  [
    "a token holding a line break",
    ok({ access_token: "tok\nKOSLI_HOST=x", expires_in: 300 }),
    { kind: "failed", status: 200, unusableToken: "tok\nKOSLI_HOST=x" },
  ],
]) {
  test(`Kosli answering ${name} is ${expected.kind}`, () => {
    assert.deepEqual(readExchange(response), expected);
  });
}
