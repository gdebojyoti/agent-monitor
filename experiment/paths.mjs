// Where the experiment reads and writes. Everything it records lives in the
// user's Claude config directory, outside any repo.
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const experimentDir = path.dirname(fileURLToPath(import.meta.url));
export const repoDir = path.dirname(experimentDir);

export const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
export const userSettingsPath = path.join(claudeConfigDir, "settings.json");
export const settingsBackupPath = `${userSettingsPath}.bak-agent-monitor-experiment`;

export const logDir = path.join(claudeConfigDir, "agent-monitor-experiment");
export const eventsLogPath = path.join(logDir, "events.jsonl");
export const holdServerLogPath = path.join(logDir, "hold-server.jsonl");

export const logEventScript = path.join(experimentDir, "log-event.mjs");
export const defaultScratchDir = path.join(path.dirname(repoDir), "agent-monitor-scratch");
export const fixturesDir = path.join(repoDir, "test", "fixtures", "hooks");

export const HOLD_SERVER_PORT = 47821;

// The spec's default Hold lengths. Scratch hook timeouts are these + 10s (ADR 0002).
export const DEFAULT_HOLD_SECONDS = 20;
export const DEFAULT_QUESTION_HOLD_SECONDS = 40;
export const HOOK_TIMEOUT_MARGIN_SECONDS = 10;
