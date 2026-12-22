/** A text, or the path of a file or a folder on this machine whose content counts and whose place does not. */
type Source = string | {
  readonly path: string;
};
/** Data that is built once on a machine and kept for every later run with the same inputs. */
export interface PreparedData {
  /** The container path of the server's data folder, one of the paths of `tmpfs`. */
  readonly data: string;
  /**
   * What `build` reads that the container's own inputs do not say: a text, or
   * the path on this machine of a file or a folder, whose content counts. One
   * that is forgotten here gives a later run a copy of something else.
   */
  readonly from: readonly Source[];
  /** Where the copies are kept on this machine, made where it is missing; the checkouts of one user share it. */
  readonly folder: string;
  /** Handed the socket of a fresh server that is ready; resolves once it holds the state to keep. */
  readonly build: (socket: string) => Promise<void>;
}
export interface RunContainerInput {
  readonly image: string;
  /**
   * The path inside the container where the server makes its socket, which
   * `command` tells the server: `--socket=/run/sockets/db.sock`. Its folder is
   * mounted from this machine, so it holds nothing the image needs.
   */
  readonly socket: string;
  /** An existing folder on this machine that is the caller's own; a run that is killed leaves empty folders in it. */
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
  /** The data to start from, built where no earlier run on this machine has. */
  readonly prepared?: PreparedData;
  /**
   * How long the container may take to be ready, a pull of its image not
   * counted. A run that builds `prepared` has as long again for the build, and
   * again for the server to stop and its data to be packed.
   */
  readonly deadlineMs?: number;
}
export interface RunContainer extends AsyncDisposable {
  /** The container's name, for `docker exec` and its like. */
  readonly name: string;
  /** The path of the server's socket on this machine. */
  readonly socket: string;
}
/**
 * Starts one container and answers its name and its socket once `ready` has
 * resolved. The container ends when it is disposed or when this process ends,
 * however it ends. Rejects, with the container's last output and nothing left
 * behind, where it ends or the deadline passes before it is ready.
 */
export declare function startRunContainer(input: RunContainerInput): Promise<RunContainer>;
export {};