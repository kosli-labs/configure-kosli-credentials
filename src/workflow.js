// GitHub's workflow commands and file commands, written by hand so that the action has no
// dependencies. The formats are GitHub's:
// https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands

// The data of a workflow command is one line; these three characters are how it carries
// a percent sign and line breaks.
export function escapeData(text) {
  return String(text).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

export function maskCommand(secret) {
  return `::add-mask::${escapeData(secret)}`;
}

export function errorCommand(message) {
  return `::error::${escapeData(message)}`;
}

// One entry for the GITHUB_ENV or GITHUB_OUTPUT file, in the delimiter form, which is the
// only form that cannot be broken by a value holding a line break. The delimiter must be
// unguessable, or a value could end its own entry early and start another.
export function fileCommand(name, value, delimiter) {
  const text = String(value);
  if (name.includes(delimiter) || text.includes(delimiter)) {
    throw new Error(`the value for ${name} contains the delimiter chosen for it`);
  }
  return `${name}<<${delimiter}\n${text}\n${delimiter}\n`;
}

// A value from outside (an input, a claim, a server's answer) on its way into a log line:
// control characters are shown as escapes so that it stays on its line and cannot begin a
// workflow command of its own.
export function printable(value) {
  return String(value).replace(
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
