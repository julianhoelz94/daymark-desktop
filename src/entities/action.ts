/** @file The first offline workflow separates meeting identity and task dates. */

/** Information entered before saving one meeting and its action. */
export interface Capture {
  meeting: string;
  reply: string;
  task: string;
  planned: string;
  due: string;
}

/** Persisted pair linked by meeting ID. Titles can repeat. */
export interface Action extends Capture {
  id: string;
  meetingId: string;
}

/** Requests accepted by the prototype's desktop bridge. */
export type Request =
  { kind: "list" } | { kind: "capture"; draft: Capture } | { kind: "move"; id: string; planned: string };

/** A window receives fresh committed rows after every request. */
export type Bridge = (request: Request) => Promise<Action[]>;
