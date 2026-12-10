import { Failure } from "./failure.js";
import { printable } from "./workflow.js";

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1"]);

// The runner passes each input as INPUT_<NAME>: upper-cased, spaces as underscores, and
// hyphens kept (so `service-account` arrives as `INPUT_SERVICE-ACCOUNT`).
function input(env, name) {
  return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
}

// Returns the canonical form of one host (scheme://name[:port]), or throws a Failure.
export function parseHost(entry) {
  const text = entry.trim();
  if (text === "") {
    throw new Failure("host has an empty entry; give one URL, or several separated by commas");
  }
  const stripped = text.endsWith("/") ? text.slice(0, -1) : text;
  const shown = `"${printable(text)}"`;
  let url;
  try {
    url = new URL(stripped);
  } catch {
    throw new Failure(`host ${shown} is not a URL; it should look like https://app.kosli.com`);
  }
  const local = url.protocol === "http:" && LOCAL_HOSTNAMES.has(url.hostname);
  if (url.protocol !== "https:" && !local) {
    throw new Failure(
      `host ${shown} must start with https:// ` +
        "(http:// is accepted for localhost and 127.0.0.1 only, for tests)",
    );
  }
  // The origin is all a host may be. Comparing the whole text with it refuses a path, a
  // query, a fragment, a user name and anything else in one go.
  if (stripped.toLowerCase() !== url.origin) {
    throw new Failure(
      `host ${shown} must be a scheme and a host name only, with no path, query or ` +
        `fragment; write it as ${url.origin}`,
    );
  }
  return url.origin;
}

function parseHosts(text, problems) {
  if (text === "") {
    problems.push("host is empty; give one URL, or several separated by commas");
    return [];
  }
  const hosts = [];
  for (const entry of text.split(",")) {
    try {
      hosts.push(parseHost(entry));
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      problems.push(error.message);
    }
  }
  return hosts;
}

function parseName(env, name, problems) {
  const value = input(env, name);
  if (value === "") {
    problems.push(`${name} is required`);
  } else if (CONTROL_CHARACTER.test(value)) {
    problems.push(`${name} must not contain control characters or line breaks`);
  }
  return value;
}

function parseDuration(text, problems) {
  if (text === "") return undefined;
  const seconds = Number(text);
  if (!/^[0-9]+$/.test(text) || !Number.isSafeInteger(seconds) || seconds < 1) {
    problems.push(
      `duration-seconds must be a positive whole number of seconds, not "${printable(text)}"`,
    );
    return undefined;
  }
  return seconds;
}

// Reads and validates every input before anything is sent anywhere. All the problems are
// reported together, so a workflow with two mistakes takes one run to fix, not two.
export function parseInputs(env) {
  const problems = [];
  const hosts = parseHosts(input(env, "host"), problems);
  const org = parseName(env, "org", problems);
  const serviceAccount = parseName(env, "service-account", problems);
  const durationSeconds = parseDuration(input(env, "duration-seconds"), problems);
  if (problems.length > 0) {
    throw new Failure(
      ["The inputs to configure-kosli-credentials are not valid:"]
        .concat(problems.map((problem) => `  - ${problem}`))
        .join("\n"),
    );
  }
  return { hosts, org, serviceAccount, durationSeconds };
}
