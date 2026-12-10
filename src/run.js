// The action, between its edges. Everything it touches is passed in:
//
//   env                    the process environment (inputs and the runner's variables)
//   http(request)          sends { method, url, headers, body, timeoutMs } and resolves to
//                          { status, text }, or rejects with Unreachable when no answer came
//   sleep(ms)              waits between attempts
//   write(line)            one line to the step's log (which is also where workflow
//                          commands go)
//   appendFile(path, text) adds to one of the runner's command files
//   newDelimiter()         an unguessable delimiter for a command file entry
//
// It resolves to the step's exit code.

import {
  claimsOf,
  exchangeRequest,
  identityTokenRequest,
  readExchange,
  readIdentityToken,
} from "./exchange.js";
import { Failure, Unreachable } from "./failure.js";
import { parseInputs } from "./inputs.js";
import * as say from "./messages.js";
import { errorCommand, fileCommand, maskCommand } from "./workflow.js";

// Why these numbers: docs/decisions.md.
export const POLICY = Object.freeze({
  attempts: 3,
  backoffMs: Object.freeze([1000, 2000]),
  timeoutMs: 10000,
});

function readRunner(env) {
  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) throw new Failure(say.missingIdentityMessage());
  for (const name of ["GITHUB_ENV", "GITHUB_OUTPUT"]) {
    if (!env[name]) throw new Failure(say.missingRunnerFileMessage(name));
  }
  return { requestUrl, requestToken, envFile: env.GITHUB_ENV, outputFile: env.GITHUB_OUTPUT };
}

async function send(http, request, timeoutMs) {
  try {
    return await http({ ...request, timeoutMs });
  } catch (error) {
    if (error instanceof Unreachable) return error;
    throw error;
  }
}

const retry = (reason) => ({ kind: "retry", reason });

// One identity token and the one exchange it is good for.
// -> { kind: "granted", ... } | { kind: "retry", reason }, or throws a Failure.
async function attempt(host, inputs, runner, { http, write }, policy) {
  const tokenAnswer = await send(
    http,
    identityTokenRequest({
      requestUrl: runner.requestUrl,
      requestToken: runner.requestToken,
      audience: host,
    }),
    policy.timeoutMs,
  );
  if (tokenAnswer instanceof Unreachable) {
    return retry(say.githubUnreachableReason(tokenAnswer.message));
  }
  const issued = readIdentityToken(tokenAnswer);
  if (issued.kind === "retry") return retry(say.githubStatusReason(issued.status));
  if (issued.kind === "failed") throw new Failure(say.githubFailedMessage(issued.status));
  write(maskCommand(issued.token));
  const claims = claimsOf(issued.token);

  const answer = await send(
    http,
    exchangeRequest({ host, ...inputs, assertion: issued.token }),
    policy.timeoutMs,
  );
  if (answer instanceof Unreachable) return retry(say.kosliUnreachableReason(answer.message));
  const result = readExchange(answer);
  const secret = result.accessToken ?? result.unusableToken;
  if (secret !== undefined) write(maskCommand(secret));
  switch (result.kind) {
    case "granted":
      return { kind: "granted", host, claims, ...result };
    case "retry":
      return retry(say.kosliStatusReason(result.status));
    case "refused":
      throw new Failure(say.refusedMessage({ host, ...inputs, ...result, claims }));
    default:
      throw new Failure(say.unusableAnswerMessage({ host, status: result.status }));
  }
}

async function obtain(host, inputs, runner, edges, policy) {
  for (let number = 1; ; number++) {
    const outcome = await attempt(host, inputs, runner, edges, policy);
    if (outcome.kind === "granted") return outcome;
    if (number >= policy.attempts) {
      throw new Failure(
        say.gaveUpMessage({ host, attempts: policy.attempts, reason: outcome.reason }),
      );
    }
    const delayMs = policy.backoffMs[Math.min(number, policy.backoffMs.length) - 1];
    edges.write(
      say.retryLine({
        host,
        attempt: number,
        attempts: policy.attempts,
        reason: outcome.reason,
        delayMs,
      }),
    );
    await edges.sleep(delayMs);
  }
}

export async function run(edges, policy = POLICY) {
  const { env, write, appendFile, newDelimiter } = edges;
  try {
    const inputs = parseInputs(env);
    const runner = readRunner(env);

    // Every host is asked before anything is exported, so a failure leaves later steps
    // with no credentials at all and not with some of them.
    const grants = [];
    for (const host of inputs.hosts) {
      const grant = await obtain(host, inputs, runner, edges, policy);
      write(say.grantedLine({ ...grant, org: inputs.org, serviceAccount: inputs.serviceAccount }));
      grants.push(grant);
    }

    const exported = {
      KOSLI_API_TOKEN: grants.map((grant) => grant.accessToken).join(","),
      KOSLI_HOST: inputs.hosts.join(","),
      KOSLI_ORG: inputs.org,
    };
    const expiresIn = Math.min(...grants.map((grant) => grant.expiresIn));
    // The output first and the token last: if a write fails, no token has been exported.
    appendFile(runner.outputFile, fileCommand("expires-in", expiresIn, newDelimiter()));
    appendFile(
      runner.envFile,
      Object.entries(exported)
        .map(([name, value]) => fileCommand(name, value, newDelimiter()))
        .join(""),
    );
    write(say.exportedLine());
    return 0;
  } catch (error) {
    write(errorCommand(error instanceof Failure ? error.message : say.unexpectedMessage(error)));
    return 1;
  }
}
