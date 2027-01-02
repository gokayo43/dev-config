import {
  type ConfigObject,
  isList,
  type Problem,
  REASON,
  record,
  repoFiles,
  split,
} from "../_lib/gate.ts";

const MIGRATE = "migrate";
/** What claude-shared's `live` reads in a repository that it puts live. */
const LIVE = "live.json";
const OPT_OUT = "x-no-healthcheck";
const HOST_NETWORK_OPT_OUT = "x-host-network";

/**
 * What counts as a test file, which is the test suffixes of `oxlint.base.json`'s
 * own test override — the one definition the fleet already lints by. That
 * override also names the test-support files (`*.test-harness.*`,
 * `*.fixture.*`), which are test code and assert nothing, so a waiver cannot
 * point at one. `tests/compose-lint.test.ts` holds the base's list equal to
 * this one plus those two names, so this is a copy that cannot drift rather
 * than a second opinion.
 */
export const TEST_FILES = ["**/*.test.ts", "**/*.test.tsx", "**/*.spec.ts", "**/*.spec.tsx"];

/**
 * The same set with the leading globstar dropped, which is how both readers here
 * want it. A git pathspec's `*` already crosses "/", so these reach any depth,
 * while the globstar prefix would demand a directory and miss a test at the
 * root. `Bun.Glob`'s `*` does not cross "/", which is why the match below is
 * against a basename.
 */
const TEST_NAMES = TEST_FILES.map((glob) => glob.replace("**/", ""));

function looksLikeATest(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return TEST_NAMES.some((glob) => new Bun.Glob(glob).match(name));
}

/**
 * The healthcheck waiver: a path to the test that asserts the service can never
 * answer one, and the house ` -- reason` after it, the way every allowlist entry
 * here carries prose beside its subject.
 *
 * A path, not prose. What the key waives is a claim about a service's runtime,
 * and a lint cannot check a runtime — but it can insist the claim belongs to
 * something that can. Prose alone passes whatever anybody types, a false claim
 * about how the runtime fails included. Naming the test moves the claim
 * somewhere a run either agrees with or does not.
 *
 * `./x.test.ts` and `x.test.ts` are one path. git lists the second spelling and
 * only the second, so the leading `./` is dropped before the path is looked up.
 */
interface Waiver {
  readonly path: string;
  /** Whether it also says why, which is the price every other hatch here pays. */
  readonly reasoned: boolean;
}

function waivedBy(service: ConfigObject): Waiver | undefined {
  const value = service[OPT_OUT];
  if (typeof value !== "string") return undefined;
  const { subject, reason } = split(value);
  const path = subject.replace(/^\.\//, "");
  return path === "" ? undefined : { path, reasoned: reason !== "" };
}

function checkHealthcheck(
  name: string,
  service: ConfigObject,
  file: string,
  tests: ReadonlySet<string>,
): Problem[] {
  if (service["healthcheck"] !== undefined) return [];
  const waiver = waivedBy(service);
  if (waiver === undefined) {
    return [
      {
        file,
        message: `${name} has no healthcheck — add one, or waive it with ${OPT_OUT}: "<path to the test asserting it can never answer one>${REASON}<why>"`,
      },
    ];
  }
  // Shape before reason before listing, so one mistake earns one diagnostic:
  // prose in this key is not a reasonless path, it is the wrong kind of value.
  if (!looksLikeATest(waiver.path)) {
    return [
      {
        file,
        message: `${name}'s ${OPT_OUT} names ${waiver.path}, which is not a test — the waiver points at the test that asserts this service can never answer a healthcheck, as a ${TEST_NAMES.join(" / ")} path from the repository root`,
      },
    ];
  }
  if (!waiver.reasoned) {
    return [
      {
        file,
        message: `${name}'s ${OPT_OUT} names ${waiver.path} without saying why — write '${waiver.path}${REASON}<reason>', the same price a lint directive pays: the test says the service cannot answer a probe, and the reason says why that is the design`,
      },
    ];
  }
  if (tests.has(waiver.path)) return [];
  return [
    {
      file,
      message: `${name}'s ${OPT_OUT} names ${waiver.path}, which git does not list in this repo — write that test and commit it, then point the waiver at it; a path outside the repo or one .gitignore covers is not a claim anybody can check`,
    },
  ];
}

function checkMemoryCap(name: string, service: ConfigObject, file: string): Problem[] {
  if (service["mem_limit"] !== undefined) return [];
  return [
    {
      file,
      message: `${name} has no mem_limit — unrelated stacks share this box, and without caps the OOM killer picks its victim by score rather than by who caused the spike`,
    },
  ];
}

function checkPorts(name: string, service: ConfigObject, file: string): Problem[] {
  const ports = service["ports"];
  if (!isList(ports)) return [];
  return ports
    .filter((port) =>
      typeof port === "string"
        ? !port.startsWith("127.0.0.1:")
        : record(port)["host_ip"] !== "127.0.0.1",
    )
    .map((port) => ({
      file,
      message: `${name} publishes ${JSON.stringify(port)} on every interface — nginx is the only thing that reaches these, so bind 127.0.0.1`,
    }));
}

/**
 * Compose drops a host-networked service's `ports` key without a word, so every
 * listener it opens is on every interface and the loopback rule above has
 * nothing left to check.
 */
function checkNetworkMode(name: string, service: ConfigObject, file: string): Problem[] {
  if (service["network_mode"] !== "host") return [];
  const reason = service[HOST_NETWORK_OPT_OUT];
  if (typeof reason === "string" && reason.trim() !== "") return [];
  return [
    {
      file,
      message: `${name} runs with network_mode: host — compose ignores its ports and it listens on every interface. Publish through the loopback instead, or ${HOST_NETWORK_OPT_OUT}: "<why this service has to share the host's stack>"`,
    },
  ];
}

function checkMigrationOrder(name: string, service: ConfigObject, file: string): Problem[] {
  if (name === MIGRATE || service["build"] === undefined) return [];
  const condition = record(record(service["depends_on"])[MIGRATE])["condition"];
  if (condition === "service_completed_successfully") return [];
  return [
    {
      file,
      message: `${name} must depend_on ${MIGRATE} with condition: service_completed_successfully — a failed migration has to keep the old container running rather than start a new one against a schema it does not match`,
    },
  ];
}

function checkMigrateService(services: ConfigObject, file: string): Problem[] {
  const migrate = services[MIGRATE];
  if (migrate === undefined) {
    return [
      {
        file,
        message: `there is no ${MIGRATE} service — migrations run as a one-shot container before anything serves`,
      },
    ];
  }
  if (record(migrate)["restart"] === "no") return [];
  return [
    {
      file,
      message: `${MIGRATE} must carry restart: "no" — a restart policy turns a failed migration into a crash loop`,
    },
  ];
}

function checkNoMigrateService(services: ConfigObject, file: string): Problem[] {
  if (services[MIGRATE] === undefined) return [];
  return [
    {
      file,
      message: `there is a ${MIGRATE} service, and ${LIVE} names a database, so \`live\` applies the migrations after a back-up and a try on a copy — a second way in does neither, so take the service out`,
    },
  ];
}

/** Whether `live` applies the migrations, which it does where `live.json` names a database. */
async function liveMigrates(root: string): Promise<boolean> {
  const live = Bun.file(`${root}/${LIVE}`);
  return (await live.exists()) && record(await live.json())["database"] !== undefined;
}

/**
 * `root` is the repository the compose file sits in. Read out of it are
 * `live.json`, which says who applies the migrations, and the set of test files:
 * a healthcheck waiver names one, and that name is the whole of what makes the
 * waiver a claim rather than a sentence.
 *
 * Listed once, up front, through git rather than by asking the filesystem
 * whether each named path exists. `Bun.file(...).exists()` answered yes to
 * README.md, to .gitignore, to a file .gitignore covers, to something under
 * node_modules and to `../../../etc/hostname` — none of which is a test in this
 * repo, which is what the key claims to name. git's listing is the claim
 * itself: tracked or newly written, never ignored, never outside the tree, and
 * a name never reaches git as a pathspec where it could escape.
 */
export async function composeLint(root: string, file: string, text: string): Promise<Problem[]> {
  const services = record(record(Bun.YAML.parse(text))["services"]);
  if (Object.keys(services).length === 0) {
    return [{ file, message: "the compose file declares no services" }];
  }

  const tests = new Set(await repoFiles(root, TEST_NAMES));
  const byLive = await liveMigrates(root);

  return [
    ...(byLive ? checkNoMigrateService(services, file) : checkMigrateService(services, file)),
    ...Object.entries(services).flatMap(([name, value]) => {
      const service = record(value);
      return [
        ...checkHealthcheck(name, service, file, tests),
        ...checkMemoryCap(name, service, file),
        ...checkPorts(name, service, file),
        ...checkNetworkMode(name, service, file),
        ...(byLive ? [] : checkMigrationOrder(name, service, file)),
      ];
    }),
  ];
}
