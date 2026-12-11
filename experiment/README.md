# The first experiment (issue #2)

Tooling to record real hook payloads and answer open questions a–f from the spec (#1, "Prerequisite: the first experiment"). An agent can build and install the tooling, but only a human watching VS Code can see the results.

Everything here is plain Node 24 with no dependencies. Tests: `node --test "experiment/**/*.test.mjs"`.

## What's here

| File | What it does |
|---|---|
| `log-event.mjs` | User-level, log-only `command` hook (exec form: `node <script>`). Appends every event to `~/.claude/agent-monitor-experiment/events.jsonl`. Never prints, always exits 0, never Holds. |
| `hold-server.mjs` | Local server for the scratch project's `http` hooks. Holds PermissionRequest and AskUserQuestion, then Falls through (empty `200`) or answers, depending on `--mode`. Logs to `~/.claude/agent-monitor-experiment/hold-server.jsonl`, including when Claude Code drops a request before the response arrives. |
| `install.mjs` | Adds the logging hook to `~/.claude/settings.json` (backing it up once) and creates the scratch project at `D:\Work\agent-monitor-scratch` (or `--scratch <dir>`). |
| `make-fixtures.mjs` | Writes one sanitized fixture per event and variant to `test/fixtures/hooks/`. `--check` only lists the contract events not captured yet. |
| `uninstall.mjs` | Removes the logging hook and the settings backup. `--delete-logs` deletes the logs; `--delete-scratch` deletes the scratch project. |

## Runbook

### 0. Install

```
node experiment/install.mjs
```

Start **new** Sessions after this: a Session reads its hooks when it starts.

### e. Real payloads for every event

Use Sessions normally, including in the scratch project. Run `node experiment/make-fixtures.mjs --check` now and then to see what's still missing. The usual gaps and how to fill them are in the scratch project's README (a failing Bash command, an Explore subagent, an unanswered permission prompt for Notification, `/clear` for SessionEnd with `reason: clear`). Also close a Session's tab to record a SessionEnd with a different reason.

### Scratch project setup (for a, b, c, f)

1. Open `D:\Work\agent-monitor-scratch` in its own VS Code window and trust the folder.
2. In a terminal in this repo, start the Hold server. The `--mode` for each test is given below; restart the server to change it.
3. Make sure none of your allow rules (user, project or local settings) already cover the test commands, or no PermissionRequest fires.
4. Keep the server's console visible. Every line has a timestamp, so you can compare when the hook got the request, when it answered, and when VS Code showed a dialog.

### a. Does VS Code show its own dialog while a PermissionRequest is Held?

1. `node experiment/hold-server.mjs --mode fallthrough --hold 20`
2. Prompt: `Use Bash to run: echo hello > a.txt`
3. Watch: does VS Code's permission dialog appear right away, or only about 20 s later when the server logs `responded`?
4. If it appears right away, answer it in VS Code during the Hold. Then check the server log for `client-closed-before-response` (Claude Code dropped the hook) and note what happens.
5. Repeat with `--mode allow --hold 15` and answer **Deny** in VS Code during the Hold. Which answer wins?

### b. Does AskUserQuestion fire PreToolUse, PermissionRequest or both?

1. `node experiment/hold-server.mjs --mode fallthrough --hold 5 --question-hold 10`
2. Prompt: `Use the AskUserQuestion tool to ask me which colour I prefer: Red, Green or Blue.`
3. In the server log, look for `"event":"PreToolUse","tool":"AskUserQuestion"` and `"event":"PermissionRequest","tool":"AskUserQuestion"`.
4. Repeat with `--mode allow`: does Claude carry on with "Red" without showing the question in VS Code? Try the two-sub-question prompt too. If step 3 showed a PermissionRequest for AskUserQuestion as well, `allow` mode answers that one with a plain allow, so note which response Claude Code acted on.

### c. Is an `http` hook posting to a closed port silent?

1. Stop the Hold server, so the port is closed.
2. In the scratch project, send a prompt that uses a tool and needs a permission, e.g. `Use Bash to run: echo hello > c.txt`.
3. Watch the Claude Code panel for any hook error text, warning or delay. Also check **Output → Claude Code** (or the extension's log) for hook errors.
4. Also check a non-2xx answer: `node experiment/hold-server.mjs --secret wrong-on-purpose`. Every hook gets a `401`. Is that silent too?
5. Note whether `secretHeader` in the server log is `present`. It's only `present` if `AGENT_MONITOR_SECRET` is set in the environment VS Code was started from, so this also confirms that `allowedEnvVars` interpolation works.

The answer decides ADR 0002: silent → mark it accepted; noisy → revise it so Hold events use a `node` command hook instead.

### d. What does the Session link open?

Find recent session IDs (PowerShell):

```powershell
Get-Content "$env:USERPROFILE\.claude\agent-monitor-experiment\events.jsonl" |
  ForEach-Object { ($_ | ConvertFrom-Json).payload } |
  Where-Object hook_event_name -eq 'SessionStart' |
  Select-Object -Last 5 session_id, cwd
```

Then `Start-Process "vscode://anthropic.claude-code/open?session=<session_id>"` and check:

1. With the Session's tab already open: does it focus that tab or open a duplicate?
2. With the tab closed: does it reopen the Session?
3. With two VS Code windows open (e.g. this repo and the scratch project), which window receives the link? Try it with the *other* window in front.
4. Run `code <cwd>` first, then the link: does it land in the right window and tab?

### f. After a Fall-through, which event shows the user answered in VS Code?

1. `node experiment/hold-server.mjs --mode fallthrough --hold 5`
2. Prompt: `Use Bash to run: echo hello > f.txt`. After the server logs `responded`, click **Allow** in VS Code.
3. Prompt: `Use Bash to run: echo hello > g.txt`. After the Fall-through, click **Deny**.
4. For each, list the events that arrive after `responded` (server log and `events.jsonl`), e.g. PostToolUse, PermissionDenied, Stop, or nothing.
5. Do the same for a question: Fall through, then answer it in VS Code.

### Wrap up

1. `node experiment/make-fixtures.mjs`, then **read every file** in `test/fixtures/hooks/` before committing it.
2. Comment the answers to a–f on #2 with what you saw. Mark ADR 0002 accepted or revise it (question c). Note any spec decision the findings contradict in a comment on #1.
3. `node experiment/uninstall.mjs --delete-logs --delete-scratch`
