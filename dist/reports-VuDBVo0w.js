import { a as Unable, i as slashed } from "./map-B-HlzdcV.js";
import { n as messageOf } from "./errors-GgzA-H3D.js";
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
		throw new Unable(`the report ${path} says no times: ${messageOf(error)}`, { cause: error });
	}
}
/** The time of each file. One that ran more than once, as in two of Vitest's projects, has its longest. */
function longest(times) {
	const found = /* @__PURE__ */ new Map();
	for (const [file, seconds] of times) found.set(file, Math.max(seconds, found.get(file) ?? 0));
	return found;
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
		if (open.length === 1) times.push(timed(has, root));
		if (empty === "") open.push(name);
	}
	if (!begun || open.length > 0) throw new Error("it is empty, or cut off");
	return times;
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
