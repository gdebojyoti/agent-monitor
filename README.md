# Agent Monitor

A small always-on-top overlay for Windows 11 that shows one **Buddy** per running Claude Code **Session**, in the top-right corner of the primary monitor. Each Buddy shows whether its Session is **Working**, **Idle** or **Ended**. Terms are defined in [GLOSSARY.md](GLOSSARY.md). The full spec is issue #1, and the original brief is in [docs/project-brief.md](docs/project-brief.md).

The overlay learns about Sessions from Claude Code hooks, which post each event to a local server inside the overlay. Nothing about your Sessions is written to disk: restarting the overlay starts with no Buddies, and a Session already running gets its Buddy back as soon as it does anything.

## Requirements

- Windows 11 and Node 24.
- The Claude Code extension for VS Code.

## Setup

### 1. Choose a shared secret

The overlay only accepts requests that carry a shared secret, so other programs on your machine can't feed it fake Sessions. Set it once as a **user** environment variable, so that both VS Code and the overlay can read it. In PowerShell:

```powershell
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Environment]::SetEnvironmentVariable("AGENT_MONITOR_SECRET", [Convert]::ToBase64String($bytes), "User")
```

Then **quit and restart VS Code** completely (all windows), and open a new terminal. Programs only read environment variables when they start.

### 2. Optional: change the port

The overlay listens on `127.0.0.1:47820`, and only on loopback. To use another port, set `AGENT_MONITOR_PORT` in the same way, and change `47820` to that port in every URL in the hook settings below. Claude Code doesn't fill in environment variables in hook URLs, so the port has to be written into them.

### 3. Add the hooks to your user-level Claude Code settings

Open `%USERPROFILE%\.claude\settings.json` and merge this `hooks` block into it, keeping any hooks you already have. User-level settings apply to every project. The overlay never edits this file for you.

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47820/hooks/SessionStart",
            "timeout": 10,
            "headers": { "x-agent-monitor-secret": "$AGENT_MONITOR_SECRET" },
            "allowedEnvVars": ["AGENT_MONITOR_SECRET"]
          }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47820/hooks/UserPromptSubmit",
            "timeout": 10,
            "headers": { "x-agent-monitor-secret": "$AGENT_MONITOR_SECRET" },
            "allowedEnvVars": ["AGENT_MONITOR_SECRET"]
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47820/hooks/Stop",
            "timeout": 10,
            "headers": { "x-agent-monitor-secret": "$AGENT_MONITOR_SECRET" },
            "allowedEnvVars": ["AGENT_MONITOR_SECRET"]
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47820/hooks/SessionEnd",
            "timeout": 10,
            "headers": { "x-agent-monitor-secret": "$AGENT_MONITOR_SECRET" },
            "allowedEnvVars": ["AGENT_MONITOR_SECRET"]
          }
        ]
      }
    ]
  }
}
```

- `headers` sends the secret. Claude Code replaces `$AGENT_MONITOR_SECRET` with its value only because the variable is listed in `allowedEnvVars`.
- These events only report, so the overlay answers each one straight away. When the overlay isn't running, the hooks fail silently and your Sessions carry on as normal ([ADR 0002](docs/adr/0002-http-hooks-with-overlay-owned-hold.md)).
- Hooks are read when a Session starts, so start **new** Sessions after changing them.

### 4. Install and run

```
npm install
npm run dev
```

`npm run dev` starts the overlay with hot reload. To run a production build instead, use `npm run build`, then `npm start`. Stop the overlay with Ctrl+C in its terminal.

To see each event the overlay receives, set `AGENT_MONITOR_DEBUG=1` before starting it (in PowerShell: `$env:AGENT_MONITOR_DEBUG = "1"; npm run dev`). It prints one line per event to the terminal, such as `17:31:02.118 SessionStart 9ffb66ad source=startup → idle`. It prints the event, the start of the Session ID and what the event did, never prompts or tool data, and writes nothing to disk.

If the overlay can't start, it shows a message saying why. The usual causes are a missing `AGENT_MONITOR_SECRET` (restart the terminal after step 1) or a port that's already in use.

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Run the overlay with hot reload. |
| `npm run typecheck` | Typecheck the main-process and renderer code. |
| `npm test` | Run the overlay core's tests (Vitest). |
| `npm run test:experiment` | Run the tests for the hook experiment tooling in `experiment/`. |

The code is laid out as follows:

- `src/main/core/` is the **overlay core**. It has the HTTP endpoint, the Session registry and the Buddy snapshot, and no Electron imports. Its tests start the real server on a random port, post the recorded hook payloads from `test/fixtures/hooks/`, and assert only on HTTP responses and Buddy snapshots.
- `src/main/index.ts` is the **Electron shell**. It creates the window and sends Buddy snapshots to the renderer over IPC.
- `src/preload/` exposes that IPC to the renderer as `window.agentMonitor`.
- `src/renderer/` is the React UI.
- `src/shared/` holds the types that the main process and the renderer share.
