// A stand-in for a Kosli host's token exchange, for the end-to-end job in
// .github/workflows/test.yaml. It checks that what the action sends is well formed and
// answers with a canned token; it knows nothing about orgs, service accounts or trust
// rules, and it does not check the identity token's signature.
//
//   node test/e2e/stub-kosli.js <own-url> <access-token> <expires-in>
//
// It refuses the service account named "not-trusted" the way Kosli refuses an identity
// token, so that the job can see the action fail.
//
// The job's log is public. This prints the claims sub, aud and iss and nothing else of a
// token.

import { createServer } from "node:http";

const [ownUrl, accessToken, expiresIn] = process.argv.slice(2);
if (!ownUrl || !accessToken || !expiresIn) {
  console.error("usage: stub-kosli.js <own-url> <access-token> <expires-in>");
  process.exit(2);
}

const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";
const ALLOWED_FIELDS = new Set(["grant_type", "assertion", "org", "service_account", "duration_seconds"]);
const spent = new Set();

function claimsOf(assertion) {
  const parts = assertion.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return undefined;
  try {
    const { sub, aud, iss } = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return { sub, aud, iss };
  } catch {
    return undefined;
  }
}

// What is wrong with a request, in words that never quote a token.
function problemsWith(request, form) {
  const problems = [];
  if (request.method !== "POST") problems.push(`the method is ${request.method}, not POST`);
  const contentType = request.headers["content-type"] ?? "";
  if (!contentType.startsWith("application/x-www-form-urlencoded")) {
    problems.push("the content type is not application/x-www-form-urlencoded");
  }
  for (const name of form.keys()) {
    if (!ALLOWED_FIELDS.has(name)) problems.push("there is a field the exchange does not have");
    if (form.getAll(name).length !== 1) problems.push("a field is given more than once");
  }
  if (form.get("grant_type") !== GRANT_TYPE) problems.push("grant_type is not the jwt-bearer grant");
  if (!form.get("org")) problems.push("org is missing");
  if (!form.get("service_account")) problems.push("service_account is missing");
  if (form.has("duration_seconds") && !/^[1-9][0-9]*$/.test(form.get("duration_seconds"))) {
    problems.push("duration_seconds is not a positive integer");
  }
  const claims = claimsOf(form.get("assertion") ?? "");
  if (claims === undefined) {
    problems.push("assertion is not a three-part JWT");
  } else {
    if (claims.aud !== ownUrl) problems.push(`aud is ${claims.aud}, not ${ownUrl}`);
    if (claims.iss !== GITHUB_ISSUER) problems.push(`iss is ${claims.iss}, not ${GITHUB_ISSUER}`);
    if (typeof claims.sub !== "string" || !claims.sub.startsWith("repo:")) {
      problems.push("sub is not a repository's");
    }
  }
  return problems;
}

function reply(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function exchange(request, body, response) {
  const form = new URLSearchParams(body);
  const problems = problemsWith(request, form);
  if (problems.length > 0) {
    console.log(`malformed exchange: ${problems.join("; ")}`);
    reply(response, 422, { error: "stub_found_request_malformed", error_description: problems.join("; ") });
    return;
  }
  const assertion = form.get("assertion");
  const { sub, aud, iss } = claimsOf(assertion);
  const asked =
    `org=${form.get("org")} service_account=${form.get("service_account")} ` +
    `duration_seconds=${form.get("duration_seconds") ?? "(none)"} sub=${sub} aud=${aud} iss=${iss}`;
  if (spent.has(assertion) || form.get("service_account") === "not-trusted") {
    console.log(`refused exchange: ${asked}`);
    reply(response, 400, {
      error: "invalid_grant",
      error_description: "The identity token was not accepted for this service account.",
    });
    return;
  }
  spent.add(assertion);
  console.log(`granted exchange: ${asked}`);
  reply(response, 200, {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: Number(form.get("duration_seconds") ?? expiresIn),
  });
}

const server = createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const { pathname } = new URL(request.url, ownUrl);
    if (pathname === "/ready") {
      reply(response, 200, { ready: true });
    } else if (pathname === "/oauth/token") {
      exchange(request, Buffer.concat(chunks).toString("utf8"), response);
    } else {
      console.log(`unexpected request: ${request.method} ${pathname}`);
      reply(response, 404, { error: "not_found" });
    }
  });
});

server.listen(Number(new URL(ownUrl).port), "127.0.0.1", () => {
  console.log(`stub of a Kosli token exchange listening as ${ownUrl}`);
});
