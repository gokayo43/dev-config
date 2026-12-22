/** The `docker` command line, as every module here runs it. */

/** Docker could not be reached at all, which a caller may tell apart from a Docker call that failed. */
export class DockerUnreachable extends Error {
  constructor(why: string) {
    super(`Docker cannot be reached: ${why}`);
    this.name = "DockerUnreachable";
  }
}

export interface DockerAnswer {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs one docker command to its end, whatever its status; `program` is what reaches Docker for this user. */
export async function dockerAnswer(
  args: readonly string[],
  program: readonly string[] = ["docker"],
): Promise<DockerAnswer> {
  const child = Bun.spawn([...program, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout: stdout.trim(), stderr: stderr.trim() };
}

/** What a docker command printed; rejects with what it said where it fails. */
export async function docker(
  args: readonly string[],
  program?: readonly string[],
): Promise<string> {
  const { code, stdout, stderr } = await dockerAnswer(args, program);
  if (code !== 0) {
    throw new Error(
      `\`docker ${args[0]}\` exited ${code}: ${[stderr, stdout].find((said) => said !== "") ?? "(no output)"}`,
    );
  }
  return stdout;
}

/** What `docker image inspect` answers in `format`, the image pulled first where this machine does not have it. */
export async function inspectedImage(image: string, format: string): Promise<string> {
  const inspect = ["image", "inspect", "--format", format, image];
  const held = await dockerAnswer(inspect);
  if (held.code === 0) return held.stdout;
  process.stderr.write(`Pulling ${image}, which this machine does not have yet\n`);
  await docker(["pull", "--quiet", image]);
  return await docker(inspect);
}
