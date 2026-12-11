// The HTTP port over fetch: the one place that touches the network.

import { Unreachable } from "./failure.js";

// A short, fixed description of why no answer came. A fetch failure's own message is not
// used: the code of its cause (ECONNREFUSED, ENOTFOUND, ...) says as much and is always
// safe to print.
function reasonFor(error, timeoutMs) {
  if (error?.name === "TimeoutError") return `no answer within ${timeoutMs} ms`;
  const code = error?.cause?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : "network error";
}

export function httpOver(fetchImplementation) {
  return async function http({ method, url, headers, body, timeoutMs }) {
    try {
      const response = await fetchImplementation(url, {
        method,
        headers,
        body,
        // A redirect is handed back as the answer it is. Following one would send the
        // identity token to wherever the answer pointed.
        redirect: "manual",
        // Covers the whole exchange, the body included.
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { status: response.status, text: await response.text() };
    } catch (error) {
      throw new Unreachable(reasonFor(error, timeoutMs));
    }
  };
}
