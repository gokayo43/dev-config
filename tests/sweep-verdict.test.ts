/**
 * What the invariant sweep decides once it holds the facts, graded on facts
 * written out here. That the sweep gathers those facts from a browser is
 * `invariant-sweep.test.ts`'s.
 */
import { describe, expect, test } from "bun:test";

import { answers, recording, type Sent, type Span, tolerates } from "../sweep-verdict.ts";

const CLICK: Span = { from: 1_000, to: 1_000 };

function write(from: number, to: number): Sent {
  return { from, to, writes: true };
}

function read(from: number, to: number): Sent {
  return { from, to, writes: false };
}

describe("whether a shift is the page's answer to what the user sent", () => {
  // Every time is in ms, in a document opened at 0 in which the user clicked at 1000.
  test.each<[string, number, readonly Sent[], boolean]>([
    ["half a second after the save was answered", 5_500, [write(1_010, 5_000)], true],
    ["later than that", 5_501, [write(1_010, 5_000)], false],
    ["before the save left", 900, [write(1_010, 5_000)], false],
    ["while the save has no answer", 60_000, [write(1_010, Infinity)], true],
    ["after the list read again", 6_100, [write(1_010, 2_000), read(2_010, 6_000)], true],
    ["after a read alone", 5_100, [read(1_010, 5_000)], false],
    // A read explains no further read, and a write that follows a save no further write.
    [
      "after a read that followed the read again",
      9_100,
      [write(1_010, 2_000), read(2_010, 6_000), read(6_010, 9_000)],
      false,
    ],
    [
      "after the writes a page goes on making",
      2_600,
      [write(1_010, 1_020), write(1_400, 1_410), write(1_800, 1_810), write(2_200, 2_210)],
      false,
    ],
    ["after a write that left long after the click", 2_100, [write(1_600, 2_000)], false],
  ])("%s", (_when, at, requests, theirs) => {
    expect(answers({ what: "main#content", opened: 0, at, acts: [CLICK] }, requests)).toBe(theirs);
  });

  test("a save an earlier document sent explains nothing in the next one", () => {
    const moment = { what: "main#content", opened: 1_200, at: 1_600, acts: [CLICK] };
    expect(answers(moment, [write(1_010, 1_500)])).toBe(false);
  });
});

describe("what an allowlist tolerates", () => {
  // The keys are regular expressions and nothing anchors them, so a page name
  // is a prefix of its neighbour's. Pinned in both directions, because the
  // alternative — anchoring a key that happens to contain no metacharacter —
  // would anchor exactly the keys that are not URLs, every real one having a dot.
  test.each([
    ["an unanchored key reaches the page next door", "/clean", true],
    ["an anchored key stops at the page it names", "/clean$", false],
    ["a key that names something else covers nothing here", "/analytics\\.js$", false],
  ])("%s", (_title, key, covered) => {
    expect(tolerates({ [key]: "why" })("http://app.test/cleanish")).toBe(covered);
  });

  test("each entry is asked, and none tolerates nothing", () => {
    const at = "http://app.test/pricing";
    expect(tolerates({ "/embed\\.js$": "why", "/pricing$": "why" })(at)).toBe(true);
    expect(tolerates({})(at)).toBe(false);
  });

  // The keys are written by hand in a config file, so a bad one has to say
  // which key and which option rather than surfacing as a bare SyntaxError.
  test("a key that is not a pattern says so", () => {
    expect(() => tolerates({ "(unclosed": "a pattern nobody balanced" })).toThrow(
      /sweepAllowlist key "\(unclosed" is not a regular expression/,
    );
  });
});

describe("whether a run records", () => {
  const size = { width: 320, height: 240 };

  test("the switch turns the config's video on and keeps the rest of it", () => {
    expect(recording("on")("off")).toBe("on");
    expect(recording(" on ")("retain-on-failure")).toBe("on");
    expect(recording("on")({ mode: "off", size })).toEqual({ mode: "on", size });
  });

  // A blank switch is what a CI step exporting an empty input writes.
  test.each([[undefined], [""], [" "]])("%p is no switch, and the config decides", (written) => {
    expect(recording(written)("on")).toBe("on");
    expect(recording(written)("off")).toBe("off");
    expect(recording(written)({ mode: "off", size })).toEqual({ mode: "off", size });
  });

  // A value read as off is a run that was asked for a recording and left none,
  // and went green doing it. `off` among them: the switch has one value.
  test.each(["true", "off", "ON"])("%p is refused, naming the one value", (written) => {
    expect(() => recording(written)).toThrow(
      `E2E_VIDEO is "${written}", and the one value it takes is "on"`,
    );
  });
});
