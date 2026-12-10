import assert from "node:assert/strict";
import { test } from "node:test";
import { errorCommand, fileCommand, maskCommand, printable } from "../src/workflow.js";
import { readCommandFile } from "./support/world.js";

test("a command's data stays on one line, and a percent sign survives the trip", () => {
  assert.equal(errorCommand("50%\r\nof it"), "::error::50%25%0D%0Aof it");
  assert.equal(maskCommand("a%0Ab\nc"), "::add-mask::a%250Ab%0Ac");
});

test("entries are read back as written, whatever the values hold", () => {
  const text =
    fileCommand("ONE", "plain", "d1") +
    fileCommand("TWO", "first\nSNEAKY=1\n\nlast", "d2") +
    fileCommand("THREE", "x<<y", "d3") +
    fileCommand("expires-in", 300, "d4");

  assert.deepEqual(readCommandFile(text), {
    ONE: "plain",
    TWO: "first\nSNEAKY=1\n\nlast",
    THREE: "x<<y",
    "expires-in": "300",
  });
});

test("a value that holds its own delimiter is not written", () => {
  assert.throws(() => fileCommand("NAME", "before\nd1\nEVIL=1", "d1"), /contains the delimiter/);
});

test("control characters in a logged value are shown, not obeyed", () => {
  assert.equal(printable("a\nb\r\tc\u001b[31m\u2028d"), "a\\u000ab\\u000d\\u0009c\\u001b[31m\\u2028d");
  assert.equal(printable("repo:o/r:ref:refs/heads/fe\u00e2ture"), "repo:o/r:ref:refs/heads/fe\u00e2ture");
});
