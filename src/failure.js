// A reason to fail the step whose message was written by this action and is safe to
// show in a public log. Anything else that is thrown is a bug, and only its name is shown,
// because a library's message can quote the text it choked on (JSON.parse does).
export class Failure extends Error {
  constructor(message) {
    super(message);
    this.name = "Failure";
  }
}

// The one way the HTTP port fails: no answer came back (a network error or a timeout).
// The reason is a short code or phrase chosen by the adapter, never a library's message.
export class Unreachable extends Error {
  constructor(reason) {
    super(reason);
    this.name = "Unreachable";
  }
}
