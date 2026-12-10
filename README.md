# Project brief: Agent Monitor (Windows 11)

I want to build a small always-on-top desktop overlay that shows what my Claude Code agents are doing, so I don't have to keep switching back to VS Code. This is the starting brief. **Don't write any code or scaffold anything yet.** First we'll plan and settle the design together.

## About me
- Lead front-end developer, 11+ years, React + TypeScript. Limited back-end experience.
- On **Windows 11** (not macOS). I run Claude Code agents inside VS Code, often several at once.

## What the tool should do
1. Sit in the top-right corner of the screen, always on top, small and unobtrusive.
2. Show one little "buddy" per active Claude Code agent/session.
3. Clicking a buddy shows what that agent is doing, step by step.
4. If an agent needs permission, I can click Allow/Deny right in the overlay.
5. If an agent asks me a question, I can answer it from the overlay.
6. An arrow button jumps me back to that agent's VS Code window/tab.
7. I can cross off (dismiss) a session once it's done.

## Proposed architecture (from an earlier conversation; please challenge it)
1. **Claude Code hooks** (registered in user-level settings so they apply to every project) run a small Node script on events such as SessionStart, PreToolUse, PermissionRequest, PostToolUse, Notification, Stop, SessionEnd. The script forwards the hook's JSON to the overlay app over localhost.
2. **Overlay app**: Electron or Tauri (not decided). Frameless, transparent, always-on-top window. React UI. It runs a local server and keeps a map of `session_id → agent state`.
3. **Answering back**: for decision events, the hook script waits for my click in the overlay, then prints the decision JSON and exits. Claude Code waits for the hook up to its timeout.
4. **Step-by-step view**: built from incoming hook events and/or by reading the session transcript file at `transcript_path`.
5. **Jump back**: bring the right VS Code window forward (`cwd` tells us which project). Focusing the exact Claude tab probably needs a small companion VS Code extension.

## Facts from the hooks docs (https://code.claude.com/docs/en/hooks, read 2026-12-11; re-verify, things change)
- Hook input includes `session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`. Tool events add `tool_name`, `tool_input`, `tool_use_id`.
- Hooks fire wherever Claude Code runs, including IDE extensions.
- **PermissionRequest** fires when a tool call needs a permission decision. It returns `hookSpecificOutput.decision` with `behavior: "allow" | "deny"` (plus optional `updatedInput`, `updatedPermissions`, `message`, `interrupt`). Exit code 2 is NOT a decision on this event.
- **PreToolUse** can return `permissionDecision: "allow" | "deny" | "ask" | "defer"`. It fires on every tool call, so PermissionRequest seems the better fit for Allow/Deny.
- **Answering AskUserQuestion**: in PreToolUse, return `"allow"` with `updatedInput` that echoes the original `questions` and adds an `answers` map (question text → chosen label; multi-select labels joined with commas).
- Default timeout for command/http hooks is 600s, configurable per hook via `timeout`.
- Notification has a `permission_prompt` type, but it's sent only after a permission prompt has waited about 6 seconds.
- There is also an `http` hook type. I haven't confirmed its request/response format.
- Windows: shell-form hooks run in Git Bash if installed, otherwise PowerShell. Without Git Bash, a failing shell-form PreToolUse/PermissionRequest hook can block the action. Running `node <script>` via exec form (`command` + `args`) may avoid this.

## Known unknowns (need answers or experiments before committing)
1. While a PermissionRequest hook is waiting on the overlay, does VS Code also show its own permission dialog, or only after the hook gives up? What happens if I answer in VS Code first?
2. Can a specific Claude Code panel/tab inside VS Code be focused from outside? If agents run in the integrated terminal instead, can a companion extension find and show the right terminal for a `session_id`?
3. Should the hook use the `http` hook type (post directly to the overlay) or a command script?
4. Electron vs Tauri on Windows 11 (size, always-on-top behaviour, transparency, my familiarity).
5. Fail-safe: if the overlay isn't running, the hook must exit quickly without a decision so Claude Code's normal prompt takes over and agents never hang.

## Suggested first experiment (don't do it yet, just keep it in mind)
A hook that appends every event's JSON to a log file, so we can see the real data before designing the UI.

## How I want to work
- Plan first, code later, and only when I say so.
- Don't state things as fact unless you've verified them (docs or testing). Say when you're unsure.
- Number options when you give me choices.