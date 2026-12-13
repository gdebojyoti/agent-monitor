// The overlay's environment variables. The same AGENT_MONITOR_SECRET
// must be visible to VS Code, so the hooks can send it (see README). The
// settings only the overlay needs are in its settings file (settings.ts).

export const DEFAULT_PORT = 47820;

export interface OverlayConfig {
  port: number;
  secret: string;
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

  return { ok: true, config: { port, secret, debug: env.AGENT_MONITOR_DEBUG === "1" } };
}
