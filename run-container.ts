/**
 * One container that ends with the process that started it, on a server of its
 * own or on data that is built once. How a container lives and ends is
 * `container.ts`, and how its data is built, kept and found is
 * `prepared-data.ts`.
 */
import { type ContainerInput, resolved, type RunContainer, started } from "./container.ts";
import { type PreparedData, startedPrepared } from "./prepared-data.ts";

export type { PreparedData, RunContainer };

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
export async function startRunContainer(input: RunContainerInput): Promise<RunContainer> {
  const { prepared, ...own } = input;
  const container = await resolved(own);
  return prepared === undefined
    ? await started(container)
    : await startedPrepared(container, prepared);
}
