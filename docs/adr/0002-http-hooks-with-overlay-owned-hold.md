---
status: proposed
---

# HTTP hooks straight to the overlay, with the overlay owning the Hold

Claude Code hooks use the `http` hook type to post events straight to the overlay's local server, not a command script that forwards them. For permission prompts and questions, the overlay keeps the request open while it Holds and itself returns an empty response when the Hold expires, which causes a Fall-through to VS Code's normal prompt. Each hook's own timeout is set to the Hold length plus 10 seconds, only as a backstop. We chose this because the hooks docs treat a refused HTTP connection as a non-blocking error, so if the overlay isn't running, Sessions carry on normally with no script to fail. A command script would add a process start on every event and, on Windows, a failing script can block the action.

Status stays proposed until the first experiment confirms that a hook posting to a closed port leaves no error noise in the Session. If it does leave noise, the fallback is `http` for events that only report and a `node` command hook for events that Hold.
