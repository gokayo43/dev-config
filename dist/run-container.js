import { n as messageOf, t as hasCode } from "./errors-GgzA-H3D.js";
import { must } from "./narrowing.js";
import { t as linked } from "./file-lock-D9Vj8EuT.js";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { access, chmod, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { constants as constants$1, release, tmpdir } from "node:os";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as setTimeout$1 } from "node:timers/promises";
import { once } from "node:events";
import { createConnection } from "node:net";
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
			resolve(signal === null ? Number(code) : 128 + constants$1.signals[signal]);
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
/**
* What is said when a later pull may go well: the registry refuses an address that asks too often, and GitHub's machines
* share theirs with strangers, or it could not be reached. Docker 29 leaves the code `toomanyrequests` out and repeats
* the registry's own words. An image that is not there is said in other words.
*/
const PASSES = /toomanyrequests|(?:rate|limit) exceeded|pull rate limit|too many requests|no such host|network is unreachable|\b50[0234]\b|timeout|timed out|connection re(?:set|fused)|\bEOF\b/i;
/** Milliseconds before each further pull, some two minutes in all. */
const PAUSES = [
	3e3,
	8e3,
	2e4,
	4e4,
	6e4
];
/** An official image of Docker Hub by its digest, under any of the names {@link placesOf} answers. */
const OFFICIAL = /^(?:(?:docker\.io|public\.ecr\.aws\/docker|mirror\.gcr\.io)\/library\/)?([a-z0-9._-]+(?::[\w.-]+)?@sha256:[0-9a-f]{64})$/;
/**
* The names `image` may be pulled by, the caller's own first. Amazon and Google keep copies of Docker Hub's official
* images, and a digest names the same bytes at each. By a tag alone a copy may be behind, so such an image has one name.
*/
function placesOf(image) {
	const name = OFFICIAL.exec(image)?.[1];
	if (name === void 0) return [image];
	const all = [
		"docker.io",
		"public.ecr.aws/docker",
		"mirror.gcr.io"
	].map((place) => `${place}/library/${name}`);
	const own = image === name ? all[0] : image;
	return [image, ...all.filter((place) => place !== own)];
}
/** Pulls an image from the first of `places` that gives it, and answers which; only the first can say that there is none. */
async function pull(places, pauses) {
	let refusal;
	for (const [index, place] of places.entries()) try {
		await docker([
			"pull",
			"--quiet",
			place
		]);
		return place;
	} catch (error) {
		if (!(error instanceof Error)) throw error;
		if (index === 0) {
			if (!PASSES.test(error.message)) throw error;
			refusal = error;
		}
		const next = places[index + 1];
		process.stderr.write(`${place}: ${error.message}\n${next === void 0 ? "" : `Pulling ${next}\n`}`);
	}
	const [pause, ...later] = pauses;
	if (pause === void 0) throw refusal;
	const wait = pause * (.5 + Math.random());
	process.stderr.write(`Pulling it again in ${Math.round(wait / 1e3)} s\n`);
	await setTimeout$1(wait);
	return await pull(places, later);
}
/** What `docker image inspect` answers in `format`, the image pulled first where this machine does not have it. */
async function inspectedImage(image, format, pauses = PAUSES) {
	const inspect = (name) => [
		"image",
		"inspect",
		"--format",
		format,
		name
	];
	const places = placesOf(image);
	for (const place of places) {
		const held = await dockerAnswer(inspect(place));
		if (held.code === 0) return held.stdout;
	}
	process.stderr.write(`Pulling ${image}, which this machine does not have yet\n`);
	return await docker(inspect(await pull(places, pauses)));
}
// flock.ts
/**
* The kernel's lock on an open file (`flock(2)`), taken by util-linux's command,
* since neither Bun nor Node has the call. The kernel lets go of it once the
* process that has the file open is gone, SIGKILL included, whatever pid
* namespace that ran in.
*/
/**
* Runs `flock` on an open file or folder. The lock belongs to what both processes have
* open, so it stays once the command has ended, until this one closes `fd`.
*/
async function flock(fd, ...how) {
	const child = spawn("flock", [...how, "3"], { stdio: [
		"ignore",
		"ignore",
		"pipe",
		fd
	] });
	try {
		const [status, said] = await Promise.all([ended(child), text(must(child.stderr))]);
		return {
			status,
			said: said.trim()
		};
	} catch (error) {
		if (!hasCode(error, "ENOENT")) throw error;
		throw new Error("`flock` is not on PATH: install util-linux", { cause: error });
	}
}
/**
* Takes the lock of what `fd` has open, and answers whether it has it: `false`
* is another process that kept it for all of `withinMs`, for which there is no
* limit where absent. `what` names the lock where there is none to be had.
*/
async function lock(fd, what, withinMs) {
	const { status, said } = await flock(fd, "-x", ...withinMs === void 0 ? [] : ["-w", String(withinMs / 1e3)]);
	if (status === 1 && withinMs !== void 0) return false;
	if (status !== 0) throw new Error(`\`flock\` could not lock ${what}, it ended with ${status}: ${said}`);
	return true;
}
// run-folder.ts
/**
* A folder of one run, where a server's socket has a short path whatever the
* caller's own folders are called.
*
* It stands in the system's temporary folder, and the run holds an exclusive
* lock on it (`flock(2)`) for as long as its process lives. The kernel lets go of
* that when the process is gone, SIGKILL included, and never while the process
* lives, its event loop blocked or not. So each start tries the lock of the
* folders it finds there, and removes those it gets. systemd's cleaner of
* temporary files skips a locked folder and all that is in it as well.
*
* Between the making of a folder and the lock on it, it looks like one whose run
* is gone. It therefore has a name no start looks for until it is locked. The
* lock is on the open folder, so it outlasts the change of name.
*/
/** What Linux holds of a socket's path: `sun_path` is 108 bytes, its closing zero included. */
const SOCKET_PATH_BYTES = 107;
/** How a folder's name begins, before the six letters and digits of `mkdtemp`: once its run holds the lock, and until then. */
const NAME$1 = "run-container-";
const UNFINISHED = "run-container.";
const FORM = /^run-container-[0-9A-Za-z]{6}$/;
/** The folder to make a run's folder in: the temporary one, or `/tmp` where the path of a socket would not fit in that. */
async function roomFor(socket) {
	const bytesIn = (root) => Buffer.byteLength(join(root, `${NAME$1}XXXXXX`, socket));
	const own = resolve(tmpdir());
	if (bytesIn(own) <= SOCKET_PATH_BYTES) return own;
	const name = basename(socket);
	if (bytesIn("/tmp") > SOCKET_PATH_BYTES) throw new Error(`the path of the socket ${name} is ${bytesIn("/tmp")} bytes even in /tmp, and Linux allows ${SOCKET_PATH_BYTES}: give a shorter name in \`socket\``);
	if (!await canMakeIn("/tmp")) throw new Error(`the path of the socket ${name} is ${bytesIn(own)} bytes in ${own}, Linux allows ${SOCKET_PATH_BYTES}, and this user cannot write in /tmp, which is used in its place: give a shorter \`TMPDIR\` or a shorter name in \`socket\``);
	return "/tmp";
}
async function canMakeIn(folder) {
	return await access(folder, constants.W_OK | constants.X_OK).then(() => true, () => false);
}
/** Opens a folder, and neither a file nor a link to a folder. A number, since a `FileHandle` that is collected closes. */
function opened(folder) {
	return openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
}
/** Removes a folder of this user whose lock is free, and holds that lock meanwhile. Rejects where it cannot ask. */
async function removeLeft(folder) {
	const fd = opened(folder);
	try {
		if (fstatSync(fd).uid !== process.geteuid?.()) return;
		const { status } = await flock(fd, "-n", "-x");
		if (status === 0) await rm(folder, {
			recursive: true,
			force: true
		});
	} finally {
		closeSync(fd);
	}
}
/** Removes what runs that are gone have left. What it cannot list, ask or remove stays, and fails no start. */
async function sweep$1(root) {
	for (const name of await readdir(root).catch(() => [])) if (FORM.test(name)) await removeLeft(join(root, name)).catch(() => {});
}
/**
* Makes a folder in which `socket`, a path relative to it, is one a client can
* connect to, and removes what runs that are gone have left. `between` runs
* where the folder is made and not locked yet, which is where a race probe holds
* a start.
*/
async function runFolder(socket, between = async () => {}) {
	const root = await roomFor(socket);
	await sweep$1(root);
	await using made = new AsyncDisposableStack();
	const held = made.use(new DisposableStack());
	const unfinished = await mkdtemp(join(root, UNFINISHED));
	let path = unfinished;
	made.defer(async () => await rm(path, {
		recursive: true,
		force: true
	}));
	const fd = opened(unfinished);
	held.defer(() => closeSync(fd));
	await between();
	await lock(fd, "the run's folder");
	const finished = join(root, `${NAME$1}${unfinished.slice(-6)}`);
	await rename(unfinished, finished);
	path = finished;
	const kept = made.move();
	return {
		path,
		[Symbol.asyncDispose]: async () => await kept.disposeAsync()
	};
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
const POLL_MS = 200;
const DEADLINE_MS = 12e4;
const REMOVAL_MS = 3e4;
const FAILURE_BYTES = 65536;
/**
* Where a container has the packed data: a file it fills when it packs, and
* reads when it unpacks. Compressed where the image has `zstd`: a MySQL's 365 MB
* of data make 40 then, and every build writes a copy to the machine's drive.
*/
const PACKED = "/prepared-data";
/**
* The same data uncompressed, in the data folder and so in memory, while it is
* packed or unpacked. A pipe between `tar` and `zstd` would need no room, but with
* 20 runnable processes a core a server was ready through one in up to 113
* seconds, and 1.6 seconds later than without compression through this file.
*/
const UNPACKED = ".prepared-data";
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
  if command -v zstd >/dev/null; then
    tar -cf "$2/${UNPACKED}" --exclude="./${UNPACKED}" -C "$2" . && zstd -1 -qc "$2/${UNPACKED}" > ${PACKED}
  else
    tar -cf ${PACKED} -C "$2" .
  fi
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
/**
* A file with no name, for the container's output: it takes the output of a
* container whose starter blocks its event loop, where a full pipe would stop
* the server, and it is gone with the last process that holds it.
*/
function unnamedFile(folder) {
	const path = join(folder, `run-container-${randomUUID()}`);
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
	const beneath = join("s", posix.basename(input.socket));
	const own = made.use(await runFolder(beneath));
	const socket = join(own.path, beneath);
	const mounted = dirname(socket);
	await mkdir(mounted);
	await chmod(mounted, 511);
	const output = unnamedFile(resolve(input.scratch));
	made.defer(() => closeSync(output));
	const kept = made.move();
	return {
		folder: own.path,
		mounted,
		socket,
		output,
		[Symbol.asyncDispose]: async () => await kept.disposeAsync()
	};
}
/** The one `docker run`, whose container lives until the stdin of the client answered here closes. */
function run({ id, command, socket, env, tmpfs, files }, packs, name, { mounted, output }) {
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
		bindMount(mounted, inside),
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
	const { folder, socket, output } = place;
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
		folder,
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
* One run makes a copy at a time. A run that misses it takes the lock of that
* copy, waits while another run makes it, and then looks again. The kernel lets
* go of the lock once its holder is gone, in another pid namespace too, where a
* test suite may run, so nobody waits for a run that was killed. One that hangs
* is waited for no longer than `WAIT_MS`.
*
* The folder can hold files of others. Only one whose whole name is of the form
* this module gives is ever read or removed.
*/
/**
* How much the copies of a folder may take together, those of last use first.
* A number of copies would bound neither the disk nor how often one is built
* again: branches with different schemas each want their own.
*/
const MOST_BYTES = 5e9;
/** How long a copy stays that no run takes. Most are of one branch's schema, which nobody asks for once that has landed. */
const UNUSED_MS = 864e5;
/** No run has a file of its own for longer: it lets go once its server is up, which its deadlines bound. */
const LEFT_MS = 36e5;
/** How long a run waits for others that make the copy it wants, before it does without one. */
const WAIT_MS = 3e5;
const NAME = "[0-9a-f]{64}";
const COPY = new RegExp(`^${NAME}\\.copy$`);
/** A run's own file, and the empty one whose lock the maker of a copy holds. */
const LEFT = new RegExp(`^${NAME}\\.([0-9a-f]{16}\\.run|making)$`);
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
/** A folder's files whose names have the form; one that goes meanwhile is left out. */
async function filesOf(folder, form) {
	const files = [];
	for (const file of await readdir(folder)) {
		if (!form.test(file)) continue;
		const path = join(folder, file);
		const about = await unlessGone(async () => await stat(path), void 0);
		if (about === void 0) continue;
		files.push({
			path,
			bytes: about.size,
			usedMs: about.mtimeMs,
			touchedMs: Math.max(about.mtimeMs, about.ctimeMs)
		});
	}
	return files;
}
/** Removes what runs that were killed left. */
async function sweep(folder) {
	for (const { path, touchedMs } of await filesOf(folder, LEFT)) if (Date.now() - touchedMs > LEFT_MS) await rm(path, { force: true });
}
/** Marks a copy as used now, under any of its names. */
async function mark(path) {
	const now = /* @__PURE__ */ new Date();
	await utimes(path, now, now);
}
/** Resolves once this run alone may make the copy, and rejects where another one is at it for longer than `WAIT_MS`. */
async function making(path, what) {
	const end = performance.now() + WAIT_MS;
	let told = false;
	for (;;) {
		await using held = new AsyncDisposableStack();
		const file = await open(path, "a", 384);
		held.defer(async () => await file.close());
		const mine = async (withinMs) => await lock(file.fd, "the making of a kept copy", withinMs).catch(async (error) => {
			await rm(path, { force: true });
			throw error;
		});
		if (!await mine(0)) {
			if (!told) process.stderr.write(`Waiting for another run that builds ${what}\n`);
			told = true;
			if (!await mine(Math.max(0, end - performance.now()))) throw new Error(`another run is building it for over ${WAIT_MS / 6e4} minutes`);
		}
		if ((await unlessGone(async () => await stat(path), void 0))?.ino !== (await file.stat()).ino) continue;
		held.defer(async () => await rm(path, { force: true }));
		await mark(path);
		const taken = held.move();
		return { [Symbol.asyncDispose]: async () => await taken.disposeAsync() };
	}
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
/**
* Removes every copy no run took for `UNUSED_MS`, and every one from the first
* that no longer fits, counted from the last used. That one stays whatever its
* size, or it would be built at every run.
*/
async function removeOldest(folder) {
	const [last, ...others] = (await filesOf(folder, COPY)).toSorted((a, b) => b.usedMs - a.usedMs);
	let bytes = last?.bytes ?? 0;
	for (const copy of others) {
		bytes += copy.bytes;
		if (Date.now() - copy.usedMs > UNUSED_MS || bytes > MOST_BYTES) await rm(copy.path, { force: true });
	}
}
/**
* Answers the copy `name` names, made by `make` where the folder has none.
* `make` fills the empty file it is handed. Rejects with `CannotKeep` where the
* folder is at fault, and with `make`'s own error where that fails.
*/
async function heldCopy({ folder: given, what, name: named }, make) {
	const folder = resolve(given);
	const name = await named();
	const copy = join(folder, `${name}.copy`);
	const own = join(folder, `${name}.${randomBytes(8).toString("hex")}.run`);
	await keeping(async () => await mkdir(folder, {
		recursive: true,
		mode: 448
	}));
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
		await using _ = await keeping(async () => await making(join(folder, `${name}.making`), what));
		if (!await keeping(take)) {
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
			if (await named() === name) await keeping(async () => {
				await keep(own, copy);
				await removeOldest(folder);
			});
			else {
				process.stderr.write(`Not keeping ${what}: what it is built from changed meanwhile\n`);
				kept = void 0;
			}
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
const PACKING = "tar, and zstd where the image has it";
/** Runs in the server's place: fills the data folder `$1` and becomes the entrypoint, which finds a server's data there. */
const UNPACK = `
if command -v zstd >/dev/null; then
  zstd -dqc ${PACKED} > "$1/${UNPACKED}" && tar -xpf "$1/${UNPACKED}" -C "$1" && rm "$1/${UNPACKED}"
else
  tar -xpf ${PACKED} -C "$1"
fi && shift && exec "$@"`;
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
* Starts one container and answers its name, its socket and the run's own folder
* once `ready` has resolved. The container ends when it is disposed or when this
* process ends, however it ends. Rejects, with the container's last output and
* nothing left behind, where it ends or the deadline passes before it is ready.
*/
async function startRunContainer(input) {
	const { prepared, ...own } = input;
	const container = await resolved(own);
	return prepared === void 0 ? await started(container) : await startedPrepared(container, prepared);
}
export { startRunContainer };
