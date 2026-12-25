import { entry, report, required } from "../.github/actions/_lib/gate.ts";
import { belowFloor, floorIn, shardsIn, testFiles, unrun } from "./shards.ts";

await entry(async () => {
  const shards = await shardsIn(
    required("SHARDS", "it names the folder the halves' reports lie in"),
  );

  report([
    ...unrun(await testFiles("."), shards),
    ...belowFloor(shards, floorIn(await Bun.file("bunfig.toml").text())),
  ]);
});
