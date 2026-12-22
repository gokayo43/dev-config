/**
 * One container that ends with the process that started it, on a server of its
 * own or on data that is built once. How a container lives and ends is
 * `container.ts`, and how its data is built, kept and found is
 * `prepared-data.ts`.
 */
import "node:stream";
interface ContainerInput {
  readonly image: string;
  /**
   * The path inside the container where the server makes its socket, which
   * `command` tells the server: `--socket=/run/sockets/db.sock`. Its folder is
   * mounted from this machine, so it holds nothing the image needs.
   */
  readonly socket: string;
  /**
   * An existing folder on this machine that is the caller's own. The disk under
   * it holds the container's output, in a file without a name, so a run that is
   * killed leaves nothing in it.
   */
  readonly scratch: string;
  /** The arguments after the image's own entrypoint; the image's own where absent. */
  readonly command?: readonly string[];
  /** Reaches the container through docker's own environment, so no value is on a command line. */
  readonly env?: Readonly<Record<string, string>>;
  /** Container path to size, such as `{ "/var/lib/mysql": "1g" }`. */
  readonly tmpfs?: Readonly<Record<string, string>>;
  /** Container path to the path on this machine that is bind-mounted there, read-only. */
  readonly files?: Readonly<Record<string, string>>;
  /**
   * Handed the socket's path on this machine. Resolves once the server answers
   * and rejects while it does not yet. Give each attempt a timeout of its own.
   */
  readonly ready: (socket: string) => Promise<void>;
  /**
   * How long the container may take to be ready, a pull of its image not
   * counted. A run that builds prepared data has as long again for the build,
   * and again for the server to stop and its data to be packed.
   */
  readonly deadlineMs?: number;
}
interface RunContainer extends AsyncDisposable {
  /** The container's name, for `docker exec` and its like. */
  readonly name: string;
  /** The path of the server's socket on this machine. */
  readonly socket: string;
  /** This run's own folder on this machine, which `socket` stands under and no other run's does. */
  readonly folder: string;
}
/** A text, or the path of a file or a folder on this machine, whose content and mode count and whose place does not. */
type Source = {
  readonly text: string;
} | {
  readonly path: string;
};
/** Data that is built once on a machine and kept for every later run with the same inputs. */
interface PreparedData {
  /** The container path of the server's data folder, one of the paths of `tmpfs`. */
  readonly data: string;
  /**
   * What `build` reads that the container's own inputs do not say. One that is
   * forgotten here gives a later run a copy of something else.
   */
  readonly from: readonly Source[];
  /** Where the copies are kept on this machine, made where it is missing; the checkouts of one user share it. */
  readonly folder: string;
  /** Handed the socket of a fresh server that is ready; resolves once it holds the state to keep. */
  readonly build: (socket: string) => Promise<void>;
}
export interface RunContainerInput extends ContainerInput {
  /** The data to start from, built where no earlier run on this machine has. */
  readonly prepared?: PreparedData;
}
/**
 * Starts one container and answers its name, its socket and the run's own folder
 * once `ready` has resolved. The container ends when it is disposed or when this
 * process ends, however it ends. Rejects, with the container's last output and
 * nothing left behind, where it ends or the deadline passes before it is ready.
 */
export declare function startRunContainer(input: RunContainerInput): Promise<RunContainer>;
export type { PreparedData, RunContainer };