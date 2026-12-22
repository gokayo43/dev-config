import { a as lock, c as messageOf, i as linked, n as alive, o as thisProcess, r as bootId, s as hasCode, t as LockHeld } from "./file-lock-BdmMk04A.js";
import { must } from "./narrowing.js";
import { chmod, mkdir, mkdtemp, open, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join, posix, relative, resolve } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as setTimeout$1 } from "node:timers/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { createConnection } from "node:net";
import { constants, release } from "node:os";
import { text } from "node:stream/consumers";
// docker.ts
/** The `docker` command line, as every module here runs it, under Bun and under Node. */
/** Docker could not be reached at all, which a caller may tell apart from a Docker call that failed. */
var DockerUnreachable = class extends Error {
	why;
	constructor(why) {
		super(`Docker cannot be reached: ${why}`);
		this.name = "DockerUnreachable";
		this.why = why;
	}
};
/** The status a child ends with, 128 and the signal's number where a signal ended it; rejects where it never started. */
async function ended(child) {
	return await new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code, signal) => {
			resolve(signal === null ? Number(code) : 128 + constants.signals[signal]);
		});
	});
}
/** Runs one docker command to its end, whatever its status; `program` is what reaches Docker for this user. */
async function dockerAnswer(args, program = ["docker"]) {
	const [command = "", ...before] = program;
	const child = spawn(command, [...before, ...args], { stdio: [
		"ignore",
		"pipe",
		"pipe"
	] });
	try {
		const [code, stdout, stderr] = await Promise.all([
			ended(child),
			text(child.stdout),
			text(child.stderr)
		]);
		return {
			code,
			stdout: stdout.trim(),
			stderr: stderr.trim()
		};
	} catch (error) {
		if (hasCode(error, "ENOENT")) throw new DockerUnreachable(`\`${command}\` is not on PATH`);
		throw error;
	}
}
/** What a docker command printed; rejects with what it said where it fails. */
async function docker(args, program) {
	const { code, stdout, stderr } = await dockerAnswer(args, program);
	if (code !== 0) throw new Error(`\`docker ${args[0]}\` exited ${code}: ${[stderr, stdout].find((said) => said !== "") ?? "(no output)"}`);
	return stdout;
}
/** What `docker image inspect` answers in `format`, the image pulled first where this machine does not have it. */
async function inspectedImage(image, format) {
	const inspect = [
		"image",
		"inspect",
		"--format",
		format,
		image
	];
	const held = await dockerAnswer(inspect);
	if (held.code === 0) return held.stdout;
	process.stderr.write(`Pulling ${image}, which this machine does not have yet\n`);
	await docker([
		"pull",
		"--quiet",
		image
	]);
	return await docker(inspect);
}
// container.ts
/**
* A container that lives exactly as long as the process that started it, and
* is reached through a socket file alone.
*
* `docker run -i` gives the container a stdin that is a pipe this process
* holds, and the container's first process ends when that stdin closes. The
* kernel closes it whenever this process ends, SIGKILL included, so nothing has
* to notice a dead run: no other process, no later run, no cleaner. `--rm`
* then has Docker remove the container and its anonymous volumes.
*
* The container has no network, so a run inside a network namespace of its own
* reaches it like any other. The server puts its socket in a folder of the run
* that is mounted from this machine.
*/
const POLL_MS$1 = 200;
const DEADLINE_MS = 12e4;
const REMOVAL_MS = 3e4;
const FAILURE_BYTES = 65536;
/** What Linux holds of a socket's path: `sun_path` is 108 bytes, its closing zero included. */
const SOCKET_PATH_BYTES = 107;
/**
* Where a container has the packed data: a file it fills when it packs, and
* reads when it unpacks. It is not compressed: with 20 runnable processes a
* core, a MySQL with 219 MB of data was ready in 6 to 15 seconds, and in 8 to
* 113 through the pipe that a `zstd` beside `tar` needs.
*/
const PACKED = "/prepared-data";
/**
* The container's first process, in POSIX `sh` because an Alpine image has no
* bash. Its arguments are the folder of the socket, the data folder to pack or
* nothing, and the image's own entrypoint with its arguments, which it runs. A
* line on stdin names a signal it sends that server, and a server that ends with
* status 0 where there is a folder to pack has it packed. When all that ends, or
* stdin closes, it kills every process left in the container, empties the
* socket's folder, so a starter that was killed leaves no socket behind, and
* ends. The server is killed rather than asked to stop: its data goes with it.
* A job `sh` starts in the background reads /dev/null, so fd 3 keeps the
* container's stdin for the `read`. It keeps what it knows in `$1` to `$3`,
* because a variable of its own would overwrite the caller's of the same name in
* the server's environment; the loop's own is set where no server starts.
*/
const FIRST_PROCESS = `
exec 3<&0
(shift 2; exec "$@") 3<&- &
set -- "$1" "$2" "$!"
{ while read -r signal; do kill -"$signal" "$3"; done; kill -9 -1; } <&3 &
wait "$3"
set -- "$1" "$2" "$?"
if [ -n "$2" ] && [ "$3" = 0 ]; then
  tar -cf ${PACKED} -C "$2" .
  set -- "$1" "$2" "$?"
fi
kill -9 -1 2>/dev/null
wait
rm -rf "$1"/* "$1"/.[!.]*
exit "$3"
`;
/**
* Refuses a Docker this module cannot work with. A socket file is reached only
* through the kernel its server runs on, so Docker has to run on this
* machine's own: not in a virtual machine and not on another host.
*/
async function requireDocker() {
	const endpoint = await asked("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
	if (!endpoint.startsWith("unix://")) throw elsewhere(`at ${endpoint}`);
	const kernel = await asked("version", "--format", "{{.Server.KernelVersion}}");
	if (kernel !== release()) throw elsewhere(`on kernel ${kernel} and this machine on ${release()}`);
}
/** The answer to a question about Docker itself, which fails only where Docker cannot be reached. */
async function asked(...question) {
	const { code, stdout, stderr } = await dockerAnswer(question);
	if (code !== 0) throw new DockerUnreachable(stderr);
	return stdout;
}
function elsewhere(where) {
	return /* @__PURE__ */ new Error(`Docker runs ${where}, and a container's socket file is reached only on the kernel it was made on: install Docker Engine on Linux, in place of Docker Desktop`);
}
/**
* What the input and its image say together, once Docker is one this module can
* work with. The entrypoint and its arguments are read from the image because
* `--entrypoint sh` drops both, and both must still run.
*/
async function resolved(input) {
	await requireDocker();
	const { Id, Config } = JSON.parse(await inspectedImage(input.image, "{{json .}}"));
	return {
		...input,
		env: input.env ?? {},
		tmpfs: input.tmpfs ?? {},
		files: input.files ?? {},
		deadlineMs: input.deadlineMs ?? DEADLINE_MS,
		id: Id,
		command: [...Config.Entrypoint ?? [], ...input.command ?? Config.Cmd ?? []],
		stopSignal: (Config.StopSignal ?? "TERM").replace(/^SIG/, "")
	};
}
/** `--mount` reads its value as one CSV record, so a comma or a quote in a path needs the quoting. */
function bindMount(host, container, ...options) {
	return `--mount=${[
		"type=bind",
		`source=${resolve(host)}`,
		`target=${container}`,
		...options
	].map((field) => `"${field.replaceAll("\"", "\"\"")}"`).join(",")}`;
}
/** Refuses a path no client on this machine could connect to; the short one inside the container would still work. */
function requireShortPath(socket) {
	const bytes = Buffer.byteLength(socket);
	if (bytes > SOCKET_PATH_BYTES) throw new Error(`the socket path ${socket} is ${bytes} bytes and Linux allows ${SOCKET_PATH_BYTES}: give a shorter \`scratch\``);
}
/**
* A file with no name, for the container's output: it takes the output of a
* container whose starter blocks its event loop, where a full pipe would stop
* the server, and it is gone with the last process that holds it.
*/
function unnamedFile(folder) {
	const path = join(folder, "output");
	const fd = openSync(path, "wx+", 384);
	unlinkSync(path);
	return fd;
}
/** The last lines of a file still being written; read by position, since its writers share the descriptor's offset. */
function lastLines(fd) {
	const { size } = fstatSync(fd);
	const from = Math.max(0, size - FAILURE_BYTES);
	const tail = Buffer.alloc(size - from);
	readSync(fd, tail, 0, tail.length, from);
	return tail.toString().trim().split("\n").slice(-30).join("\n");
}
/**
* Rejects where no server listens on the socket. The kernel refuses the
* connection as soon as the server has ended, before Docker has noticed, so a
* `ready` that resolved without the server never passes for a live one.
*/
async function requireListener(socket) {
	const connection = createConnection(socket);
	try {
		await once(connection, "connect");
	} catch (error) {
		throw new Error("`ready` resolved, but no server listens on the socket", { cause: error });
	} finally {
		connection.destroy();
	}
}
/** Resolves once `ms` have passed, and holds no script open once it is disposed. */
function timeLimit(ms) {
	const { promise, resolve: pass } = Promise.withResolvers();
	const timer = setTimeout(pass, ms);
	return {
		passed: promise,
		[Symbol.dispose]: () => clearTimeout(timer)
	};
}
/**
* Asks `ready` until it resolves, with a pause after each refusal, and gives up
* the moment the container ends or the deadline passes, in an attempt or in a
* pause. Answers why it gave up, with the last refusal, or nothing once the
* server is ready.
*/
async function untilReady({ ready, deadlineMs }, socket, exited) {
	using limit = timeLimit(deadlineMs);
	const late = limit.passed.then(() => {
		return `was not ready within ${deadlineMs} ms; ${existsSync(socket) ? "the socket was there" : "there was no socket"} at ${socket}`;
	});
	const over = exited.then((code) => `ended with status ${code} before it was ready`);
	const stopped = Promise.race([late, over]).then((why) => ({ why }));
	let refusal = "";
	const answered = async () => {
		try {
			await ready(socket);
			await requireListener(socket);
			return true;
		} catch (error) {
			refusal = `; the last attempt failed with "${messageOf(error)}"`;
			await setTimeout$1(POLL_MS$1);
			return false;
		}
	};
	let outcome = false;
	while (outcome === false) outcome = await Promise.race([stopped, answered()]);
	return outcome === true ? void 0 : `${outcome.why}${refusal}`;
}
/** Resolves once Docker has no container of that name, which a `docker run` that was itself killed does not wait for. */
async function untilRemoved(name) {
	const deadline = Date.now() + REMOVAL_MS;
	const listed = [
		"container",
		"ls",
		"--all",
		"--quiet",
		"--filter",
		`name=^${name}$`
	];
	while (await docker(listed) !== "") {
		if (Date.now() >= deadline) throw new Error(`the container ${name} is still there ${REMOVAL_MS} ms after it was ended; \`docker rm --force --volumes ${name}\` removes it`);
		await setTimeout$1(POLL_MS$1);
	}
}
async function madePlace(input) {
	await using made = new AsyncDisposableStack();
	const own = await mkdtemp(join(resolve(input.scratch), "r-"));
	made.defer(async () => await rm(own, {
		recursive: true,
		force: true
	}));
	const folder = join(own, "s");
	const socket = join(folder, posix.basename(input.socket));
	requireShortPath(socket);
	const output = unnamedFile(own);
	made.defer(() => closeSync(output));
	await mkdir(folder);
	await chmod(folder, 511);
	const kept = made.move();
	return {
		folder,
		socket,
		output,
		[Symbol.asyncDispose]: async () => await kept.disposeAsync()
	};
}
/** The one `docker run`, whose container lives until the stdin of the client answered here closes. */
function run({ id, command, socket, env, tmpfs, files }, packs, name, { folder, output }) {
	const inside = posix.dirname(socket);
	const client = spawn("docker", [
		"run",
		"--rm",
		"--interactive",
		"--pull=never",
		`--name=${name}`,
		"--network=none",
		...Object.keys(env).map((variable) => `--env=${variable}`),
		...Object.entries(tmpfs).map(([path, size]) => `--tmpfs=${path}:size=${size}`),
		...Object.entries(files).map(([path, host]) => bindMount(host, path, "readonly")),
		bindMount(folder, inside),
		...packs === void 0 ? [] : [bindMount(packs.into, PACKED)],
		"--entrypoint=sh",
		id,
		"-c",
		FIRST_PROCESS,
		"sh",
		inside,
		packs?.data ?? "",
		...command
	], {
		env: {
			...process.env,
			...env
		},
		stdio: [
			"pipe",
			output,
			output
		],
		detached: true
	});
	const stdin = must(client.stdin);
	stdin.on("error", () => {});
	return {
		client,
		stdin,
		exited: ended(client)
	};
}
/**
* Runs one container, and hands it over once it is ready and `finish` has
* resolved. `finish` answers why the container is given up, or nothing.
*/
async function started(container, finish = async () => void 0, packs) {
	await using made = new AsyncDisposableStack();
	const place = made.use(await madePlace(container));
	const name = `run-container-${randomUUID()}`;
	const { client, stdin, exited } = run(container, packs, name, place);
	const end = async () => {
		client.ref();
		stdin.end();
		await exited;
	};
	made.defer(async () => {
		await end();
		await untilRemoved(name);
	});
	const { socket, output } = place;
	const failure = await untilReady(container, socket, exited) ?? await finish({
		socket,
		stdin,
		exited,
		output
	});
	if (failure !== void 0) {
		await end();
		throw new Error(`${container.image} ${failure}; its last output:\n${lastLines(output)}`);
	}
	client.unref();
	const running = made.move();
	return {
		name,
		socket,
		[Symbol.asyncDispose]: async () => await running.disposeAsync()
	};
}
// kept-copies.ts
/**
* A folder of files that are expensive to make and are kept for later runs,
* each found by a name that says what it was made from.
*
* A run works on a file of its own, never on the kept one. It fills that file
* and links it at the kept name once it is whole and on the disk, so a copy is
* never seen half written, whatever moment its maker is killed at. A run that
* finds a copy links it at a name of its own, so removing the copy takes
* nothing from a run that is reading it.
*
* The folder can hold files of others. Only one whose whole name is of the form
* this module gives is ever read or removed.
*/
/** How many copies a folder keeps, those of last use first. */
const COPIES = 5;
const POLL_MS = 200;
const NAME = "[0-9a-f]{64}";
const COPY = new RegExp(`^${NAME}\\.copy$`);
/** The folder gives this run no copy, so a caller does without one. */
var CannotKeep = class extends Error {
	constructor(why, cause) {
		super(why, { cause });
		this.name = "CannotKeep";
	}
};
/** Every failure of the folder itself, as the one refusal a caller goes on after. */
async function keeping(work) {
	try {
		return await work();
	} catch (error) {
		throw new CannotKeep(messageOf(error), error);
	}
}
/** What `work` answers about a file, or `gone` where another run has just removed that. */
async function unlessGone(work, gone) {
	try {
		return await work();
	} catch (error) {
		if (hasCode(error, "ENOENT")) return gone;
		throw error;
	}
}
/** `<name>.<boot id>.<pid>.<start tick>.<random>.run`, a run's own file, which names the process it belongs to. */
const OWN = new RegExp(`^${NAME}\\.([0-9a-f-]{36})\\.(\\d+)\\.(\\d+)\\.[0-9a-f]{8}\\.run$`);
/** A lock, or a file that its waiters put beside it. */
const LOCK = new RegExp(`^(${NAME}\\.lock)(?:\\.(?:[0-9a-f-]+|claim|moved))*$`);
async function ownPath(folder, name) {
	const me = await thisProcess();
	const random = randomBytes(4).toString("hex");
	return join(folder, [
		name,
		me.bootId,
		me.pid,
		me.startTicks,
		random,
		"run"
	].join("."));
}
/**
* The lock at `path` where it is free, or which turn of a live process has it:
* every turn links a file of its own there, so two of one process differ too.
*/
async function lockOrTurn(path) {
	try {
		return await lock(path, 0);
	} catch (error) {
		if (!(error instanceof LockHeld)) throw error;
	}
	return await unlessGone(async () => {
		const { ino, mtimeMs } = await stat(path);
		return `${ino} ${mtimeMs}`;
	}, "over");
}
/**
* This run's turn to make the copy, or nothing once the run that had it before
* is done. A run waits for one other at most, whatever comes of that one.
*/
async function turn(path, what) {
	const first = await lockOrTurn(path);
	if (typeof first !== "string") return first;
	process.stderr.write(`Waiting for another run, which is building ${what}\n`);
	for (;;) {
		await setTimeout$1(POLL_MS);
		const now = await lockOrTurn(path);
		if (now === first) continue;
		if (typeof now !== "string") await now[Symbol.asyncDispose]();
		return;
	}
}
/** Removes what runs that are gone left, their locks included. */
async function sweep(folder) {
	const boot = await bootId();
	const locks = /* @__PURE__ */ new Set();
	for (const file of await readdir(folder)) {
		const [, from = "", pid, startTicks] = OWN.exec(file) ?? [];
		const holder = {
			pid: Number(pid),
			bootId: from,
			startTicks: Number(startTicks)
		};
		if (from !== "" && !await alive(holder, boot)) await rm(join(folder, file), { force: true });
		const beside = LOCK.exec(file)?.[1];
		if (beside !== void 0) locks.add(beside);
	}
	for (const each of locks) {
		const taken = await lockOrTurn(join(folder, each));
		if (typeof taken !== "string") await taken[Symbol.asyncDispose]();
	}
}
/** Marks a copy as used now, under any of its names. */
async function mark(path) {
	const now = /* @__PURE__ */ new Date();
	await utimes(path, now, now);
}
/** Puts a filled file at the kept name; one that another run put there first serves as well. */
async function keep(own, copy) {
	const file = await open(own, "r");
	try {
		await file.sync();
	} finally {
		await file.close();
	}
	await mark(own);
	await linked(own, copy);
}
async function removeOldest(folder) {
	const copies = [];
	for (const file of await readdir(folder)) {
		if (!COPY.test(file)) continue;
		const path = join(folder, file);
		const at = await unlessGone(async () => (await stat(path)).mtimeMs, void 0);
		if (at !== void 0) copies.push({
			path,
			at
		});
	}
	for (const { path } of copies.toSorted((a, b) => b.at - a.at).slice(COPIES)) await rm(path, { force: true });
}
/**
* Answers the copy `name` names, made by `make` where the folder has none and
* no other run is making it. `make` fills the empty file it is handed. Rejects
* with `CannotKeep` where the folder is at fault or the run this one waited for
* kept nothing, and with `make`'s own error where that fails.
*/
async function heldCopy({ folder: given, what, name: named }, make) {
	const folder = resolve(given);
	const name = await named();
	const copy = join(folder, `${name}.copy`);
	const own = await keeping(async () => {
		await mkdir(folder, {
			recursive: true,
			mode: 448
		});
		return await ownPath(folder, name);
	});
	await using held = new AsyncDisposableStack();
	const owned = () => held.defer(async () => await rm(own, { force: true }));
	const take = async () => {
		if (!await unlessGone(async () => await linked(copy, own), false)) return false;
		owned();
		await mark(own);
		return true;
	};
	let kept = copy;
	if (!await keeping(take)) {
		await using mine = await keeping(async () => await turn(join(folder, `${name}.lock`), what));
		if (!await keeping(take)) {
			if (mine === void 0) throw new CannotKeep("the run it waited for kept nothing");
			process.stderr.write(`Building ${what}, to be kept in ${folder}\n`);
			await keeping(async () => {
				await sweep(folder);
				await writeFile(own, "", {
					flag: "wx",
					mode: 384
				});
			});
			owned();
			await make(own);
			if (await named() !== name) {
				process.stderr.write(`Not keeping ${what}: what it is built from changed meanwhile\n`);
				kept = void 0;
			} else await keeping(async () => {
				await keep(own, copy);
				await removeOldest(folder);
			});
		}
	}
	const done = held.move();
	return {
		path: own,
		kept,
		[Symbol.asyncDispose]: async () => await done.disposeAsync()
	};
}
// prepared-data.ts
/**
* A server's data that is built once on a machine. One container builds it,
* stops its server and packs the data folder into a kept copy, and every run
* starts a container whose data folder is unpacked from that before its server
* starts.
*/
/** How a copy is packed, for its name: releases that pack otherwise can share a folder. */
const PACKING = "tar";
/** Runs in the server's place: fills the data folder `$1` and becomes the entrypoint, which finds a server's data there. */
const UNPACK = `tar -xpf ${PACKED} -C "$1" && shift && exec "$@"`;
/** The server did not stop cleanly or its data was not packed, so there is nothing to keep. */
var CannotPack = class extends Error {};
/** The digest of a file's mode and content, or of a folder's files by their paths in it. */
async function digestOf(path) {
	const about = await stat(path);
	const hash = createHash("sha256").update(`${about.mode} `);
	if (about.isDirectory()) {
		const files = (await readdir(path, {
			recursive: true,
			withFileTypes: true
		})).filter((entry) => !entry.isDirectory());
		for (const file of files.map((entry) => join(entry.parentPath, entry.name)).toSorted()) hash.update(JSON.stringify([relative(path, file), await digestOf(file)]));
	} else hash.update(await readFile(path));
	return hash.digest("hex");
}
/** A record's entries in one order, whatever order the caller wrote them in. */
function sorted(record) {
	return Object.entries(record).toSorted(([a], [b]) => a < b ? -1 : 1);
}
/** The name of the copy that belongs to these inputs: another one as soon as any of them differs. */
async function nameFor({ id, command, env, files, data, from }) {
	const mounted = [];
	for (const [path, host] of sorted(files)) mounted.push([path, await digestOf(host)]);
	const read = [];
	for (const each of from) read.push("text" in each ? ["text", each.text] : ["path", await digestOf(each.path)]);
	const inputs = [
		PACKING,
		id,
		command,
		sorted(env),
		data,
		mounted,
		read
	];
	return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}
/** Runs `build` on a server that is ready. Answers why it gave up, or nothing once the state is there. */
async function built({ build }, { deadlineMs }, { socket, exited }) {
	using limit = timeLimit(deadlineMs);
	return await Promise.race([
		exited.then((code) => `ended with status ${code} during \`build\``),
		limit.passed.then(() => `was not built within ${deadlineMs} ms`),
		build(socket).then(() => void 0, (error) => `failed in \`build\` with "${messageOf(error)}"`)
	]);
}
/**
* Has a built server stop and its data packed, after which its container ends.
* A server that was killed instead would leave data that every start has to
* recover, so the data of one that does not stop cleanly is not kept.
*/
async function packed({ stopSignal, deadlineMs }, { stdin, exited, output }) {
	using limit = timeLimit(deadlineMs);
	stdin.write(`${stopSignal}\n`);
	const status = await Promise.race([exited, limit.passed]);
	if (status === 0) return;
	throw new CannotPack(`stopping the server and packing its data ${status === void 0 ? `took over ${deadlineMs} ms` : `ended with status ${status}`}: ${lastLines(output).split("\n").slice(-2).join("; ")}`);
}
/** Starts a server on a kept copy, which this run builds first where there is none. */
async function startedOnCopy(container, prepared) {
	const { data, from, folder } = prepared;
	const what = `the data of ${container.image}`;
	const name = async () => await nameFor({
		...container,
		data,
		from
	});
	await using copy = await heldCopy({
		folder,
		what,
		name
	}, async (into) => {
		const pack = async (ready) => await built(prepared, container, ready) ?? await packed(container, ready);
		await using _ = await started(container, pack, {
			data,
			into
		});
	});
	try {
		return await started({
			...container,
			command: [
				"sh",
				"-c",
				UNPACK,
				"sh",
				data,
				...container.command
			],
			files: {
				...container.files,
				[PACKED]: copy.path
			}
		});
	} catch (error) {
		if (copy.kept === void 0) throw error;
		throw new Error(`${messageOf(error)}\nIt started from the copy ${copy.kept}. Where that is at fault, remove it, and the next run builds it again`, { cause: error });
	}
}
/**
* Starts a server on data that is built once on this machine. The run that
* builds it starts from the copy like every later one, and a run that cannot
* have a copy builds the data in its own container.
*/
async function startedPrepared(container, prepared) {
	if (!(prepared.data in container.tmpfs)) throw new Error(`\`prepared.data\` is ${prepared.data}, which is none of the paths of \`tmpfs\``);
	try {
		return await startedOnCopy(container, prepared);
	} catch (error) {
		if (!(error instanceof CannotKeep || error instanceof CannotPack)) throw error;
		process.stderr.write(`Building the data of ${container.image} for this run alone: ${error.message}\n`);
	}
	return await started(container, async (ready) => await built(prepared, container, ready));
}
// run-container.ts
/**
* One container that ends with the process that started it, on a server of its
* own or on data that is built once. How a container lives and ends is
* `container.ts`, and how its data is built, kept and found is
* `prepared-data.ts`.
*/
/**
* Starts one container and answers its name and its socket once `ready` has
* resolved. The container ends when it is disposed or when this process ends,
* however it ends. Rejects, with the container's last output and nothing left
* behind, where it ends or the deadline passes before it is ready.
*/
async function startRunContainer(input) {
	const { prepared, ...own } = input;
	const container = await resolved(own);
	return prepared === void 0 ? await started(container) : await startedPrepared(container, prepared);
}
export { startRunContainer };
