# Agent Monitor

A small always-on-top overlay for Windows 11 that shows one **Session Card** per running Claude Code **Session**, in the top-right corner of the primary monitor. Each Session Card shows whether its Session is **Working**, **Needs you**, **Idle** or **Ended**. When a Session finishes responding, its Session Card pulses green three times as it turns Idle. When a Session asks permission to use a tool, its Session Card moves to the front, glows, and shows the tool, its input and the folder it would run in, with **Allow** and **Deny** buttons, plus **Always allow** when Claude Code suggests a rule. The prompt lists each rule Always allow would add and where it goes, since a suggested rule can be wider than the one call. If the input is too long to show whole, the prompt says so before any button: Allow and Always allow approve all of it, so check it in VS Code. Deny stops Claude's turn, as No does in VS Code, and tells Claude you denied it. VS Code shows its own prompt at the same time, and whichever you answer first wins. When Claude asks you a question, the Session Card shows it with its options in the same way. Choose an option for each question, or tick any number of them for a question that takes several, then press **Submit**. Several ticked options reach Claude joined by commas. To give your own answer, click into **Other…** and type it, then press Enter: that's the only time the overlay takes keyboard focus. Afterwards, click back into VS Code (or whichever app you were in) to carry on typing there. VS Code shows the question at the same time, and whichever you answer first wins. The overlay **Holds** each prompt or question for 50 seconds, counting down under it; after that it **Falls through**: the buttons go away and the Session Card says "Answer in VS Code" until the Session moves on. Click a Session Card to see its Session's **Steps**: each tool call it made, one line each, in order. Click a Step to see its input and result. Text longer than 1,000 characters shows its first and last 500; the whole text is in the Session in VS Code. A **Subagent**'s work shows as Steps on its parent Session's Card, indented between the Subagent's start and finish. Subagents that run at once take turns, so a Subagent's Steps can end up away from its start: those Steps are tagged with its Subagent's name. Each Session Card keeps its last 200 Steps. Click the arrow leaving a box on a Session Card to **jump back** to its Session: the Session's VS Code window comes to the front with its Claude Code tab open, or reopened if you closed it. The tab is opened through a link the Claude Code extension doesn't document, so an extension update may stop it working; the right window still comes to the front. Jump back doesn't work for a Session whose folder has `%` in its path, or is a network path such as `\\server\share` (a mapped drive such as `Z:\` works): the button does nothing, and the overlay's terminal says why. Click the cross on a Session Card to **Dismiss** it once you're done with its Session. It comes back, with its Steps, if the Session does anything new. Dismissing an Ended Session Card forgets its Steps: if you resume that conversation later, it comes back as a new Session Card. When a Session ends because of `/clear` or resume, its Session Card goes by itself, since the new Session gets one of its own. Other Ended Session Cards stay until you Dismiss them. With no Session Cards, the overlay shows a small "No Sessions" pill, so you can see it's running. Clicks on the overlay's transparent parts, such as the gaps between Session Cards or beside the pill, go to the window underneath. Press **Ctrl+Alt+A** to hide the overlay and again to show it; showing it doesn't take keyboard focus from the app you're in. You can change the hotkey (see [Optional: change the hotkey](#optional-change-the-hotkey)). The overlay's tray icon, a green dot, also shows and hides it: click it, or right-click it for **Show**, **Hide** and **Quit Agent Monitor**. A hidden overlay still Holds prompts and questions, so answer them in VS Code or show the overlay. Terms are defined in [GLOSSARY.md](GLOSSARY.md). The full spec is issue #1, and the original brief is in [docs/project-brief.md](docs/project-brief.md).

The overlay learns about Sessions from Claude Code hooks, which post each event to a local server inside the overlay. Nothing about your Sessions is written to disk: restarting the overlay starts with no Session Cards, and a Session already running gets its Session Card back as soon as it does anything.

## Requirements

- Windows 11.
- Node 24, on the `PATH` that VS Code sees. Claude Code runs the overlay's SessionStart and PermissionRequest hooks with `node`.
- The Claude Code extension for VS Code.
- VS Code's `code` command on the `PATH` that the overlay sees. The VS Code installer adds it unless you untick "Add to PATH". Jump back runs `code <folder>` to bring a Session's window to the front.

## Setup

### 1. Choose a shared secret

The overlay only accepts requests that carry a shared secret. See [Security](#security) for what it does and doesn't protect against. Set it once as a **user** environment variable, so that both VS Code and the overlay can read it. In PowerShell:

```powershell
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Environment]::SetEnvironmentVariable("AGENT_MONITOR_SECRET", [Convert]::ToBase64String($bytes), "User")
```

Then **quit and restart VS Code** completely (all windows), and open a new terminal. Programs only read environment variables when they start.

### 2. Optional: change the port

The overlay listens on `127.0.0.1:47820`, and only on loopback. To use another port, set `AGENT_MONITOR_PORT` in the same way, and change `47820` to that port in every URL in the hook settings below. **The port in the hook settings must match**, or the hooks can't reach the overlay and it shows no Session Cards. Claude Code doesn't fill in environment variables in hook URLs, so the port has to be written into them. The SessionStart and PermissionRequest hooks read `AGENT_MONITOR_PORT` themselves.

### 3. Add the hooks to your user-level Claude Code settings

Open `%USERPROFILE%\.claude\settings.json` and merge this `hooks` block into it, keeping any hooks you already have. User-level settings apply to every project. The overlay never edits this file for you.

In the SessionStart and PermissionRequest hooks, replace the whole path inside `args`, `C:\\path\\to\\agent-monitor\\hooks\\forward.mjs`, with the full path to `hooks\forward.mjs` in this repo on your machine. In JSON, each backslash is written twice. To print that full path ready to paste, run this from the repo in PowerShell: `(Resolve-Path hooks\forward.mjs).Path.Replace('\', '\\')`. It prints something like `D:\\Work\\agent-monitor\\hooks\\forward.mjs`.

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "args": ["C:\\path\\to\\agent-monitor\\hooks\\forward.mjs"],
            "timeout": 5
          }
        ]
      }
    ],
    "PermissionRequest": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node",
            "args": ["C:\\path\\to\\agent-monitor\\hooks\\forward.mjs"],
            "timeout": 60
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
    "PostToolUse": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47820/hooks/PostToolUse",
            "timeout": 10,
            "headers": { "x-agent-monitor-secret": "$AGENT_MONITOR_SECRET" },
            "allowedEnvVars": ["AGENT_MONITOR_SECRET"]
          }
        ]
      }
    ],
    "PostToolUseFailure": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47820/hooks/PostToolUseFailure",
            "timeout": 10,
            "headers": { "x-agent-monitor-secret": "$AGENT_MONITOR_SECRET" },
            "allowedEnvVars": ["AGENT_MONITOR_SECRET"]
          }
        ]
      }
    ],
    "SubagentStart": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47820/hooks/SubagentStart",
            "timeout": 10,
            "headers": { "x-agent-monitor-secret": "$AGENT_MONITOR_SECRET" },
            "allowedEnvVars": ["AGENT_MONITOR_SECRET"]
          }
        ]
      }
    ],
    "SubagentStop": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:47820/hooks/SubagentStop",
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

- **SessionStart and PermissionRequest are `command` hooks.** Claude Code runs [hooks/forward.mjs](hooks/forward.mjs) for them, which posts the event to the overlay. It reads the secret from `AGENT_MONITOR_SECRET` and the port from `AGENT_MONITOR_PORT` in its own environment, which it inherits from VS Code: that's why the secret is a user environment variable and VS Code has to be restarted after setting it. It prints nothing and exits 0 if the overlay isn't running or doesn't answer, so your Session carries on as normal.
  - Claude Code supports only `command` and `mcp_tool` hooks on SessionStart, so an `http` hook there is skipped without an error. Claude Code waits for it before sending your first prompt; that adds about 50 ms, once per Session.
  - PermissionRequest can't be an `http` hook either: when the overlay isn't running, an `http` PermissionRequest hook shows "A hook gave no usable answer, so it didn't check this action." in the Claude Code panel ([ADR 0002](docs/adr/0002-http-hooks-with-overlay-owned-hold.md)). For a Hold, the script waits for the overlay's answer and prints it. Its `timeout` is 60 seconds: the overlay's 50-second Hold plus 10. The overlay ends the Hold itself, so the `timeout` is only a backstop.
  - Questions (AskUserQuestion) come through this same hook, as a PermissionRequest, and are Held for the same 50 seconds. There's no separate hook for them.
- **The other events are `http` hooks.** `headers` sends the secret. Claude Code replaces `$AGENT_MONITOR_SECRET` with its value only because the variable is listed in `allowedEnvVars`.
- PostToolUse and PostToolUseFailure record each finished tool call as a Step. PreToolUse isn't registered, so a Step appears when its tool finishes, not when it starts ([ADR 0002](docs/adr/0002-http-hooks-with-overlay-owned-hold.md)). SubagentStart and SubagentStop show where a Subagent's Steps begin and end.
- The events other than PermissionRequest only report, so the overlay answers each one straight away. When the overlay isn't running, the hooks fail silently and your Sessions carry on as normal ([ADR 0002](docs/adr/0002-http-hooks-with-overlay-owned-hold.md)).
- Hooks are read when a Session starts, so start **new** Sessions after changing them.

### 4. Install and run

```
npm install
npm run dev
```

`npm run dev` starts the overlay with hot reload. To run a production build instead, use `npm run build`, then `npm start`. Stop the overlay with **Quit Agent Monitor** in its tray icon's menu, or with Ctrl+C in its terminal. It doesn't start by itself when you log in.

To see each event the overlay receives, set `AGENT_MONITOR_DEBUG=1` before starting it (in PowerShell: `$env:AGENT_MONITOR_DEBUG = "1"; npm run dev`). It prints one line per event to the terminal, such as `17:31:02.118 SessionStart 9ffb66ad source=startup → idle`. It prints the event, the start of the Session ID and what the event did, never prompts or tool data, and writes nothing to disk.

If the overlay can't start, it shows a message saying why. The usual causes are a missing `AGENT_MONITOR_SECRET` (restart the terminal after step 1), a port that's already in use, or a mistake in the settings file (see [Optional: change the hotkey](#optional-change-the-hotkey)).

### 5. Allow jump back to open Sessions

The first time you click a Session Card's arrow, VS Code asks "Allow 'Claude Code for VS Code' extension to open this URI?". Tick **Do not ask me again for this extension** and click **Open**, so later jumps go straight to the Session's tab.

### Optional: change the hotkey

Ctrl+Alt+A shows and hides the overlay. To use another key combination, put it in `%APPDATA%\agent-monitor\settings.json`, written as an [Electron accelerator](https://www.electronjs.org/docs/latest/api/accelerator) such as `Ctrl+Shift+F9`:

```json
{ "hotkey": "Ctrl+Shift+F9" }
```

To create that file from PowerShell:

```powershell
New-Item -ItemType Directory -Force "$env:APPDATA\agent-monitor" | Out-Null
Set-Content "$env:APPDATA\agent-monitor\settings.json" '{ "hotkey": "Ctrl+Shift+F9" }'
```

Then restart the overlay. `hotkey` is the only setting in this file: the port and the secret are environment variables (steps 1 and 2), because the hooks need them too. If the file isn't valid JSON, or has a setting it doesn't know, the overlay doesn't start and says what's wrong. If another app already uses the hotkey, the overlay starts without it and says so; show and hide it from its tray icon until you choose another one.

## Security

Agent Monitor doesn't protect you from other user accounts on your PC while the overlay isn't running. It assumes none of them is hostile.

What is protected:

- **Other machines.** The overlay listens only on `127.0.0.1`.
- **Web pages, and programs that don't know the secret.** The overlay turns away any request without the secret, so they can't send it fake Sessions. Holds are answered only in the overlay's own window, never over the port.

What isn't:

- **Programs running as you.** They can read your user environment variables, so they can learn the secret and send the overlay fake Sessions. They gain little: they could already edit `%USERPROFILE%\.claude\settings.json` to allow any tool.
- **Another user account on the same PC, while the overlay isn't running.** On Windows, loopback ports aren't per user, so another account can listen on the overlay's port (47820 by default) while the overlay isn't using it. The hooks don't check who is listening. They send that program your prompts, your tool calls with their inputs and results, the tools waiting for permission with the rules Claude Code suggests, and the secret. The PermissionRequest hook prints the answer that comes back, so that program can answer `allow`, and Claude Code then runs the tool without asking you. It can answer your questions in the same way. With the secret, it can also send the overlay fake Sessions once the overlay is running again.

If you share your PC with accounts you don't trust, keep the overlay running whenever you use Claude Code. Before you stop it, take its hooks out of your settings and restart VS Code, as open Sessions may keep using the old hooks. If another program may have received the secret, choose a new one ([step 1](#1-choose-a-shared-secret)), then restart VS Code and the overlay.

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Run the overlay with hot reload. |
| `npm run typecheck` | Typecheck the main-process and renderer code. |
| `npm test` | Run the tests for the overlay core, the settings file, the tray icon and the hook script (Vitest). |
| `npm run test:experiment` | Run the tests for the hook experiment tooling in `experiment/`. |

The code is laid out as follows:

- `src/main/core/` is the **overlay core**. It has the HTTP endpoint, the Session registry, the Step recorder (`steps.ts`) and the Session Card snapshot, and no Electron imports. It also Holds permission prompts and questions: each held request stays open, with its own timer, until it's answered in the overlay, answered in VS Code (its PostToolUse arrives) or Falls through. The snapshot holds each Step's one-line summary; the renderer asks the core for a Step's input and result only when it's expanded, so the snapshot sent after every event stays small. Its tests start the real server on a random port, post the recorded hook payloads from `test/fixtures/hooks/`, and assert only on HTTP responses, Session Card snapshots and Step details. Hold expiry is tested with fake timers. Jump back goes through an opener passed in to the core, so its tests record what would be opened and never launch VS Code.
- `src/main/index.ts` is the **Electron shell**. It creates the window, the tray icon and the hotkey, and sends Session Card snapshots to the renderer over IPC. The window lets clicks through to the window underneath until the renderer says the pointer is over a Session Card. `src/main/settings.ts` reads the settings file, and `src/main/tray-icon.ts` draws the tray icon's dot, so the overlay ships no image file. `src/main/vscode-opener.ts` is the real opener for jump back: it runs `code <cwd>`, and the core opens the extension's link only once that has finished.
- `src/preload/` exposes that IPC to the renderer as `window.agentMonitor`.
- `src/renderer/` is the React UI.
- `src/shared/` holds the types that the main process and the renderer share.
- `hooks/forward.mjs` is the **hook script** that Claude Code runs for SessionStart and PermissionRequest. It's plain Node with no dependencies, run from the repo rather than built. Its tests run it as a child process against the real server and against a closed port.
