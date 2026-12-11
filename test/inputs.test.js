import assert from "node:assert/strict";
import { test } from "node:test";
import { Failure } from "../src/failure.js";
import { parseHost, parseInputs } from "../src/inputs.js";

const env = (inputs) => ({
  INPUT_HOST: "https://app.kosli.com",
  INPUT_ORG: "my-org",
  "INPUT_SERVICE-ACCOUNT": "ci-reporter",
  ...inputs,
});

for (const [given, host] of [
  ["https://app.kosli.com", "https://app.kosli.com"],
  ["https://app.kosli.com/", "https://app.kosli.com"],
  ["  https://app.kosli.com  ", "https://app.kosli.com"],
  ["HTTPS://App.Kosli.com", "https://app.kosli.com"],
  ["https://kosli.example:8443", "https://kosli.example:8443"],
  ["http://localhost:8080", "http://localhost:8080"],
  ["http://localhost", "http://localhost"],
  ["http://127.0.0.1:8080/", "http://127.0.0.1:8080"],
]) {
  test(`host ${JSON.stringify(given)} is taken as ${host}`, () => {
    assert.equal(parseHost(given), host);
  });
}

for (const [given, why] of [
  ["", /empty entry/],
  ["   ", /empty entry/],
  ["app.kosli.com", /is not a URL/],
  ["http://app.kosli.com", /must start with https:\/\//],
  ["http://localhost.example.com", /must start with https:\/\//],
  ["http://127.0.0.2:8080", /must start with https:\/\//],
  ["ftp://app.kosli.com", /must start with https:\/\//],
  ["https://app.kosli.com/api/v2", /no path, query or fragment; write it as https:\/\/app\.kosli\.com$/],
  ["https://app.kosli.com//", /no path, query or fragment/],
  ["https://app.kosli.com?org=x", /no path, query or fragment/],
  ["https://app.kosli.com?", /no path, query or fragment/],
  ["https://app.kosli.com#top", /no path, query or fragment/],
  ["https://user:secret@app.kosli.com", /write it as https:\/\/app\.kosli\.com$/],
  ["https://app.kosli.com:443", /write it as https:\/\/app\.kosli\.com$/],
  ["https:app.kosli.com", /write it as https:\/\/app\.kosli\.com$/],
]) {
  test(`host ${JSON.stringify(given)} is refused`, () => {
    assert.throws(() => parseHost(given), (error) => error instanceof Failure && why.test(error.message));
  });
}

test("a comma-separated host is a list, in the order given", () => {
  const inputs = parseInputs(env({ INPUT_HOST: "https://app.kosli.com/ , http://localhost:9000" }));

  assert.deepEqual(inputs.hosts, ["https://app.kosli.com", "http://localhost:9000"]);
});

for (const host of ["", "https://app.kosli.com,", ",https://app.kosli.com", "https://a.example,,https://b.example"]) {
  test(`host list ${JSON.stringify(host)} is refused for its empty entry`, () => {
    assert.throws(() => parseInputs(env({ INPUT_HOST: host })), /host (is empty|has an empty entry)/);
  });
}

test("names are trimmed, and no duration means none is asked for", () => {
  const inputs = parseInputs(env({ INPUT_ORG: " my-org\n", "INPUT_SERVICE-ACCOUNT": " ci-reporter " }));

  assert.deepEqual(inputs, {
    hosts: ["https://app.kosli.com"],
    org: "my-org",
    serviceAccount: "ci-reporter",
    durationSeconds: undefined,
  });
});

test("a duration is a whole number of seconds", () => {
  assert.equal(parseInputs(env({ "INPUT_DURATION-SECONDS": " 900 " })).durationSeconds, 900);
});

for (const duration of ["0", "-5", "1.5", "1e3", "5m", "0x10", "99999999999999999999"]) {
  test(`duration-seconds ${JSON.stringify(duration)} is refused`, () => {
    assert.throws(
      () => parseInputs(env({ "INPUT_DURATION-SECONDS": duration })),
      /duration-seconds must be a positive whole number of seconds/,
    );
  });
}

for (const name of ["INPUT_ORG", "INPUT_SERVICE-ACCOUNT"]) {
  test(`${name} is required and must stay on one line`, () => {
    assert.throws(() => parseInputs(env({ [name]: "  " })), /is required/);
    assert.throws(() => parseInputs(env({ [name]: "one\ntwo" })), /must not contain control characters/);
  });
}
