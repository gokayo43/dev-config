/**
 * The invariant sweep, driven over a real browser against pages that break each
 * invariant in each of the ways a fixture can break it.
 *
 * The claim the fixture makes is "every page this test visited", and most of
 * these cases exist to attack the word *every*: a page the spec navigated away
 * from, a page it arrived at by clicking rather than by `goto`, and a page that
 * only overflows after it has finished loading. A sweep that measured once, at
 * the end, would pass the first two and a sweep that measured on `load` would
 * pass the third — and all three would keep claiming the same sentence.
 *
 * What the sweep decides once it holds the facts needs no browser and is graded
 * in `sweep-verdict.test.ts`. Recording has a run of its own here, because the
 * switch is read from the environment a whole Playwright process starts with.
 *
 * The last block is a different subject, run on its own: the two exports a spec
 * imports, reached through a `node_modules` of the fixture's own under the
 * runner Playwright actually brings. Every case above imports the sweep by path,
 * which is the one way a consumer never has it.
 */
import { beforeAll, describe, expect, test } from "bun:test";

import { plainly } from "../.github/actions/_lib/gate.ts";
import { nightly } from "./nightly.ts";
import {
  ASKED,
  LONG_AFTER,
  type Outcome,
  type Run,
  serving,
  sweeping,
  type Use,
  WRITTEN,
} from "./sweep-fixture.ts";

const SWEEP = JSON.stringify(`${import.meta.dir}/../invariant-sweep.ts`);

/** One spec, and how it has to come out. */
interface Case {
  readonly title: string;
  /** What the spec does with its page and its context. */
  readonly body: string;
  /** What the spec's file holds beside it. */
  readonly beside?: string;
  /** The options the spec's file sets with `test.use`. */
  readonly use?: Use;
  /** What the failure has to say, for a case the sweep has to fail; a case without it has to pass. */
  readonly breaks?: readonly string[];
  /** What a machine's speed could move the verdict of, for a case that runs again and again (`REPEATED`). */
  readonly unsteady?: string;
}

/**
 * The spec file of a case. `expect` comes from Playwright's own package rather
 * than through this one, which is the import pair a consuming repo writes.
 *
 * A case the sweep has to fail is declared with `test.fail`: Playwright ends the
 * worker, and its browser with it, after every test that fails unannounced.
 */
function spec({ title, body, beside = "", use, breaks }: Case): string {
  return `import { expect } from "@playwright/test";
import { test } from ${SWEEP};

${beside}${use === undefined ? "" : `test.use(${JSON.stringify(use)});\n`}${breaks === undefined ? "test" : "test.fail"}(${JSON.stringify(title)}, async ({ page, context }) => {
${body}
});
`;
}

/** Cases as the files one run is handed, a file to each, since `test.use` is a file's. */
function files(cases: readonly Case[]): Record<string, string> {
  return Object.fromEntries(
    cases.map((each, index) => [`case-${String(index)}.spec.ts`, spec(each)]),
  );
}

/**
 * One Playwright run over `specs`, made before the cases of the `describe` this
 * is called in, so that a run that fails fails that block alone. The answer
 * reads one spec's outcome by its title.
 */
function ran(specs: Readonly<Record<string, string>>, run?: Run): (title: string) => Outcome {
  let outcomes = new Map<string, Outcome>();
  beforeAll(async () => {
    const server = serving();
    try {
      outcomes = await sweeping(server.origin, specs, run);
    } finally {
      await server.stop();
    }
  }, 300_000);
  return (title) => {
    const found = outcomes.get(title);
    if (found === undefined) {
      throw new Error(
        `the Playwright run reported nothing for ${title}; it reported ${[...outcomes.keys()].join(", ")}`,
      );
    }
    return found;
  };
}

/**
 * The most sleep a departure from a document changing without pause asks of the
 * page's timer, in ms: twice the quiet window from when it armed, the horizon
 * `docs/exports/invariant-sweep.md` gives such a document. Asked for, not
 * measured, so a loaded box can only lower it.
 */
const HORIZON = 1_000;

/**
 * What the file of a spec that measures a departure holds beside it. The drain
 * sleeps on the page's own `setTimeout`, so wrapping it lets each document tally
 * the sleep it was asked for, in the whole ms the timer takes: its delay is a
 * WebIDL `long`. The sweep's script holds on to the timer as a document starts,
 * and a context runs its scripts in the order it was given them, so the wrap is
 * given to the next context the browser makes before the sweep has it. `leave`
 * navigates and notes what that departure asked for under `ASKED`. The tally
 * lives in the document and is read there, so a measured departure navigates
 * within the document. The drain runs before the call whatever the call goes on
 * to replace.
 */
const MEASURING = `test.beforeAll(({ browser }) => {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    browser.newContext = newContext;
    const context = await newContext(options);
    await context.addInitScript(() => {
      const sleep = window.setTimeout;
      window.__asked = 0;
      window.setTimeout = (handler, ms, ...rest) => {
        window.__asked += Math.trunc(ms);
        return sleep(handler, ms, ...rest);
      };
    });
    return context;
  };
});
const asked = async (page) => await page.evaluate(() => window.__asked);
const leave = async (page, url) => {
  const before = await asked(page);
  await page.goto(url);
  test.info().annotations.push({ type: ${JSON.stringify(ASKED)}, description: String((await asked(page)) - before) });
};
`;

/** How many times slower the slowed renderer runs, through Chromium's own CPU throttling: DevTools' 6x preset. */
const SLOWDOWN = 6;

/** The bodies more than one case drives. */
const BODY = {
  lateShift: `  await page.goto("/late-shift");\n  await expect(page.locator("#banner")).toBeAttached();`,
  embedShift: `  await page.goto("/shifting-embed");\n  await expect(page.locator("#widget")).toHaveCSS("height", "80px");`,
  saved: `  await page.goto("/saved");\n  await page.click("#fetch");\n  await expect(page.locator("#banner")).toBeAttached();`,
  clean: `  await page.goto("/clean");\n  await expect(page.locator("p")).toHaveText("nothing wrong here");`,
} as const;

/** The allowlist entry that covers the shifting embed's page. */
const EMBED_ALLOWED: Use = {
  sweepAllowlist: { "/shifting-embed$": "the widget sizes itself once it has loaded" },
};

/**
 * One call per wrapped method kind, each made to fail at once: Playwright names
 * a call after its own innermost frame, so a wrapper in the wrong place renames
 * every failure a consumer reads.
 */
const NAMED = [
  ["page.goto", `  await page.goto("http://127.0.0.1:1/");`],
  [
    "page.fill",
    `  await page.goto("/clean");\n  await page.fill("#nowhere", "x", { timeout: 200 });`,
  ],
  [
    "locator.fill",
    `  await page.goto("/clean");\n  await page.locator("#nowhere").fill("x", { timeout: 200 });`,
  ],
  [
    "elementHandle.fill",
    `  await page.goto("/clean");\n  await (await page.locator("p").elementHandle()).fill("x");`,
  ],
  [
    "locator.selectOption",
    `  await page.goto("/clean");\n  await page.locator("#nowhere").selectOption("a", { timeout: 200 });`,
  ],
  [
    "page.setInputFiles",
    `  await page.goto("/clean");\n  await page.setInputFiles("#nowhere", [], { timeout: 200 });`,
  ],
] as const;

/** What a spec on the slowed renderer does before the rest of its body. */
const SLOWED = `  const cdp = await context.newCDPSession(page);\n  await cdp.send("Emulation.setCPUThrottlingRate", { rate: ${SLOWDOWN} });\n`;

const ONCE: readonly Case[] = [
  // Its allowlist names a page the test never opens, which costs it nothing.
  {
    title: "a page that breaks nothing passes",
    body: BODY.clean,
    use: EMBED_ALLOWED,
    unsteady: "a slow load could move something nobody moved",
  },
  {
    title: "a console error fails the test that visited it",
    body: `  await page.goto("/console");`,
    breaks: ["console.error", "a request this page depends on failed"],
  },
  {
    title: "a page that throws fails the test that visited it",
    body: `  await page.goto("/throws");`,
    breaks: ["pageerror", "reading 'atAll'"],
  },
  {
    title: "a page wider than its viewport fails",
    body: `  await page.goto("/overflow");`,
    breaks: ["overflow", "1600px of content in a 800px viewport", "div#wide", "sweepAllowlist"],
  },
  // Overflow the page lays out on a timer started by its own `load` event, on a
  // page the spec leaves at once, by each of the calls that replace a document.
  // Nothing has measured it when the page is left, so what has to hold is that
  // the outgoing document is given its say first — a flush of the frames
  // already scheduled finds nothing here, because the layout that breaks has
  // not happened yet.
  {
    title: "a page that overflows after load is swept, whichever call replaces it",
    body: [
      `  await page.goto("/after-load?on=1&left=goto");`,
      `  await page.goto("/after-load?on=1&left=reload");`,
      `  await page.reload();`,
      `  await page.goto("/after-load?on=1&left=setContent");`,
      `  await page.setContent("<p>nothing wrong here</p>");`,
      `  await page.goto("/after-load?on=1&left=goBack");`,
      `  await page.goBack();`,
      `  await page.goto("/after-load?on=2&left=goForward");`,
      `  await page.goto("/clean");`,
      `  await page.goBack();`,
      `  await page.goForward();`,
    ].join("\n"),
    breaks: [
      "overflow",
      "left=goto",
      "left=reload",
      "left=setContent",
      "left=goBack",
      "left=goForward",
    ],
  },
  // Its `load` never comes, so nothing says when it has gone quiet. A sweep
  // that let it go at once misses the overflow, and one that waited for its
  // `load` runs out the test's timeout and says that instead.
  {
    title: "a page that never loads is waited out, and then left",
    body: `  await page.goto("/never-loads", { waitUntil: "commit" });\n  await page.goto("/clean");`,
    breaks: ["overflow", "/never-loads"],
  },
  // A document that is changing without pause has nothing more to say and no
  // gap in which to say so, so leaving it is bounded by the cutoff rather than
  // by a cap. What this asserts is the cost, since the page breaks no invariant
  // either way.
  {
    title: "leaving an animated page costs no more than its budget",
    body: `  await page.goto("/animated");\n  await leave(page, "/animated#left");`,
    beside: MEASURING,
  },
  // The second is a fragment: a navigation with no new document behind it.
  // Nothing re-runs in the page, so a drain waiting on anything armed per
  // navigation waits for a word that can no longer be spoken.
  {
    title: "a same-document navigation does not stall the next one",
    body: `  await page.goto("/clean");\n  await page.goto("/clean#section");\n  await leave(page, "/clean#next");`,
    beside: MEASURING,
  },
  // The popup logs its violation and then goes, while the drain that would have
  // flushed it is still waiting. What it measured has already crossed; the run
  // must report that and not the closure.
  {
    title: "a popup that closes itself still reports what it measured",
    body: `  await page.goto("/opens-self-closing");\n  const [popup] = await Promise.all([context.waitForEvent("page"), page.click("#open")]);\n  await popup.waitForLoadState();`,
    breaks: ["console.error", "the popup is unhappy"],
  },
  // A popup its opener wrote into carries the URL of the page every context
  // starts on, and nothing about the sweep reads that URL: it is watched,
  // measured and drained like any other document.
  {
    title: "an opener-written blank popup is swept like any other",
    body: `  await page.goto("/opens-blank");\n  await Promise.all([context.waitForEvent("page"), page.click("#open")]);`,
    breaks: ["overflow", "about:blank"],
  },
  // The page the spec ended on is clean. A sweep that looked once, at the end,
  // reports nothing here.
  {
    title: "a page the test navigated away from is still swept",
    body: `  await page.goto("/overflow");\n  await page.getByRole("link").click();\n  await expect(page.locator("p")).toBeVisible();`,
    breaks: ["overflow", "/overflow"],
  },
  // Arrived at by a click, so nothing called `goto` for it.
  {
    title: "a page reached by clicking a link is swept",
    body: `  await page.goto("/clean");\n  await page.getByRole("link").click();\n  await expect(page.locator("#wide")).toBeAttached();`,
    breaks: ["overflow", "/overflow"],
  },
  // The console error comes from /embed.js, so the allowlist names the embed
  // rather than every page that carries it.
  {
    title: "an allowlisted embed's console error is tolerated",
    body: `  await page.goto("/embedded");`,
    use: {
      sweepAllowlist: {
        "/embed\\.js$": "the embed logs a failed beacon on every load; it is not ours to fix",
      },
    },
  },
  // A `//# sourceURL=` comment is a claim any script can make about itself, and
  // the console repeats the claim. Honouring it unchecked lets an inline script
  // of *ours* wear a vendor's name and land in the vendor's allowlist bucket.
  {
    title: "our own error cannot wear a vendor's name",
    body: `  await page.goto("/forged-source");`,
    use: {
      sweepAllowlist: { "cdn\\.vendor": "the vendor embed logs a failed beacon on every load" },
    },
    breaks: ["console.error", "this one is ours"],
  },
  // A frame from another origin calling the bridge: it can neither invent a
  // violation nor choose which bucket one lands in.
  {
    title: "a frame cannot report a violation for the page carrying it",
    body: `  await page.goto("/hostile-frame");`,
    breaks: ["overflow at", "div#wide"],
  },
  // An embed's own thrown error is the embed's, and the allowlist has to be able
  // to reach it by the embed's address rather than by the page's.
  {
    title: "an embed's thrown error is attributed to the embed",
    body: `  await page.goto("/frame-throws");`,
    use: {
      sweepAllowlist: { "throws\\.html$": "the embed throws on load; it is not ours to fix" },
    },
  },
  // A page that navigates out from under the flush still gets its verdict.
  {
    title: "a page that navigates on a timer still reports what it measured",
    body: `  await page.goto("/self-navigating");\n  await page.waitForTimeout(200);`,
    breaks: ["overflow", "in a 800px viewport"],
  },
  // Opened in a tab of its own: a page fixture never sees it, and a context one
  // does.
  {
    title: "a popup is swept like any other page",
    body: `  await page.goto("/popup");\n  const [popup] = await Promise.all([context.waitForEvent("page"), page.click("#open")]);\n  await popup.waitForLoadState();`,
    breaks: ["console.error", "a request this page depends on failed"],
  },
  // A real violation whose description is hostile: the page writes the escape
  // codes and the workflow command, and the annotation must carry neither.
  {
    title: "a violation's own text cannot carry an escape or a workflow command",
    body: `  await page.goto("/noisy-overflow");`,
    breaks: ["overflow at", "div#wide"],
  },
  // Overflow that arrives with an image's bytes, after `load` and without a
  // single change to the DOM.
  {
    title: "overflow that arrives with a subresource is swept",
    body: `  await page.goto("/late-image");\n  await expect(page.locator("#slow")).toHaveJSProperty("naturalWidth", 1600);`,
    breaks: ["overflow", "img#slow"],
  },
  // Every popup's error is written before Playwright has reported the popup, so
  // a sweep listening on each page as it arrives hears some of them and not
  // others (dev-config#144). One case, many popups: each is a fresh chance for
  // that race to drop one.
  {
    title: "an error a popup logs before it is reported is swept",
    body: `  await page.goto("/opens-written-errors");\n  await page.click("#open");\n  await expect.poll(() => context.pages().length).toBe(${WRITTEN + 1});`,
    breaks: ["console.error", "written popup"],
  },
  // The user's half-second is long over when the page is laid out for the
  // printer, as it is for a test that a busy machine held up.
  {
    title: "a shift under page.emulateMedia passes",
    body: `  await page.goto("/printed");\n  await page.waitForTimeout(${LONG_AFTER});\n  await page.emulateMedia({ media: "print" });\n  await page.waitForTimeout(100);`,
  },
  // An image with no size of its own takes its height before `load`, under
  // the content. A sweep that counted only once the page had gone quiet passes
  // this.
  {
    title: "a shift while the page loads fails",
    body: `  await page.goto("/image-shift");`,
    breaks: ["layout-shift", "/image-shift"],
    unsteady: "it lands before anything has run in the page",
  },
  // Its allowlist names the page of a shifting embed, which covers no other page.
  {
    title: "a shift after the page loaded fails",
    body: BODY.lateShift,
    use: EMBED_ALLOWED,
    breaks: ["layout-shift", "/late-shift"],
    unsteady: "it lands while the drain waits",
  },
  // Wrong implementation: a shorter wait as the default, with which a suite that
  // asked for nothing passes a page that broke after it.
  {
    title: "a page left as it loads is looked at for half a second",
    body: `  await page.goto("/late-shift");`,
    breaks: ["layout-shift", "/late-shift"],
  },
  // Wrong implementation: the cutoff of a page that keeps changing cut short too.
  {
    title: "a shorter wait does not leave a page that is still changing",
    body: `  await page.goto("/busy");`,
    use: { sweepQuiet: 100 },
    breaks: ["overflow", "/busy"],
  },
  // Wrong implementation: seconds taken as ms, which leaves every page before it
  // has reported and passes a suite of broken ones.
  {
    title: "a wait too short to see anything is refused",
    body: BODY.lateShift,
    use: { sweepQuiet: 0.5 },
    breaks: ["sweepQuiet is 0.5"],
  },
  // Left by a click, so nothing drains the page: what it saw has to have
  // crossed as it happened. A sweep that read the page's shifts once, at the
  // end, reads the clean page this spec ends on.
  {
    title: "a page the test left by a link still reports its shift",
    body: `${BODY.lateShift}\n  await page.getByRole("link").click();\n  await expect(page.locator("p")).toHaveText("nothing wrong here");`,
    breaks: ["layout-shift", "/late-shift"],
  },
  // Input the browser counts: a click and keys. A sweep that took every shift
  // without asking whether the user had just acted fails this.
  {
    title: "a page that moves because the user clicked or typed passes",
    body: `  await page.goto("/acted");\n  await page.click("#open");\n  await page.locator("#grow").pressSequentially("a\\nb\\nc");\n  await expect(page.locator("#panel p")).toHaveCount(1);`,
    unsteady: "a slow frame could carry the shift past the half-second it counts as theirs",
  },
  // Each of these sets the field with nothing the browser counts as input, and
  // each is called on a page, on a locator and on an element handle, in specs
  // of their own: a mark from one would cover the other's shift. A sweep that
  // took the browser's word alone fails every one.
  {
    title: "a shift under page.fill passes",
    body: `  await page.goto("/acted");\n  await page.fill("#field", "x");\n  await expect(page.locator("#panel p")).toHaveCount(1);`,
    unsteady: "a slow frame could carry the shift past the half-second the mark excuses",
  },
  {
    title: "a shift under a locator's fill passes",
    body: `  await page.goto("/acted");\n  await page.locator("#field").fill("x");\n  await expect(page.locator("#panel p")).toHaveCount(1);`,
  },
  {
    title: "a shift under an element handle's fill passes",
    body: `  await page.goto("/acted");\n  await (await page.locator("#field").elementHandle()).fill("x");\n  await expect(page.locator("#panel p")).toHaveCount(1);`,
  },
  {
    title: "a shift under page.selectOption passes",
    body: `  await page.goto("/acted");\n  await page.selectOption("#pick", "b");\n  await expect(page.locator("#panel p")).toHaveCount(1);`,
  },
  {
    title: "a shift under a locator's selectOption passes",
    body: `  await page.goto("/acted");\n  await page.locator("#pick").selectOption("b");\n  await expect(page.locator("#panel p")).toHaveCount(1);`,
  },
  {
    title: "a shift under page.setInputFiles passes",
    body: `  await page.goto("/acted");\n  await page.setInputFiles("#file", { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("a") });\n  await expect(page.locator("#panel p")).toHaveCount(1);`,
  },
  {
    title: "a shift under a locator's setInputFiles passes",
    body: `  await page.goto("/acted");\n  await page.locator("#file").setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("a") });\n  await expect(page.locator("#panel p")).toHaveCount(1);`,
  },
  // A frame's own actions are not marked, as the page says: a frame sits
  // under every page's and locator's action, and a wrapper there renames them.
  {
    title: "a shift under a frame's own fill fails",
    body: `  await page.goto("/acted");\n  await page.mainFrame().fill("#field", "x");\n  await expect(page.locator("#panel p")).toHaveCount(1);`,
    breaks: ["layout-shift", "/acted"],
  },
  // The banner moves the content while `fill` is still waiting for its
  // field. A sweep that excused the whole of a marked call passes both.
  {
    title: "a shift while page.fill waits for its field fails",
    body: `  await page.goto("/late-form");\n  await Promise.all([page.fill("#field", "x"), page.evaluate("later()")]);`,
    breaks: ["layout-shift", "/late-form"],
  },
  {
    title: "a shift while a locator's fill waits for its field fails",
    body: `  await page.goto("/late-form");\n  await Promise.all([page.locator("#field").fill("x"), page.evaluate("later()")]);`,
    breaks: ["layout-shift", "/late-form"],
  },
  // Two fills at once: the one for a field already there returns at once, and
  // the banner lands while the other still waits. A sweep whose actions shared
  // one opening moment passes this.
  {
    title: "a shift while one of two fills waits for its field fails",
    body: `  await page.goto("/late-form");\n  await Promise.all([\n    page.fill("#field", "x"),\n    page.fill("#now", "y").then(() => page.evaluate("later()")),\n  ]);`,
    breaks: ["layout-shift", "/late-form"],
  },
  // The page's own event, on another field, while the fill waits for its own.
  // A sweep that opened the window at the first event of the run passes this.
  {
    title: "a page's own input event while page.fill waits excuses nothing",
    body: `  await page.goto("/self-input-wait");\n  await page.fill("#field", "x");`,
    breaks: ["layout-shift", "/self-input-wait"],
  },
  // The same through `selectOption`, whose own events are no more trusted than
  // the page's.
  {
    title: "a page's own input event while selectOption waits excuses nothing",
    body: `  await page.goto("/self-input-wait");\n  await page.selectOption("#pick", "b");`,
    breaks: ["layout-shift", "/self-input-wait"],
  },
  // The banner lands past the action's half-second. A
  // sweep that excused every shift once a field had been filled passes this.
  {
    title: `a shift ${LONG_AFTER}ms after fill fails`,
    body: `  await page.goto("/late-form");\n  await page.fill("#now", "x");\n  await page.evaluate("later()");\n  await expect(page.locator("#banner")).toBeAttached();`,
    breaks: ["layout-shift", "/late-form"],
    unsteady: "a slow mark could stretch its half-second over the shift",
  },
  // A sweep that looked its reporter up by name on every report passes this.
  {
    title: "a page that replaces the reporter is still swept",
    body: `  await page.goto("/rebinds");`,
    breaks: ["overflow", "/rebinds"],
  },
  // A sweep that took an `input` event as the user acting passes this.
  {
    title: "a page that dispatches input itself and then shifts fails",
    body: `  await page.goto("/self-input");\n  await expect(page.locator("#banner")).toBeAttached();`,
    breaks: ["layout-shift", "/self-input"],
  },
  // The click is the user's, and the panel it asked for arrives after their
  // half-second is up. A sweep that stopped counting once the user had acted at
  // all passes this.
  {
    title: "a shift that arrives long after the click fails",
    body: `  await page.goto("/slow-panel");\n  await page.click("#open");\n  await expect(page.locator("#banner")).toBeAttached();`,
    breaks: ["layout-shift", "/slow-panel"],
  },
  // Three moved elements whose names fill the page's sentence. A sweep that
  // wrote its advice into that sentence loses it to the cut.
  {
    title: "a shift of long-named elements keeps its score and its advice",
    body: `  await page.goto("/long-names-shift");\n  await expect(page.locator("#banner")).toBeAttached();`,
    breaks: ["layout-shift", "…"],
  },
  // A sweep that knows only the half-second fails these three, and so does one
  // that lets go once the save itself is answered, or at the head of an answer.
  {
    title: "a page that moves once a save is answered and its list read again passes",
    body: BODY.saved,
  },
  {
    title: "the same asked for through XMLHttpRequest passes",
    body: `  await page.goto("/saved");\n  await page.click("#xhr");\n  await expect(page.locator("#banner")).toBeAttached();`,
  },
  // One that takes only the browser's own input for the user fails this.
  {
    title: "the same asked for by page.selectOption passes",
    body: `  await page.goto("/saved");\n  await page.selectOption("#pick", "b");\n  await expect(page.locator("#banner")).toBeAttached();`,
  },
  // One that times a request by when the browser began to send it fails this.
  {
    title: "a save the test holds back, and its answer after that, passes",
    body: `  await page.route("/held", async (route) => {\n    await new Promise((done) => setTimeout(done, ${LONG_AFTER}));\n    await route.continue();\n  });\n${BODY.saved}`,
  },
  // One that takes a save for answered where it is sent on elsewhere fails this.
  {
    title: "a page that moves once a save that was sent on elsewhere is answered passes",
    body: `  await page.goto("/saved-elsewhere");\n  await page.click("#save");\n  await expect(page.locator("#banner")).toBeAttached();`,
  },
  // A sweep that took every request for the user's passes this.
  {
    title: "a page that moves once a read is answered late fails",
    body: `  await page.goto("/read-late");\n  await page.click("#open");\n  await expect(page.locator("#banner")).toBeAttached();`,
    breaks: ["layout-shift", "/read-late"],
  },
  // One that took a page's own events for the user's passes this.
  {
    title: "a page that moves on the answer to its own write fails",
    body: `  await page.goto("/writes-by-itself");\n  await page.fill("#field", "x");`,
    breaks: ["layout-shift", "/writes-by-itself"],
  },
  // One that excuses all that follows a save passes this, and so does one that
  // takes a save for answered when this process noticed.
  {
    title: "a page that moves long after a save fails, however busy the test is",
    body: `  await page.goto("/saved-at-once");\n  await page.click("#save");\n  const until = Date.now() + ${LONG_AFTER * 2};\n  while (Date.now() < until);\n  await expect(page.locator("#banner")).toBeAttached();`,
    breaks: ["layout-shift", "/saved-at-once"],
  },
  // One that hears only of requests that were answered waits for this one's
  // answer for good, and excuses the page for as long.
  {
    title: "a page that moves long after a save failed fails",
    body: `  await page.route("/held", (route) => route.abort());\n  await page.goto("/save-fails");\n  await page.click("#save");\n  await expect(page.locator("#banner")).toBeAttached();`,
    breaks: ["layout-shift", "/save-fails"],
  },
  // One that reads a report as its own script would write it throws here, and
  // the overflow beside it is never told.
  {
    title: "a report only the page would write is told as it is",
    body: `  await page.goto("/malformed-report");`,
    breaks: ["overflow", "/malformed-report"],
  },
  // One whose drain waits on the page's clock never ends.
  {
    title: "a page whose clock the test stopped passes",
    body: `  await page.clock.install();\n  await page.goto("/clean");\n  await page.clock.pauseAt(Date.now() + 60_000);`,
  },
  {
    title: "an embed that shifts its host fails the host",
    body: BODY.embedShift,
    breaks: ["layout-shift", "/shifting-embed"],
  },
  {
    title: "an allowlisted page's embed may shift it",
    body: BODY.embedShift,
    use: EMBED_ALLOWED,
    unsteady: "the verdict rests on the entry alone",
  },
  // Nothing of the sweep's runs in a page without JavaScript, so nothing may
  // wait on it to answer: each of these would wait out the test's timeout.
  {
    title: "a page without JavaScript is left alone",
    body: `  test.setTimeout(5_000);\n  await page.goto("/acted");\n  await page.fill("#field", "x");\n  await page.goto("/clean");`,
    use: { javaScriptEnabled: false },
  },
  // Scripting is disabled for it, so nothing the sweep's script schedules is
  // ever called back. A sweep that waited on its drain runs out the test's
  // timeout, and one whose script scheduled anything fails it on the error the
  // browser logs for each blocked callback.
  {
    title: "a sandboxed page without scripts is left alone",
    body: `  test.setTimeout(15_000);\n  await page.goto("/sandboxed");\n  await page.goto("/clean");`,
  },
  // Each fails at once, so that what the run reports is the name Playwright
  // gave the call.
  ...NAMED.map(([name, body]) => ({
    title: `a failing ${name} is named ${name}`,
    body,
    breaks: [`${name}: `],
  })),
];

/**
 * The runs an unsteady case makes beside its first. Every shift counts, however
 * early, so the verdict on a page whose shift is fixed has to come out the same
 * on every run. A page whose shift comes and goes fails on the runs it shifts,
 * which is the trade the export's page names. A landing repeats a case on the
 * slowed renderer, where what a repeat can move moves; the nightly makes the
 * search that finds a verdict wrong one time in twenty.
 */
const REPEATED = nightly() ? { slowed: 20, quiet: 19 } : { slowed: 3, quiet: 0 };

const CASES: readonly Case[] = [
  ...ONCE,
  ...ONCE.filter(({ unsteady }) => unsteady !== undefined).flatMap((each) => [
    ...Array.from({ length: REPEATED.slowed }, (_, run) => ({
      ...each,
      title: `${each.title}, slowed run ${run + 1}`,
      body: SLOWED + each.body,
    })),
    ...Array.from({ length: REPEATED.quiet }, (_, run) => ({
      ...each,
      title: `${each.title}, quiet run ${run + 2}`,
    })),
  ]),
];

/**
 * A spec exactly as a consumer writes one: both exports by the specifiers the
 * repo contract names, and `expect` from Playwright's own package. Its own
 * Playwright run, because a spec whose imports do not load takes the whole run
 * down with it — the runner collects nothing and reports no case rather than
 * failing one, so sharing a process would answer every question above with this
 * question's failure.
 */
const INSTALLED = `import { expect } from "@playwright/test";
import { test } from "@gokayo43/dev-config/invariant-sweep";
import { ENDPOINT } from "@gokayo43/dev-config/route-log";

test("a consumer's spec runs", async ({ page }) => {
  // The runner is the whole question: a bun wearing node's name on PATH — the
  // workaround this change exists to delete — loads a \`.ts\` under node_modules
  // happily, and would leave this case proving nothing.
  expect(process.versions.bun).toBeUndefined();
  const answered = await page.goto(ENDPOINT);
  expect(answered?.status()).toBe(200);
  await page.goto("/clean");
  await expect(page.locator("p")).toHaveText("nothing wrong here");
});
`;

/** The frames a config's `video.size` asks for, which no default comes to. */
const SIZE = { width: 320, height: 240 } as const;

/**
 * The specs of the recorded run: one page, two pages, a page that breaks an
 * invariant, since recording must not cost the sweep, and a file that sets
 * `video` for itself, which Playwright applies after every fixture the package
 * defines.
 */
const RECORDED: readonly Case[] = [
  { title: "one page leaves one video", body: BODY.clean },
  {
    title: "a popup leaves a video of its own",
    body: `  await page.goto("/opens-clean");\n  const [popup] = await Promise.all([context.waitForEvent("page"), page.click("#open")]);\n  await expect(popup.locator("p")).toHaveText("nothing wrong here");`,
  },
  {
    title: "a console error still fails while recording",
    body: `  await page.goto("/console");`,
    breaks: ["a request this page depends on failed"],
  },
  { title: "a spec file's own video setting wins", body: BODY.clean, use: { video: "off" } },
];

describe("the sweep, over pages that hold and break its invariants", () => {
  const outcome = ran(files(CASES));

  test.each(CASES.map(({ title, breaks }) => [title, breaks] as const))("%s", (title, breaks) => {
    const { ok, said } = outcome(title);
    expect(ok, said).toBe(breaks === undefined);
    expect(
      (breaks ?? []).filter((part) => !said.includes(part)),
      said,
    ).toEqual([]);
  });

  // A frame from another origin can call the bridge — nothing stops it — so what
  // has to hold is that nothing it says survives: not the violation it invented,
  // not the bucket it chose, and not the escape codes or workflow command it
  // wrote into the sentence. The page's own overflow is still reported, which is
  // how a run that dropped everything is told from one that dropped the forgery.
  test("nothing a frame invents reaches the failure", () => {
    const { said } = outcome("a frame cannot report a violation for the page carrying it");
    for (const forged of ["forged", "cdn.vendor", "a frame wrote this"]) {
      expect(said).not.toContain(forged);
    }
  });

  // The sentence in a violation is the page's, and a CI annotation prints it. No
  // control character survives, which is what makes both attacks inert: an ANSI
  // escape needs its ESC, and a `::error::` workflow command needs a line of its
  // own. The `::error` text itself remains, mid-sentence, where it is inert —
  // and asserting it away would be asserting something this does not do.
  test("no control character a page wrote reaches the annotation", () => {
    const { said } = outcome("a violation's own text cannot carry an escape or a workflow command");
    // The runner colours its own diff, so the line is stripped of *that* before
    // anything is asserted about what the page managed to write.
    const line =
      said
        // oxlint-disable-next-line eslint/no-control-regex -- the control character is the subject: this strips the runner's own colouring so the assertions below are about what the page managed to write
        .replaceAll(/\u001b\[[0-9;]*m/g, "")
        .split("\n")
        .find((each) => each.includes("overflow at")) ?? "";
    const detail = line.slice(line.indexOf("— ") + 2);

    expect(detail).toContain("div#wide");
    // `[31m` survives as plain text, which is precisely what says the ESC in
    // front of it was taken out by the fixture: had it survived, the strip above
    // would have removed the whole sequence and left nothing to find.
    expect(detail).toContain("[31m");
    // The newline is gone, so the workflow command cannot begin a line — which is
    // the only thing that would make it one. It is text where it sits, and
    // asserting it away would be asserting something this does not do.
    expect(detail).not.toContain("\n");
    expect(detail.indexOf("::error")).toBeGreaterThan(0);
  });

  // The verdict is the list the sweep spent the test collecting. A page that
  // goes while its own drain is in flight has nothing left to drain — whatever
  // it measured crossed as it was measured — and the one thing that must not
  // happen is the closure being reported in place of the violation.
  test("a page closing itself does not replace the verdict", () => {
    const { said } = outcome("a popup that closes itself still reports what it measured");
    expect(said).not.toContain("Target page, context or browser has been closed");
  });

  // Each of them exactly once. A sweep that lost one dropped a popup's first
  // word, and one that heard one twice would be listening on the page and the
  // context both, or counting Playwright's replay of what a popup said before it
  // was reported as a second message.
  test("an error a popup logs before it is reported is swept, once", () => {
    const { said } = outcome("an error a popup logs before it is reported is swept");
    const heard = Array.from(
      { length: WRITTEN },
      (_, n) => said.split(`written popup ${n} is unhappy`).length - 1,
    );
    expect(heard).toEqual(Array.from({ length: WRITTEN }, () => 1));
  });

  // A stranger reads this in a repo they did not write: what moved, how far, and
  // what to do about it, on the page it moved on.
  test("a shift diagnostic names what moved, how far, and what to do", () => {
    const { said } = outcome("a shift after the page loaded fails");
    expect(said).toContain("layout-shift at ");
    expect(said).toContain("with no input in the 500ms before: main#content moved 60px down");
    expect(said).toMatch(/score 0\.\d{4}/);
    expect(said).toContain("reserve the space for whatever arrives late");
  });

  // The page's sentence is cut at a length, and what to do is not the page's to
  // say: it reaches the message whatever the page wrote.
  test("a shift diagnostic keeps its score and its advice past a long description", () => {
    const { said } = outcome("a shift of long-named elements keeps its score and its advice");
    expect(said).toMatch(/score 0\.\d{4}/);
    expect(said).toContain("reserve the space for whatever arrives late");
  });

  // Draining is a wait, and a wait nobody bounds is a suite nobody runs. Both
  // cases here are about what leaving a page costs, counted as the sleep the drain
  // asked for rather than timed: a drain that waited on a cap, or on a same-document
  // navigation, asks for seconds of it, and a loaded box asks for no more.
  test("leaving an animated page is bounded by its cutoff, not by a cap", () => {
    const { asked } = outcome("leaving an animated page costs no more than its budget");
    expect(asked).toHaveLength(1);
    for (const sleep of asked) expect(sleep).toBeLessThanOrEqual(HORIZON);
  });

  test("leaving after a same-document navigation waits for nothing", () => {
    const { asked } = outcome("a same-document navigation does not stall the next one");
    expect(asked).toEqual([0]);
  });

  test("a config that says nothing of video records nothing without the switch", () => {
    expect(outcome("a page that breaks nothing passes").videos).toEqual([]);
  });
});

describe("a config that asks for video itself, without the switch", () => {
  const outcome = ran(files([{ title: "a plain page", body: BODY.clean }]), {
    use: { video: "on" },
  });

  test("records", () => {
    expect(outcome("a plain page").videos).toHaveLength(1);
  });
});

describe("recording a video of every page", () => {
  // The config switches video off, in the form that carries a size of its own:
  // the switch has to win over the config, and to keep the rest of it.
  const outcome = ran(files(RECORDED), {
    env: { E2E_VIDEO: "on" },
    use: { video: { mode: "off", size: SIZE } },
  });

  test.each([
    ["one page leaves one video", 1],
    ["a popup leaves a video of its own", 2],
  ])("%s, under a config that switched video off", (title, pages) => {
    const { ok, videos } = outcome(title);
    expect(ok).toBe(true);
    expect(videos.map(({ width, height }) => ({ width, height }))).toEqual(
      Array.from({ length: pages }, () => SIZE),
    );
    for (const { bytes } of videos) expect(bytes).toBeGreaterThan(0);
  });

  test("a recorded page is still swept", () => {
    const { ok, said, videos } = outcome("a console error still fails while recording");
    expect(ok).toBe(false);
    expect(said).toContain("a request this page depends on failed");
    expect(videos).toHaveLength(1);
  });

  test("a spec file that sets video itself keeps its own setting", () => {
    const { ok, videos } = outcome("a spec file's own video setting wins");
    expect(ok).toBe(true);
    expect(videos).toEqual([]);
  });

  // Read as a page opens, a switch nobody can read would stop each test in turn.
  test("a switch nobody can read fails the run as the sweep is imported", async () => {
    const importing = Bun.spawn([process.execPath, "-e", `await import(${SWEEP})`], {
      env: { ...plainly(Bun.env), E2E_VIDEO: "off" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const said = await new Response(importing.stderr).text();
    expect(await importing.exited).toBe(1);
    expect(said).toContain('E2E_VIDEO is "off"');
  });
});

// The one way a consumer never imports these: by path. Every case above does,
// and none of them would notice what dev-config#113 was — that under the runner
// Playwright brings, a specifier resolving to a `.ts` inside `node_modules`
// cannot load at all (`tsdown.config.ts` has why). What has to hold is that
// these two do, by the specifiers the repo contract and the base config name.
describe("the exports a spec imports", () => {
  const outcome = ran({ "consumer.spec.ts": INSTALLED });

  test("load from an installed package under Playwright's own runner", () => {
    const { ok, said } = outcome("a consumer's spec runs");
    expect(said).toBe("");
    expect(ok).toBe(true);
  });
});
