/** The two walks over run-time imports: which files stand in a circle, and what a file reaches. */

import { must } from "../narrowing.ts";

export type Links = ReadonlyMap<string, readonly string[]>;

/** The items under the key each gives itself. */
export function grouped<T, V = T>(
  items: Iterable<T>,
  key: (item: T) => string,
  value: (item: T) => V,
): Map<string, V[]> {
  const groups = new Map<string, V[]>();
  for (const item of items) {
    const known = groups.get(key(item));
    if (known === undefined) groups.set(key(item), [value(item)]);
    else known.push(value(item));
  }
  return groups;
}

/** The circle each node stands in, by a number two nodes share when each reaches the other. A node in no circle has none. */
export function circles(links: Links): Map<string, number> {
  const order = new Map<string, number>();
  const lowest = new Map<string, number>();
  const open: string[] = [];
  const isOpen = new Set<string>();
  const found = new Map<string, number>();
  let circle = 0;
  const enter = (node: string): { node: string; next: number } => {
    order.set(node, order.size);
    lowest.set(node, order.size - 1);
    open.push(node);
    isOpen.add(node);
    return { node, next: 0 };
  };
  const lower = (node: string, to: number | undefined): void => {
    lowest.set(node, Math.min(must(lowest.get(node)), must(to)));
  };
  // Tarjan's walk with its own stack, since a chain of imports may be longer than the engine's.
  for (const start of links.keys()) {
    if (order.has(start)) continue;
    const path = [enter(start)];
    for (let at = path.at(-1); at !== undefined; at = path.at(-1)) {
      const to = links.get(at.node)?.[at.next];
      at.next += 1;
      if (to !== undefined) {
        if (!order.has(to)) path.push(enter(to));
        else if (isOpen.has(to)) lower(at.node, order.get(to));
        continue;
      }
      path.pop();
      const above = path.at(-1);
      if (above !== undefined) lower(above.node, lowest.get(at.node));
      if (lowest.get(at.node) !== order.get(at.node)) continue;
      const members = open.splice(open.lastIndexOf(at.node));
      for (const member of members) {
        isOpen.delete(member);
        if (members.length > 1 || links.get(member)?.includes(member) === true) {
          found.set(member, circle);
        }
      }
      circle += 1;
    }
  }
  return found;
}

/** The nodes from which one of `targets` can be reached, the targets themselves among them. */
export function reaching(links: Links, targets: Iterable<string>): Set<string> {
  const back = grouped(
    [...links].flatMap(([from, tos]) => tos.map((to) => ({ from, to }))),
    ({ to }) => to,
    ({ from }) => from,
  );
  const found = new Set(targets);
  for (const node of found) for (const from of back.get(node) ?? []) found.add(from);
  return found;
}

/** The shortest chain from `start` to each node of `targets` it reaches, both ends included; `within` holds every node that reaches one. */
export function chains(
  links: Links,
  start: string,
  targets: ReadonlySet<string>,
  within: ReadonlySet<string>,
): string[][] {
  if (!within.has(start)) return [];
  const from = new Map<string, string | undefined>([[start, undefined]]);
  const found: string[][] = [];
  for (const node of from.keys()) {
    if (node !== start && targets.has(node)) {
      const chain: string[] = [];
      for (let at: string | undefined = node; at !== undefined; at = from.get(at)) chain.push(at);
      found.push(chain.toReversed());
    }
    for (const to of links.get(node) ?? []) {
      if (within.has(to) && !from.has(to)) from.set(to, node);
    }
  }
  return found;
}
