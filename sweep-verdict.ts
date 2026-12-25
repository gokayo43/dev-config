/**
 * What the invariant sweep decides once it holds the facts: whether a shift was
 * the user's, whether an allowlist tolerates a violation, and whether the run
 * records. `invariant-sweep.ts` gathers those facts from the browser and the
 * environment, and nothing here reads either.
 */
import type { PlaywrightWorkerOptions } from "@playwright/test";

/**
 * How long after the user acts a layout shift is still theirs, in ms: the
 * window the Layout Instability spec sets `hadRecentInput` by, which the
 * fixture applies after each action it marks as well.
 */
export const RECENT = 500;

/** A stretch of time, in ms since the epoch. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

/** What a document says of a shift beside its sentence, every time in ms since the epoch. */
export interface Moment {
  /** What moved: a document that says it again of the same elements is not told twice. */
  readonly what: string;
  /** When the document was opened. */
  readonly opened: number;
  readonly at: number;
  /** What the user did in the document until it was said. */
  readonly acts: readonly Span[];
}

/** One request a page's own script made. */
export interface Sent extends Span {
  readonly writes: boolean;
}

/**
 * How far apart the browser's two clocks may stand, in ms: a request is timed by
 * the machine's and an event by one set to it when the browser started. They
 * were measured 3ms apart at most, and a machine that is setting its clock
 * right can add to that.
 */
const DRIFT = 50;

/** Whether `at` falls in what `span` explains: itself and `RECENT` after it. */
function explains({ from, to }: Span, at: number): boolean {
  return at >= from - DRIFT && at <= to + RECENT;
}

/**
 * Whether a shift is the page's answer to what the user sent. The server answers
 * when it gets to it, and the page moves then because they asked, so a shift is
 * theirs from the moment a request of theirs leaves until `RECENT` after its
 * answer, and so is one from any request that leaves in that time: the list read
 * again after a save. A request is theirs when it writes and leaves within
 * `RECENT` of something they did. A read alone explains nothing, as the page
 * knew at the click that something was to come, and what only follows a save
 * explains no further request, or a page that writes every second would be
 * excused from its first save on.
 *
 * Judged once the test is over, from what Playwright saw leave: nothing is put
 * in the place of the page's own `fetch`, which would show in how the page
 * fails, and by then every act and every answer is known.
 */
export function answers({ opened, at, acts }: Moment, requests: readonly Sent[]): boolean {
  const own = requests.filter(({ from }) => from >= opened - DRIFT);
  const saves = own.filter(({ writes, from }) => writes && acts.some((act) => explains(act, from)));
  return own.some(
    (sent) =>
      explains(sent, at) &&
      (saves.includes(sent) || saves.some((save) => explains(save, sent.from))),
  );
}

/** Whether an allowlist tolerates a violation from the URL it is asked about. `InvariantSweep` says how its keys are read. */
export function tolerates(allowlist: Readonly<Record<string, string>>): (at: string) => boolean {
  const patterns = Object.keys(allowlist).map((key) => {
    try {
      return new RegExp(key);
    } catch (cause) {
      // The keys are written by hand in a config file, and a bad one would
      // otherwise surface as a bare SyntaxError from a fixture nobody knew
      // was compiling a pattern.
      throw new Error(
        `sweepAllowlist key ${JSON.stringify(key)} is not a regular expression — the keys are patterns tested against the URL a violation came from, so a metacharacter such as \`(\`, \`?\` or \`.\` in a URL needs its backslash`,
        { cause },
      );
    }
  });
  return (at) => patterns.some((pattern) => pattern.test(at));
}

/** The variable that switches recording on. */
export const RECORD = "E2E_VIDEO";

/** Playwright's `video` option, as a config may write it. */
type Video = PlaywrightWorkerOptions["video"];

/**
 * What a run whose `RECORD` was `written` makes of the config's `video`: `on`
 * records every page in the context and keeps the rest of the option, and unset
 * or blank leaves the option as it is, as a blank budget does in `property.ts`.
 * Anything else throws, because a misspelt switch read as off is a run that was
 * asked for a recording, went green, and left nothing to watch.
 */
export function recording(written = ""): (video: Video) => Video {
  const asked = written.trim();
  if (asked === "") return (video) => video;
  if (asked === "on")
    return (video) => (typeof video === "string" ? "on" : { ...video, mode: "on" });
  throw new Error(
    `${RECORD} is ${JSON.stringify(asked)}, and the one value it takes is "on", which records a video of every page in the test's own context; unset it, or leave it blank, to leave \`video\` to the Playwright config`,
  );
}
