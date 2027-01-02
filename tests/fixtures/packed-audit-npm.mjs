// Preloaded only in the isolated Node child running the real CI script.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

childProcess.spawnSync = (command, args, options) => {
  assert.equal(command, "npm");
  assert.deepEqual(args, ["audit", "--omit=dev", "--json"]);
  assert.equal(options.cwd, process.cwd());
  return JSON.parse(process.env.AUDIT_FIXTURE);
};
syncBuiltinESMExports();
