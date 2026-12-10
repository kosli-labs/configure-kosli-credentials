import assert from "node:assert/strict";
import { test } from "node:test";
import { Unreachable } from "../src/failure.js";
import { httpOver } from "../src/http.js";
import { listen, reply } from "./support/server.js";

const http = httpOver(fetch);

test("a request arrives as it was described, and the answer comes back as status and text", async (t) => {
  const server = await listen((request, response) => reply(response, 400, { error: "invalid_grant" }));
  t.after(server.close);

  const answer = await http({
    method: "POST",
    url: `${server.url}/oauth/token`,
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: "org=my-org&assertion=a.b.c",
    timeoutMs: 5000,
  });

  assert.deepEqual(answer, { status: 400, text: '{"error":"invalid_grant"}' });
  assert.equal(server.requests.length, 1);
  const [seen] = server.requests;
  assert.equal(seen.method, "POST");
  assert.equal(seen.path, "/oauth/token");
  assert.equal(seen.headers["content-type"], "application/x-www-form-urlencoded");
  assert.equal(seen.body, "org=my-org&assertion=a.b.c");
});

test("a server that does not answer in time is unreachable, not waited for", async (t) => {
  const server = await listen(() => {});
  t.after(server.close);

  await assert.rejects(
    http({ method: "GET", url: `${server.url}/slow`, headers: {}, timeoutMs: 100 }),
    (error) => error instanceof Unreachable && error.message === "no answer within 100 ms",
  );
});

test("an answer that starts and never finishes is cut off by the same timeout", async (t) => {
  const server = await listen((request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"access_token": "half-a-tok');
  });
  t.after(server.close);

  await assert.rejects(
    http({ method: "GET", url: `${server.url}/stall`, headers: {}, timeoutMs: 100 }),
    (error) => error instanceof Unreachable && error.message === "no answer within 100 ms",
  );
});

test("nothing listening is unreachable, described by its error code alone", async () => {
  const server = await listen(() => {});
  await server.close();

  await assert.rejects(
    http({ method: "GET", url: `${server.url}/`, headers: {}, timeoutMs: 5000 }),
    (error) => error instanceof Unreachable && error.message === "ECONNREFUSED",
  );
});

test("a redirect is handed back, and the request is not sent on to where it points", async (t) => {
  const server = await listen((request, response) => {
    if (request.path === "/oauth/token") {
      reply(response, 307, "", { location: "/elsewhere" });
    } else {
      reply(response, 200, { access_token: "from-elsewhere", expires_in: 300 });
    }
  });
  t.after(server.close);

  const answer = await http({
    method: "POST",
    url: `${server.url}/oauth/token`,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "assertion=a.b.c",
    timeoutMs: 5000,
  });

  assert.equal(answer.status, 307);
  assert.deepEqual(server.requests.map((request) => request.path), ["/oauth/token"]);
});
