// Sets up the experiment:
//   1. adds the log-only hook to the user-level Claude Code settings
//      (after backing them up once), and
//   2. creates the scratch project with project-level `http` hooks pointing at
//      the Hold server.
//
//   node experiment/install.mjs [--scratch <dir>]
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { addLoggingHook, LOGGED_EVENTS } from "./lib/settings.mjs";
import { SECRET_HEADER } from "./lib/hold.mjs";
import {
  userSettingsPath,
  settingsBackupPath,
  logDir,
  logEventScript,
  defaultScratchDir,
  experimentDir,
  HOLD_SERVER_PORT,
  DEFAULT_HOLD_SECONDS,
  DEFAULT_QUESTION_HOLD_SECONDS,
  HOOK_TIMEOUT_MARGIN_SECONDS,
} from "./paths.mjs";

const { values } = parseArgs({ options: { scratch: { type: "string", default: defaultScratchDir } } });

// 1. User-level logging hook.
const existing = fs.existsSync(userSettingsPath) ? fs.readFileSync(userSettingsPath, "utf8") : "{}";
if (!fs.existsSync(settingsBackupPath)) fs.writeFileSync(settingsBackupPath, existing);
const updated = addLoggingHook(JSON.parse(existing), { script: logEventScript.replaceAll("\\", "/") });
fs.writeFileSync(userSettingsPath, JSON.stringify(updated, null, 2) + "\n");
fs.mkdirSync(logDir, { recursive: true });
console.log(`Added the log-only hook to ${userSettingsPath} (backup: ${settingsBackupPath}).`);

// 2. Scratch project.
const HOOK_TIMEOUT_SECONDS = {
  PermissionRequest: DEFAULT_HOLD_SECONDS + HOOK_TIMEOUT_MARGIN_SECONDS,
  PreToolUse: DEFAULT_QUESTION_HOLD_SECONDS + HOOK_TIMEOUT_MARGIN_SECONDS,
};
const REPORTING_HOOK_TIMEOUT_SECONDS = 10;

function scratchSettings() {
  const hooks = {};
  for (const event of LOGGED_EVENTS) {
    hooks[event] = [
      {
        hooks: [
          {
            type: "http",
            url: `http://127.0.0.1:${HOLD_SERVER_PORT}/hooks/${event}`,
            timeout: HOOK_TIMEOUT_SECONDS[event] ?? REPORTING_HOOK_TIMEOUT_SECONDS,
            headers: { [SECRET_HEADER]: "$AGENT_MONITOR_SECRET" },
            allowedEnvVars: ["AGENT_MONITOR_SECRET"],
          },
        ],
      },
    ];
  }
  return { permissions: { defaultMode: "default" }, hooks };
}

const scratch = path.resolve(values.scratch);
if (fs.existsSync(scratch)) {
  console.log(`Scratch project ${scratch} already exists; left as is.`);
} else {
  fs.mkdirSync(path.join(scratch, ".claude"), { recursive: true });
  fs.writeFileSync(
    path.join(scratch, ".claude", "settings.json"),
    JSON.stringify(scratchSettings(), null, 2) + "\n",
  );
  fs.copyFileSync(path.join(experimentDir, "scratch-README.md"), path.join(scratch, "README.md"));
  console.log(`Created the scratch project at ${scratch}.`);
}

console.log("\nNext: follow experiment/README.md.");
