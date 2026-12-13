---
status: accepted
---

# HTTP hooks for reporting, a command hook for Holds and SessionStart, with the overlay owning the Hold

Events that only report (UserPromptSubmit, PostToolUse, PostToolUseFailure, SubagentStart, SubagentStop, Notification, Stop, SessionEnd) use the `http` hook type to post straight to the overlay's local server. The event that Holds, PermissionRequest, uses a `node` command hook in exec form, for questions (AskUserQuestion) as well as permission prompts. SessionStart, which only reports but can't use an `http` hook, uses the same command hook. The command hook (`hooks/forward.mjs`) forwards the payload to the same server, waits for the response and prints it. If the overlay can't be reached, it exits 0 with no output. PreToolUse isn't registered at all, so Steps start at PostToolUse or PostToolUseFailure rather than when the tool call begins.

The overlay still owns the Hold. It keeps the request open while it Holds and returns an empty response when the Hold expires, which causes a Fall-through. The PermissionRequest hook's `timeout` is the Hold length plus 10 seconds, only as a backstop.

## Why

The first experiment (#2) tested the original proposal, `http` for every event. When nothing is listening on the port:
- a PreToolUse or PermissionRequest `http` hook shows "A hook gave no usable answer, so it didn't check this action." under the tool call in the Claude Code panel;
- reporting-only `http` hooks show nothing;
- a `node` command hook that exits 0 with no output shows nothing.

With PreToolUse registered for every tool, the note would appear under every tool call whenever the overlay isn't running. A command hook avoids the note but starts a process each time, measured at about 50 ms. Registering it only for the Hold events keeps that cost off ordinary tool calls. The price is that a Step appears when its tool finishes, not when it starts. The Session Card still shows Working from UserPromptSubmit.

SessionStart was first listed with the `http` events. During #3 it never reached the overlay: the hooks docs say SessionStart supports only `command` and `mcp_tool` hooks, and Claude Code skips an `http` one without an error. It moved to the command hook. It fires once per Session, so the extra 50 ms is paid once. The hooks docs say Claude Code sends the first prompt only after synchronous SessionStart hooks finish, so SessionStart should reach the overlay before that prompt's UserPromptSubmit.

Questions were first to be Held on their PreToolUse, registered for AskUserQuestion only. #2 found that VS Code shows nothing while that PreToolUse is held, so a Session the user was watching in VS Code would sit silent for the whole Hold. Claude Code fires a PermissionRequest for the question right after its PreToolUse, and VS Code shows the question at that point. During #6, a test hook Held that PermissionRequest for 15 seconds and then answered with `decision.behavior: "allow"` and an `updatedInput` holding the call's `questions` plus an `answers` map:
- VS Code showed the question straight away, during the Hold;
- left alone, Claude received the hook's answers, for a single question, two questions in one call, and a multi-select question;
- answered in VS Code first, Claude received the VS Code answer, and the hook's later answer was ignored.

So a question behaves like a permission prompt: it's in VS Code and the overlay at once, and whichever is answered first wins. It needs no hook of its own, and shares the permission prompts' Hold length.

## Considered

- **`http` for everything** (the original proposal): rejected because of the note under every tool call when the overlay is off.
- **A command hook for PreToolUse on every tool plus PermissionRequest:** Steps would appear when tools start, but every tool call would pay about 50 ms.
- **Holding questions on PreToolUse for AskUserQuestion** (the plan until #6): VS Code shows nothing until that Hold ends, so the question is only in the overlay for the whole Hold.
