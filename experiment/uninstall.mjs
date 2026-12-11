// Tears the experiment down. Always removes the log-only hook from the
// user-level settings. Run make-fixtures.mjs first: the logs are only deleted
// when asked.
//
//   node experiment/uninstall.mjs [--delete-logs] [--delete-scratch [--scratch <dir>]]
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { removeLoggingHook } from "./lib/settings.mjs";
import { userSettingsPath, settingsBackupPath, logDir, defaultScratchDir } from "./paths.mjs";

const { values } = parseArgs({
  options: {
    "delete-logs": { type: "boolean", default: false },
    "delete-scratch": { type: "boolean", default: false },
    scratch: { type: "string", default: defaultScratchDir },
  },
});

if (fs.existsSync(userSettingsPath)) {
  const settings = JSON.parse(fs.readFileSync(userSettingsPath, "utf8"));
  fs.writeFileSync(userSettingsPath, JSON.stringify(removeLoggingHook(settings), null, 2) + "\n");
  console.log(`Removed the log-only hook from ${userSettingsPath}.`);
}
if (fs.existsSync(settingsBackupPath)) {
  fs.rmSync(settingsBackupPath);
  console.log(`Deleted the settings backup ${settingsBackupPath}.`);
}

if (values["delete-logs"]) {
  fs.rmSync(logDir, { recursive: true, force: true });
  console.log(`Deleted the experiment logs in ${logDir}.`);
} else {
  console.log(`Kept the experiment logs in ${logDir}. Re-run with --delete-logs once fixtures are made.`);
}

if (values["delete-scratch"]) {
  const scratch = path.resolve(values.scratch);
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`Deleted the scratch project ${scratch}.`);
}
