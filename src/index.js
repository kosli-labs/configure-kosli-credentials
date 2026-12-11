// The composition root: the real edges, and nothing else.

import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { httpOver } from "./http.js";
import { run } from "./run.js";

process.exitCode = await run({
  env: process.env,
  http: httpOver(fetch),
  sleep,
  write: (line) => process.stdout.write(`${line}\n`),
  appendFile: (path, text) => appendFileSync(path, text, { encoding: "utf8" }),
  newDelimiter: () => `ghadelimiter_${randomUUID()}`,
});
