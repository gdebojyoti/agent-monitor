// The overlay's settings file. Settings that the hooks also need (the secret and the port) are
// environment variables instead, read by config.ts, since the hooks can't see this file.
import { readFileSync } from "node:fs";

export const DEFAULT_HOTKEY = "Ctrl+Alt+A";

export interface OverlaySettings {
  /** The global hotkey that shows and hides the overlay, as an Electron accelerator. */
  hotkey: string;
}

export type SettingsResult = { ok: true; settings: OverlaySettings } | { ok: false; problem: string };

/** The settings in the file, or the defaults when there's no file. */
export function readSettings(file: string): SettingsResult {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, settings: { hotkey: DEFAULT_HOTKEY } };
    return { ok: false, problem: `Couldn't read ${file}: ${String(error)}` };
  }
  let parsed: unknown;
  try {
    // Windows PowerShell 5.1 and some editors start the file with a byte order mark.
    parsed = JSON.parse(text.replace(/^﻿/, ""));
  } catch (error) {
    return { ok: false, problem: `${file} isn't valid JSON: ${(error as Error).message}` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, problem: `${file} must hold a JSON object, such as { "hotkey": "${DEFAULT_HOTKEY}" }.` };
  }
  const unknown = Object.keys(parsed).find((key) => key !== "hotkey");
  if (unknown !== undefined) {
    return {
      ok: false,
      problem:
        `Unknown setting "${unknown}" in ${file}. The only setting there is "hotkey". The port and the ` +
        "secret are the environment variables AGENT_MONITOR_PORT and AGENT_MONITOR_SECRET (see the README).",
    };
  }
  if (!("hotkey" in parsed)) return { ok: true, settings: { hotkey: DEFAULT_HOTKEY } };
  const { hotkey } = parsed;
  if (typeof hotkey !== "string" || !hotkey.trim()) {
    return {
      ok: false,
      problem: `"hotkey" in ${file} must be a key combination in quotes, such as "${DEFAULT_HOTKEY}".`,
    };
  }
  return { ok: true, settings: { hotkey: hotkey.trim() } };
}
