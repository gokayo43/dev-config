import { a as lock, i as hasCode, n as alive, o as thisProcess, r as bootId, t as LockHeld } from "./file-lock-CAFzH8ff.js";
import { must } from "./narrowing.js";
import { chmod, link, mkdir, mkdtemp, open, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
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
	constructor(why) {
		super(`Docker cannot be reached: ${why}`);
		this.name = "DockerUnreachable";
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
// kept-copies.ts
/**
* A folder of files that are expensive to make and are kept for later runs,
* each found by a name that says what it was made from.
*
* A run works on a file of its own, never on the kept one. It fills that file
* and links it at the kept name once it is whole and on the disk, so a copy is
* never seen half written, whatever moment its maker is killed at. A run that
* finds a copy links it at a name of its own, so removing the copy takes
* nothing from a run that is reading it. A run's own file names the process it
* belongs to, and the next run that makes a copy removes those whose process is
* gone.
*/
/** How many copies a folder keeps, those of last use first. */
const COPIES = 5;
const POLL_MS$1 = 200;
const COPY = ".copy";
const LOCK = ".lock";
/** A lock, and whatever file its waiters put beside it. */
const LOCKS = /^([^.]+)\.lock/;
/** `<name>.<boot id>.<pid>.<start tick>.<random>.run`, a run's own file. */
const OWN = /^([^.]+)\.([^.]+)\.(\d+)\.(\d+)\.[^.]+\.run$/;
/** The digest of a file's content, or of a folder's files by their paths in it. */
async function contentOf(path) {
	const hash = createHash("sha256");
	if ((await stat(path)).isDirectory()) {
		const files = (await readdir(path, {
			recursive: true,
			withFileTypes: true
		})).filter((entry) => !entry.isDirectory());
		for (const file of files.map((entry) => join(entry.parentPath, entry.name)).toSorted()) hash.update(JSON.stringify([relative(path, file), await contentOf(file)]));
	} else hash.update(await readFile(path));
	return hash.digest("hex");
}
/** A record's entries in one order, whatever order the caller wrote them in. */
function sorted(record) {
	return Object.entries(record).toSorted(([a], [b]) => a < b ? -1 : 1);
}
/** The name of the copy that belongs to these inputs: another one as soon as any of them differs. */
async function nameFor({ image, command, env, files, data, from }) {
	const mounted = [];
	for (const [path, host] of sorted(files)) mounted.push([path, await contentOf(host)]);
	const read = [];
	for (const each of from) read.push(typeof each === "string" ? ["text", each] : ["path", await contentOf(each.path)]);
	const inputs = [
		image,
		command,
		sorted(env),
		data,
		mounted,
		read
	];
	return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}
/** The folder cannot take or give a copy, so a caller does without one. */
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
		throw new CannotKeep(error instanceof Error ? error.message : String(error), error);
	}
}
/** Whether the copy was there to be linked at `own`. */
async function taken(copy, own) {
	try {
		await link(copy, own);
		return true;
	} catch (error) {
		if (hasCode(error, "ENOENT")) return false;
		throw error;
	}
}
async function ownPath(folder, name) {
	await mkdir(folder, {
		recursive: true,
		mode: 448
	});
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
/** Puts a filled file at the kept name; one that another run put there first serves as well. */
async function keep(own, copy) {
	const file = await open(own, "r");
	try {
		await file.sync();
	} finally {
		await file.close();
	}
	try {
		await link(own, copy);
	} catch (error) {
		if (!hasCode(error, "EEXIST")) throw error;
	}
}
/** Removes what runs that are gone left, and answers the names that a live run has a file of. */
async function swept(folder) {
	const boot = await bootId();
	const files = await readdir(folder);
	const names = /* @__PURE__ */ new Set();
	for (const file of files) {
		const [, name, from = "", pid, startTicks] = OWN.exec(file) ?? [];
		if (name === void 0) continue;
		const holder = {
			pid: Number(pid),
			bootId: from,
			startTicks: Number(startTicks)
		};
		if (await alive(holder, boot)) names.add(name);
		else await rm(join(folder, file), { force: true });
	}
	for (const name of new Set(files.map((file) => LOCKS.exec(file)?.[1]))) if (name !== void 0) await clearDead(join(folder, `${name}${LOCK}`));
	return names;
}
/** Takes a lock and lets it go, which clears it and what is beside it where their processes are gone. */
async function clearDead(path) {
	try {
		await using _ = await lock(path, 0);
	} catch (error) {
		if (!(error instanceof LockHeld)) throw error;
	}
}
/** When a copy was last used, or nothing where another run has just removed it. */
async function lastUse(path) {
	try {
		return (await stat(path)).mtimeMs;
	} catch (error) {
		if (hasCode(error, "ENOENT")) return void 0;
		throw error;
	}
}
async function removeOldest(folder) {
	const busy = await swept(folder);
	const copies = [];
	for (const file of await readdir(folder)) {
		const at = file.endsWith(COPY) ? await lastUse(join(folder, file)) : void 0;
		if (at !== void 0) copies.push({
			file,
			at
		});
	}
	for (const { file } of copies.toSorted((a, b) => b.at - a.at).slice(COPIES)) if (!busy.has(file.slice(0, -5))) await rm(join(folder, file), { force: true });
}
/**
* Answers the copy `name` names, made by `make` where the folder has none: one
* run makes it while the others wait. `make` fills the empty file it is handed.
* Rejects with `CannotKeep` where the folder is at fault, and with `make`'s own
* error where that fails.
*/
async function heldCopy({ folder: given, what, name: named }, make) {
	const folder = resolve(given);
	const name = await named();
	const copy = join(folder, `${name}${COPY}`);
	const own = await keeping(async () => await ownPath(folder, name));
	await using held = new AsyncDisposableStack();
	const owned = () => held.defer(async () => await rm(own, { force: true }));
	const start = async () => {
		const found = await keeping(async () => await taken(copy, own));
		if (found) owned();
		return found;
	};
	if (!await start()) {
		let said = false;
		await using _ = await keeping(async () => await lock(join(folder, `${name}${LOCK}`), 1e400, async (next) => {
			if (next !== "wait") return;
			if (!said) process.stderr.write(`Waiting for another run, which is building ${what}\n`);
			said = true;
			await setTimeout$1(POLL_MS$1);
		}));
		if (!await start()) {
			process.stderr.write(`Building ${what}, to be kept in ${folder}\n`);
			await keeping(async () => {
				await swept(folder);
				await writeFile(own, "", {
					flag: "wx",
					mode: 384
				});
			});
			owned();
			await make(own);
			if (await named() !== name) process.stderr.write(`Not keeping ${what}: what it is built from changed meanwhile\n`);
			else await keeping(async () => {
				await keep(own, copy);
				await removeOldest(folder);
			});
		}
	}
	const kept = held.move();
	return {
		path: own,
		used: async () => {
			const now = /* @__PURE__ */ new Date();
			await utimes(own, now, now);
		},
		[Symbol.asyncDispose]: async () => await kept.disposeAsync()
	};
}
// run-container.ts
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
*
* With `prepared`, the server's data is built once. A container builds it, stops
* its server and packs the data folder, and every run then starts a container
* whose data folder is unpacked from that before its server starts.
*/
const POLL_MS = 200;
const DEADLINE_MS = 12e4;
const REMOVAL_MS = 3e4;
const FAILURE_BYTES = 65536;
/** What Linux holds of a socket's path: `sun_path` is 108 bytes, its closing zero included. */
const SOCKET_PATH_BYTES = 107;
/**
* Where a container finds the packed data: a file it fills when it packs, and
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
/** Runs in the server's place: fills the data folder `$1` and becomes the entrypoint, which finds a server's data there. */
const UNPACK = `tar -xpf ${PACKED} -C "$1" && shift && exec "$@"`;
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
* The entrypoint and its arguments are read from the image because
* `--entrypoint sh` drops both, and both must still run.
*/
async function imageOf({ image, command }) {
	const { Id, Config } = JSON.parse(await inspectedImage(image, "{{json .}}"));
	return {
		id: Id,
		command: [...Config.Entrypoint ?? [], ...command ?? Config.Cmd ?? []],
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
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
/**
* Asks `ready` until it resolves, with a pause after each refusal, and gives up
* the moment the container ends or the deadline passes, in an attempt or in a
* pause. Answers why it gave up, with the last refusal, or nothing once the
* server is ready.
*/
async function untilReady({ ready, deadlineMs = DEADLINE_MS }, socket, exited) {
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
			await setTimeout$1(POLL_MS);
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
		await setTimeout$1(POLL_MS);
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
function run(input, { image, command, packs = "", mounts = [] }, name, { folder, output }) {
	const { env = {}, tmpfs = {}, files = {} } = input;
	const inside = posix.dirname(input.socket);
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
		...mounts,
		"--entrypoint=sh",
		image,
		"-c",
		FIRST_PROCESS,
		"sh",
		inside,
		packs,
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
async function started(input, launch, finish = async () => void 0) {
	await using made = new AsyncDisposableStack();
	const place = made.use(await madePlace(input));
	const name = `run-container-${randomUUID()}`;
	const { client, stdin, exited } = run(input, launch, name, place);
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
	const failure = await untilReady(input, socket, exited) ?? await finish({
		socket,
		stdin,
		exited,
		output
	});
	if (failure !== void 0) {
		await end();
		throw new Error(`${input.image} ${failure}; its last output:\n${lastLines(output)}`);
	}
	client.unref();
	const running = made.move();
	return {
		name,
		socket,
		[Symbol.asyncDispose]: async () => await running.disposeAsync()
	};
}
/** Runs `build` on a server that is ready. Answers why it gave up, or nothing once the state is there. */
async function built({ build }, { deadlineMs = DEADLINE_MS }, { socket, exited }) {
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
async function packed({ stopSignal }, { deadlineMs = DEADLINE_MS }, { stdin, exited, output }) {
	using limit = timeLimit(deadlineMs);
	stdin.write(`${stopSignal}\n`);
	const status = await Promise.race([exited, limit.passed]);
	if (status === 0) return;
	throw new CannotKeep(`stopping the server and packing its data ${status === void 0 ? `took over ${deadlineMs} ms` : `ended with status ${status}`}: ${lastLines(output).split("\n").slice(-2).join("; ")}`);
}
/** Starts a server on data that is built once on this machine; the run that builds it starts from the copy like every later one. */
async function startedPrepared(input, prepared, image) {
	const { env = {}, files = {} } = input;
	const { data, from, folder } = prepared;
	const what = `the data of ${input.image}`;
	const launch = {
		image: image.id,
		command: image.command
	};
	const name = async () => await nameFor({
		...launch,
		env,
		files,
		data,
		from
	});
	try {
		await using copy = await heldCopy({
			folder,
			what,
			name
		}, async (path) => {
			await using _ = await started(input, {
				...launch,
				packs: data,
				mounts: [bindMount(path, PACKED)]
			}, async (ready) => await built(prepared, input, ready) ?? await packed(image, input, ready));
		});
		return await started(input, {
			...launch,
			command: [
				"sh",
				"-c",
				UNPACK,
				"sh",
				data,
				...image.command
			],
			mounts: [bindMount(copy.path, PACKED, "readonly")]
		}, async () => {
			await copy.used();
		});
	} catch (error) {
		if (!(error instanceof CannotKeep)) throw error;
		process.stderr.write(`Building ${what} for this run alone: ${error.message}\n`);
	}
	return await started(input, launch, async (ready) => await built(prepared, input, ready));
}
/**
* Starts one container and answers its name and its socket once `ready` has
* resolved. The container ends when it is disposed or when this process ends,
* however it ends. Rejects, with the container's last output and nothing left
* behind, where it ends or the deadline passes before it is ready.
*/
async function startRunContainer(input) {
	const { prepared, tmpfs = {} } = input;
	if (prepared !== void 0 && !(prepared.data in tmpfs)) throw new Error(`\`prepared.data\` is ${prepared.data}, which is none of the paths of \`tmpfs\``);
	await requireDocker();
	const image = await imageOf(input);
	return prepared === void 0 ? await started(input, {
		image: input.image,
		command: image.command
	}) : await startedPrepared(input, prepared, image);
}
export { startRunContainer };
