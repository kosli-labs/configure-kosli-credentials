// Everything the action says, as pure functions from values to text. Nothing here is
// given a token: the only things that come from one are the three claims `claimsOf` returns.

import { printable } from "./workflow.js";

const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";
const LONGEST_SERVER_TEXT = 300;

function showClaim(value) {
  if (value === undefined) return "(not present)";
  return printable(typeof value === "string" ? value : JSON.stringify(value));
}

// Text a server chose, on its way into a log: kept to one line and a bounded length.
function showServerText(text) {
  const shown = printable(text);
  return shown.length > LONGEST_SERVER_TEXT ? `${shown.slice(0, LONGEST_SERVER_TEXT)}...` : shown;
}

function oauthError({ error, description }) {
  const parts = [error, description].filter((part) => part !== undefined).map(showServerText);
  return parts.length > 0 ? ` ${parts.join(": ")}` : "";
}

export function missingIdentityMessage() {
  return [
    "This job cannot ask GitHub for an identity token: ACTIONS_ID_TOKEN_REQUEST_URL and",
    "ACTIONS_ID_TOKEN_REQUEST_TOKEN are not set. Add this to the job (or to the workflow):",
    "",
    "    permissions:",
    "      id-token: write",
    "",
    "Naming any permission turns the others off, so keep the ones the job already relies on,",
    "such as `contents: read` for a checkout. GitHub does not give this permission to",
    "workflows run for a pull request from a fork.",
  ].join("\n");
}

export function missingRunnerFileMessage(name) {
  return `${name} is not set, so there is nowhere to export to. Is this running in GitHub Actions?`;
}

export function grantedLine({ host, org, serviceAccount, expiresIn, claims }) {
  return (
    `Kosli credentials from ${host}: org ${printable(org)}, ` +
    `service account ${printable(serviceAccount)}, expires in ${expiresIn} seconds, ` +
    `presented sub ${showClaim(claims.sub)}`
  );
}

export function exportedLine() {
  return "Exported KOSLI_API_TOKEN, KOSLI_HOST and KOSLI_ORG to the following steps of this job.";
}

export function retryLine({ host, attempt, attempts, reason, delayMs }) {
  return (
    `Attempt ${attempt} of ${attempts} for ${host} failed: ${reason}. ` +
    `Trying again in ${delayMs} ms with a new identity token.`
  );
}

export function gaveUpMessage({ host, attempts, reason }) {
  return (
    `No Kosli credentials from ${host} after ${attempts} attempts; the last one failed: ` +
    `${reason}. Nothing was exported.`
  );
}

export function githubUnreachableReason(reason) {
  return `GitHub's identity token endpoint could not be reached (${reason})`;
}

export function githubStatusReason(status) {
  return `GitHub's identity token endpoint answered HTTP ${status}`;
}

export function githubFailedMessage(status) {
  return (
    `GitHub did not issue an identity token: its endpoint answered HTTP ${status}` +
    (status >= 200 && status <= 299 ? " with no token in it" : "") +
    ". Nothing was exported."
  );
}

export function kosliUnreachableReason(reason) {
  return `the host could not be reached (${reason})`;
}

export function kosliStatusReason(status) {
  return `the host answered HTTP ${status}`;
}

export function unusableAnswerMessage({ host, status }) {
  const why =
    status >= 300 && status <= 399
      ? "Redirects are not followed, because the identity token would go with them; " +
        "give the host's own URL."
      : "That is not the answer of a Kosli token exchange; check the host.";
  return (
    `${host} answered HTTP ${status} to the token exchange, without a usable access token. ` +
    `${why} Nothing was exported.`
  );
}

// A 4xx. Kosli answers every refusal of an identity token with the same 400, so the help
// is a list of everything that can cause one, beside the values the user needs to compare.
export function refusedMessage({
  host,
  org,
  serviceAccount,
  durationSeconds,
  status,
  error,
  description,
  claims,
}) {
  const asked = [
    "Asked for:",
    `  host:             ${host}`,
    `  org:              ${printable(org)}`,
    `  service account:  ${printable(serviceAccount)}`,
    `  duration-seconds: ${durationSeconds ?? "not set (Kosli chooses)"}`,
  ];
  const presented = [
    "The identity token GitHub issued to this job says:",
    `  sub: ${showClaim(claims.sub)}`,
    `  aud: ${showClaim(claims.aud)}`,
    `  iss: ${showClaim(claims.iss)}`,
  ];
  if (status !== 400) {
    return [
      `Kosli at ${host} answered HTTP ${status}${oauthError({ error, description })} to the ` +
        "token exchange. A 4xx answer is not retried. Nothing was exported.",
      "",
      ...asked,
      "",
      "Check that the host is a Kosli instance that exchanges identity tokens.",
    ].join("\n");
  }
  const checks = [
    `  - the service account "${printable(serviceAccount)}" exists in the org ` +
      `"${printable(org)}" at ${host}`,
    `  - it has a trust rule whose issuer is ${GITHUB_ISSUER} and whose sub is exactly ` +
      "the sub above",
    "  - every other claim that rule names matches this job (other claims are not printed " +
      "here, because this log may be public)",
  ];
  if (durationSeconds !== undefined) {
    checks.push(
      `  - duration-seconds (${durationSeconds}) is not above the rule's max_duration_seconds`,
    );
  }
  checks.push(
    `  - ${host} is the URL that Kosli instance knows itself by, since it accepts a token ` +
      "only when aud is exactly that",
  );
  return [
    `Kosli at ${host} refused the identity token (HTTP 400${oauthError({ error, description })}). ` +
      "Nothing was exported.",
    "",
    ...asked,
    "",
    ...presented,
    "",
    "Kosli gives the same answer whatever the reason, and records the reason only in its own",
    "logs. Check that:",
    ...checks,
  ].join("\n");
}

export function unexpectedMessage(error) {
  const name = error instanceof Error ? error.name : typeof error;
  const code = typeof error?.code === "string" && /^[A-Z0-9_]+$/.test(error.code) ? error.code : "";
  return (
    `configure-kosli-credentials stopped on an unexpected ${printable(name)}` +
    (code === "" ? "" : ` (${code})`) +
    "; this is a bug in the action. Its message is withheld because it could quote a token."
  );
}
