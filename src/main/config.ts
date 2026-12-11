// The overlay's settings, read from the environment. The same AGENT_MONITOR_SECRET
// must be visible to VS Code, so the hooks can send it (see README).

import { DEFAULT_PERMISSION_HOLD_SECONDS } from "./core/overlay-core";

export const DEFAULT_PORT = 47820;

/** The longest Hold accepted. A longer one is more likely a typo than a wish. */
const MAX_HOLD_SECONDS = 3600;

export interface OverlayConfig {
  port: number;
  secret: string;
  /** AGENT_MONITOR_HOLD_SECONDS: how long a permission prompt is Held before it Falls through. */
  permissionHoldSeconds: number;
  /** AGENT_MONITOR_DEBUG=1: print each event the overlay receives to its terminal. */
  debug: boolean;
}

export type ConfigResult = { ok: true; config: OverlayConfig } | { ok: false; problem: string };

export function readConfig(env: NodeJS.ProcessEnv = process.env): ConfigResult {
  const secret = env.AGENT_MONITOR_SECRET ?? "";
  if (!secret.trim()) {
    return {
      ok: false,
      problem:
        "AGENT_MONITOR_SECRET isn't set. Set it as a user environment variable (see the README), " +
        "then restart VS Code and Agent Monitor.",
    };
  }

  const rawPort = env.AGENT_MONITOR_PORT?.trim();
  const port = rawPort ? Number(rawPort) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, problem: `AGENT_MONITOR_PORT must be a port number from 1 to 65535, not "${rawPort}".` };
  }

  const rawHold = env.AGENT_MONITOR_HOLD_SECONDS?.trim();
  const permissionHoldSeconds = rawHold ? Number(rawHold) : DEFAULT_PERMISSION_HOLD_SECONDS;
  if (!Number.isInteger(permissionHoldSeconds) || permissionHoldSeconds < 1 || permissionHoldSeconds > MAX_HOLD_SECONDS) {
    return {
      ok: false,
      problem: `AGENT_MONITOR_HOLD_SECONDS must be a whole number of seconds from 1 to ${MAX_HOLD_SECONDS}, not "${rawHold}".`,
    };
  }

  return { ok: true, config: { port, secret, permissionHoldSeconds, debug: env.AGENT_MONITOR_DEBUG === "1" } };
}
