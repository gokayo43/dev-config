import { link, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { setTimeout } from "node:timers/promises";
// errors.ts
/** What a caught value says, whatever was thrown. */
/** Whether an error is the system error `code`, such as `ENOENT`. */
function hasCode(error, code) {
	return error instanceof Error && "code" in error && error.code === code;
}
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
// file-lock.ts
/**
* Which process a file names, and the lock built on that answer: one holder at
* a time for a path, across processes on one Linux machine.
*
* The lock is a file linked into place. A holder is written whole to a file of
* the waiter's own and then linked at the lock's path, so the lock is never seen
* half written: `open` with O_EXCL would make the file exist before its
* contents do, and a waiter reading it in that gap finds nobody, judges the lock
* abandoned and takes it, which is no lock at all, measured.
*
* A lock whose holder is gone is taken over, so a process killed while holding
* it costs the next one nothing; `takeOver` says how two waiters that judged
* the same holder gone are kept from both taking it.
*/
/** A pid this package may signal: a real process, never `0` (its own group) or `1` (everything). */
function isPid(value) {
	return typeof value === "number" && Number.isInteger(value) && value > 1;
}
/** A tick count `/proc` could have reported. */
function isTick(value) {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
/** The three fields that say which process, in a record or in a lock. */
function isHolder(value) {
	return typeof value === "object" && value !== null && "pid" in value && isPid(value.pid) && "bootId" in value && typeof value.bootId === "string" && value.bootId !== "" && "startTicks" in value && isTick(value.startTicks);
}
/** This machine's boot. Every pid a holder names belongs to exactly one of these. */
async function bootId() {
	return (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
}
/**
* The judgement of one `/proc/<pid>/stat` text, apart from reading it.
*
* Read from after the LAST `)`, because field 2 is the executable name, is not
* escaped, and may contain both spaces and parentheses. The fields wanted are
* 3, the state, 5, the process group, 20, the number of threads, and 22, the
* tick this process started on.
*
* Dead is state `Z` or `X` with no thread but the leader's own entry counted.
* `Z` alone is not that proof: the leader's entry shows `Z` once its main
* thread has exited while another thread runs on, and the count is then 2 or
* more. The count is 0 while the kernel is releasing the process, since
* `do_task_stat` reports 0 once it cannot take the process's signal lock.
*
* `from` is where the text was read, which a refusal names.
*/
function parseStat(raw, from) {
	const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
	const state = String(fields[0]);
	const group = Number(fields[2]);
	const threads = Number(fields[17]);
	const startTicks = Number(fields[19]);
	if (!/^[A-Za-z]$/.test(state) || ![
		group,
		threads,
		startTicks
	].every((field) => Number.isInteger(field))) throw new Error(`${from} is not the shape this reads — field 3 is not a state letter, or fields 5, 20 and 22 are not numbers`);
	return {
		state,
		startTicks,
		group,
		alive: !((state === "Z" || state === "X") && threads <= 1)
	};
}
/**
* What `/proc` says about a process, or nothing when it is not there. A read
* that is refused throws, naming the path, since it says nothing about whether
* the process is there.
*/
async function procStat(pid) {
	const path = `/proc/${pid}/stat`;
	let raw;
	try {
		raw = await readFile(path, "utf8");
	} catch (error) {
		if (hasCode(error, "ENOENT") || hasCode(error, "ESRCH")) return null;
		throw error;
	}
	return parseStat(raw, path);
}
/**
* The process a holder wrote down, as `/proc` has it now: alive, dead and not
* yet reaped, or nothing when it is not there or the pid names another process.
*
* Answers with what `/proc` said rather than a boolean, because the one caller
* that goes on to signal has more to ask of it and no reason to read the same
* file twice. Every other question is whether it is alive, which `alive` asks.
*/
async function ours(who, boot) {
	if (who.bootId !== boot) return null;
	const stat = await procStat(who.pid);
	return stat !== null && stat.startTicks === who.startTicks ? stat : null;
}
/** This process, as a holder. Linux only: `/proc` is what says when it started. */
async function thisProcess() {
	const stat = await procStat(process.pid);
	if (stat === null) throw new Error(`/proc/${process.pid} is not readable — this needs Linux`);
	return {
		pid: process.pid,
		bootId: await bootId(),
		startTicks: stat.startTicks
	};
}
/** Whether a holder is still the process that wrote it down, and still running. */
async function alive(who, boot) {
	return (await ours(who, boot))?.alive === true;
}
const POLL_MS = 25;
/** How a claim's file name ends, which is how the sweep tells one from the files it may remove. */
const CLAIM = ".claim";
async function paced(next) {
	if (next === "wait") await setTimeout(POLL_MS);
}
/** A file's text, or nothing when it is not there. */
async function textAt(path) {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if (hasCode(error, "ENOENT")) return void 0;
		throw error;
	}
}
async function liveHolder(text, boot) {
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		return;
	}
	return isHolder(parsed) && await alive(parsed, boot) ? parsed : void 0;
}
/** A name beside `path` that no other waiter, in this process or another, will pick. */
function own(path) {
	return `${path}.${process.pid}-${randomBytes(4).toString("hex")}`;
}
/** Whether `from` was linked at `to`; `false` when `to` already exists. */
async function linked(from, to) {
	try {
		await link(from, to);
		return true;
	} catch (error) {
		if (hasCode(error, "EEXIST")) return false;
		throw error;
	}
}
/** Whether `from` was renamed to `to`; `false` when `from` is gone. */
async function renamed(from, to) {
	try {
		await rename(from, to);
		return true;
	} catch (error) {
		if (hasCode(error, "ENOENT")) return false;
		throw error;
	}
}
/**
* Moves aside the lock at `path` if it still holds `dead`, the text of a holder
* judged gone. Only one waiter at a time does this for a given dead holder: the
* one holding the claim named after its text, a lock taken the same way. So
* the lock cannot have been taken over and taken again by somebody alive
* between the recheck and the move, and a waiter whose judgement is stale finds
* that at the recheck and moves nothing.
*/
async function takeOver(path, dead, patienceMs, between, me) {
	await using held = await acquire(`${path}.${createHash("sha256").update(dead).digest("hex").slice(0, 16)}${CLAIM}`, patienceMs, between, me);
	await between("recheck", path);
	if (await textAt(path) !== dead) return;
	const aside = `${own(path)}.moved`;
	await between("move", path);
	if (!await renamed(path, aside)) return;
	await between("confirm", path);
	const moved = await textAt(aside);
	if (moved === void 0 || moved === dead) {
		await rm(aside, { force: true });
		return;
	}
	try {
		if (!await linked(aside, path)) throw new Error(`${path} was replaced by hand while a dead holder's lock was being taken over, and a second process took it before the first could be put back, so two processes may each believe they hold it. Stop the runs that use it and remove ${path}.`);
	} finally {
		await rm(aside, { force: true });
	}
}
async function acquire(path, patienceMs, between, me) {
	const mine = own(path);
	await writeFile(mine, me.text, {
		flag: "wx",
		mode: 384
	});
	try {
		for (let waited = 0;;) {
			await between("link", path);
			if (await linked(mine, path)) return { async [Symbol.asyncDispose]() {
				await between("release", path);
				await rm(path, { force: true });
			} };
			await between("read", path);
			const found = await textAt(path);
			if (found === void 0) continue;
			const holder = await liveHolder(found, me.boot);
			if (holder === void 0) {
				await between("take", path);
				await takeOver(path, found, patienceMs, between, me);
				continue;
			}
			if (waited >= patienceMs) throw new LockHeld(path, patienceMs, holder.pid);
			await between("wait", path);
			waited += POLL_MS;
		}
	} finally {
		await rm(mine, { force: true });
	}
}
/**
* Clears every file beside the lock that names a process that is gone: the file
* a waiter killed while waiting wrote its holder to, and a dead holder's lock
* moved aside by a waiter killed before discarding it, are removed, since only
* the process that wrote either ever touches it. A claim its taker died holding
* is taken over through `takeOver` like any dead lock and never removed by
* name, because another waiter may be taking it over at the same moment.
*/
async function sweep(path, patienceMs, between, me) {
	const prefix = `${basename(path)}.`;
	const beside = (await readdir(dirname(path))).filter((name) => name.startsWith(prefix));
	for (const name of beside) {
		const file = join(dirname(path), name);
		const text = await textAt(file);
		if (text === void 0) continue;
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch {
			continue;
		}
		if (!isHolder(parsed) || await alive(parsed, me.boot)) continue;
		if (name.endsWith(CLAIM)) await takeOver(file, text, patienceMs, between, me);
		else await rm(file, { force: true });
	}
}
/**
* The one refusal a lock gives on purpose: a live process has held it past the
* caller's patience. A caller that skips a busy lock rather than failing tells
* it from every other error by this class.
*/
var LockHeld = class extends Error {
	constructor(path, patienceMs, holder) {
		super(`${path} has been held for ${patienceMs}ms by process ${holder}, which is still running: wait for it, or remove ${path} if that process is not using it.`);
		this.name = "LockHeld";
	}
};
/**
* Takes the lock at `path`, waiting up to `patienceMs` for a live holder, and
* releases it when disposed. Linux only: a holder is proven alive from `/proc`.
*
* `between` defaults to sleeping before each look at a live holder's lock; a
* test passes its own, to decide when each step runs.
*/
async function lock(path, patienceMs, between = paced) {
	const holder = await thisProcess();
	const me = {
		text: `${JSON.stringify(holder)}\n`,
		boot: holder.bootId
	};
	const held = await acquire(path, patienceMs, between, me);
	try {
		await sweep(path, patienceMs, between, me);
	} catch (error) {
		await held[Symbol.asyncDispose]();
		throw error;
	}
	return held;
}
export { lock as a, messageOf as c, linked as i, alive as n, thisProcess as o, bootId as r, hasCode as s, LockHeld as t };
