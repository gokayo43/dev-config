// oxlint-disable no-console -- stdout is the protocol: GitHub reads ::notice and ::warning lines off it
import { randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";

import { commanded, entry, inputs, required } from "../_lib/gate.ts";
import {
  clearTested,
  type Job,
  keptNotice,
  nameTested,
  sendTested,
  TIMEOUT_MS,
} from "./tested-image.ts";

const ofGitHub = (name: string) => required(name, "GitHub sets it for every step");
const warn = (title: string, what: string) => {
  console.log(`::warning title=${title}::${commanded(what)}`);
};

await entry(async () => {
  const { step, image, token, ...read } = inputs(
    "step",
    "image",
    "token",
    "tree",
    "digest",
    "folder",
    "against",
    "check",
    "builder",
    "job",
    "wait",
  );
  const [host = "", ...name] = image.split("/");
  if (name.length !== 2) throw new Error("image is <registry>/<owner>/<name>, without a tag");
  const job: Job = {
    api: ofGitHub("GITHUB_API_URL"),
    registry: `https://${host}`,
    repository: ofGitHub("GITHUB_REPOSITORY"),
    image: name.join("/"),
    actor: ofGitHub("GITHUB_ACTOR"),
    token,
    key: token,
  };
  if (step === "keep") {
    const { tree, folder, against } = read;
    if (tree === "" || (folder === "") === (read.digest === ""))
      throw new Error("keep wants a tree, and either a folder or a digest");
    const digest = folder === "" ? read.digest : await sendTested(job, folder, tree);
    console.log(keptNotice(tree, digest, against));
  } else if (step === "name") {
    const waitMs = Number(read.wait) * 1000;
    if (read.check === "" || !Number.isFinite(waitMs))
      throw new Error("name wants the file of the check, and a wait in seconds");
    const limits = { waitMs, everyMs: 3000, until: Number.POSITIVE_INFINITY, writeMs: TIMEOUT_MS };
    const asked = { ...read, ...limits };
    const naming = await nameTested(job, asked, ofGitHub("GITHUB_SHA"));
    const answer = async (lines: string) => {
      await appendFile(ofGitHub("GITHUB_OUTPUT"), lines);
    };
    if (naming.named) {
      await answer("named=true\n");
      if (naming.warning !== undefined) warn("Named", naming.warning);
    } else if ("refused" in naming) {
      /* The words come out of a landing's own code, so no mark they can hold ends them. */
      const mark = randomUUID();
      await answer(`refused=true\nwhy<<${mark}\n${naming.refused}\n${mark}\n`);
    } else {
      warn("Built again after the merge", naming.why);
    }
  } else if (step === "clear") {
    console.log(`deleted ${await clearTested(job, Date.now())} tested images of over a day ago`);
  } else {
    throw new Error(`step is keep, name or clear, not ${step}`);
  }
});
