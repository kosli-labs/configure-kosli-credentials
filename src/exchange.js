// The two requests of the exchange and how their answers are read. Everything here is a
// pure function of its arguments: a request is a value for the HTTP port to send, and an
// answer is the `{ status, text }` the port returned.

const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer";

// A token that is exported as-is into KOSLI_API_TOKEN must survive being one item of a
// comma-separated list on one line.
const UNUSABLE_IN_A_TOKEN = /[\s,\u0000-\u001f\u007f]/;

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
  } catch {
    // The parser's message quotes the text it could not read, which here may be a token.
    return undefined;
  }
}

// GitHub's request for the job's identity token. The request URL the runner supplies
// already carries a query string, so the audience is appended to it.
export function identityTokenRequest({ requestUrl, requestToken, audience }) {
  return {
    method: "GET",
    url: `${requestUrl}&audience=${encodeURIComponent(audience)}`,
    headers: {
      accept: "application/json",
      authorization: `bearer ${requestToken}`,
    },
  };
}

// -> { kind: "issued", token } | { kind: "retry", status } | { kind: "failed", status }
export function readIdentityToken({ status, text }) {
  if (status >= 500) return { kind: "retry", status };
  if (status < 200 || status > 299) return { kind: "failed", status };
  const token = parseJsonObject(text)?.value;
  if (typeof token !== "string" || token === "") return { kind: "failed", status };
  return { kind: "issued", token };
}

export function exchangeRequest({ host, org, serviceAccount, durationSeconds, assertion }) {
  const form = new URLSearchParams({
    grant_type: GRANT_TYPE,
    assertion,
    org,
    service_account: serviceAccount,
  });
  if (durationSeconds !== undefined) form.set("duration_seconds", String(durationSeconds));
  return {
    method: "POST",
    url: `${host}/oauth/token`,
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  };
}

// -> { kind: "granted", accessToken, expiresIn }
//  | { kind: "refused", status, error, description }   a 4xx: Kosli said no; never retried
//  | { kind: "retry", status }                         a 5xx
//  | { kind: "failed", status, unusableToken }         any other answer, or a 2xx that
//                                                      could not be used
// `error` and `description` are the OAuth error fields when the body had them as strings.
// `unusableToken` is set when a 2xx carried something in `access_token` that cannot be
// exported, so that the caller can still mask it.
export function readExchange({ status, text }) {
  if (status >= 500) return { kind: "retry", status };
  if (status >= 400) {
    const body = parseJsonObject(text) ?? {};
    return {
      kind: "refused",
      status,
      error: typeof body.error === "string" ? body.error : undefined,
      description: typeof body.error_description === "string" ? body.error_description : undefined,
    };
  }
  if (status < 200 || status > 299) return { kind: "failed", status };
  const body = parseJsonObject(text) ?? {};
  const accessToken = body.access_token;
  const expiresIn = body.expires_in;
  if (typeof accessToken !== "string" || accessToken === "") return { kind: "failed", status };
  if (
    UNUSABLE_IN_A_TOKEN.test(accessToken) ||
    typeof expiresIn !== "number" ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0
  ) {
    return { kind: "failed", status, unusableToken: accessToken };
  }
  return { kind: "granted", accessToken, expiresIn };
}

// The three claims of an identity token that a trust rule is written against, and the only
// three this action ever reads. Every other claim stays inside this function: some of them
// name the person who triggered the run, and the log this ends up in may be public.
export function claimsOf(token) {
  const parts = String(token).split(".");
  if (parts.length !== 3) return {};
  const payload = parseJsonObject(Buffer.from(parts[1], "base64url").toString("utf8"));
  if (payload === undefined) return {};
  return { sub: payload.sub, aud: payload.aud, iss: payload.iss };
}
