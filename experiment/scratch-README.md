# Agent Monitor experiment: scratch project

A throwaway project for the Hold tests in agent-monitor issue #2. Its `.claude/settings.json` registers project-level `http` hooks for every logged event, all posting to the Hold server at `http://127.0.0.1:47821`. Start the server from the agent-monitor repo before using this project:

```
node experiment/hold-server.mjs --mode fallthrough
```

Prompts to paste into a Claude Code Session opened on this folder:

| To trigger | Prompt |
|---|---|
| PermissionRequest | `Use Bash to run: echo hello > a.txt` |
| AskUserQuestion (single-select) | `Use the AskUserQuestion tool to ask me which colour I prefer: Red, Green or Blue.` |
| AskUserQuestion (multi-select, two sub-questions) | `Use the AskUserQuestion tool to ask me two questions at once: which sizes I want (multi-select: Small, Medium, Large) and which shipping I want (Standard or Express).` |
| PostToolUseFailure | `Use Bash to run: exit 3` |
| SubagentStart / SubagentStop | `Use an Explore subagent to list the files in this folder.` |
| Notification | Trigger a permission prompt and leave it unanswered for at least 10 seconds after VS Code shows it. With the Hold server running, that can be 30 seconds or more after the prompt starts. |
| SessionEnd (clear) | Type `/clear`. |

Delete this folder when the experiment is done (`node experiment/uninstall.mjs --delete-scratch`).
