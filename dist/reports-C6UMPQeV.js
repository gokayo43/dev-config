import { a as Unable, i as slashed } from "./map-EN7KPYoc.js";
import { relative, resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
// test-kinds/reports.ts
/** The report a run leaves, the JUnit form Bun and `test-kinds-vitest.ts` write: how long each test file took. */
const OWN = "test-kinds";
/** The names a report's root element has where its times count what a file loads. In Vitest's own report they do not. */
const COUNTS_LOADING = /* @__PURE__ */ new Set(["bun test", OWN]);
const MARKUP = /<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>|<\?[^]*?\?>|<(?<end>\/?)(?<name>[\w:.-]+)(?<attributes>(?:\s+[\w:.-]+="[^"]*")*)\s*(?<empty>\/?)>|[^<]+/y;
/** The times the report at `path` holds, by path from `root`. */
function timesIn(path, root) {
	try {
		return timesOf(readFileSync(resolve(root, path), "utf8"), root);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		throw new Unable(`the report ${path} says no times: ${why}`, { cause: error });
	}
}
/** One list out of several. A file that ran more than once, as in two of Vitest's projects, has its longest time. */
function longest(reports) {
	const times = /* @__PURE__ */ new Map();
	for (const [file, seconds] of reports.flatMap((report) => [...report])) times.set(file, Math.max(seconds, times.get(file) ?? 0));
	return times;
}
function timesOf(xml, root) {
	const times = [];
	const open = [];
	let begun = false;
	const markup = new RegExp(MARKUP);
	while (markup.lastIndex < xml.length) {
		const at = markup.lastIndex;
		const found = markup.exec(xml)?.groups;
		if (found === void 0) throw new Error(`it is no XML from character ${at + 1} on`);
		const { name, end, empty, attributes = "" } = found;
		if (name === void 0) continue;
		if (end !== "") {
			if (open.pop() !== name) throw new Error(`it is no XML from character ${at + 1} on`);
			continue;
		}
		const has = attributesOf(attributes);
		if (open.length === 0) {
			if (name !== "testsuites" || !COUNTS_LOADING.has(has.get("name") ?? "")) throw new Error("neither Bun nor the reporter @gokayo43/dev-config/test-kinds/vitest wrote it, and another reporter leaves out what a file loads");
			begun = true;
		}
		if (open.length === 1) times.push(new Map([timed(has, root)]));
		if (empty === "") open.push(name);
	}
	if (!begun || open.length > 0) throw new Error("it is empty, or cut off");
	return longest(times);
}
/** A path that names no file is refused: the report was made elsewhere, and none of its files would be found new. */
function timed(has, root) {
	const written = has.get("file") ?? has.get("name") ?? "";
	const path = resolve(root, written);
	if (written === "" || !existsSync(path)) throw new Error(`its file "${written}" is not here`);
	const time = has.get("time") ?? "";
	if (!/^\d+(?:\.\d+)?$/.test(time)) throw new Error(`its time for ${written} is "${time}"`);
	return [slashed(relative(root, path)), Number(time)];
}
const ENTITIES = [
	["&lt;", "<"],
	["&gt;", ">"],
	["&quot;", "\""],
	["&apos;", "'"],
	["&amp;", "&"]
];
const attributesOf = (text) => new Map(Array.from(text.matchAll(/([\w:.-]+)="([^"]*)"/g), ([, name = "", value = ""]) => [name, ENTITIES.reduce((read, [entity, sign]) => read.replaceAll(entity, sign), value)]));
const escaped = (path) => ENTITIES.toReversed().reduce((written, [entity, sign]) => written.replaceAll(sign, entity), path);
/** The report `test-kinds-vitest.ts` writes. */
function reportOf(times) {
	const suites = times.map(([file, seconds]) => `  <testsuite name="${escaped(file)}" time="${seconds.toFixed(3)}"/>\n`);
	return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="${OWN}">\n${suites.join("")}</testsuites>\n`;
}
export { reportOf as n, timesIn as r, longest as t };
