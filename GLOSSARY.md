# Agent Monitor

An always-on-top desktop overlay that shows what each running Claude Code session is doing and lets the user respond to it without switching back to VS Code.

## Language

### Core

**Session**:
One Claude Code conversation, identified by its session ID. Clearing or resuming a conversation ends one Session and starts a new one.
_Avoid_: Agent, conversation, chat

**Subagent**:
A helper spawned by a Session to do part of its work. It has no Session Card of its own; it appears as Steps inside its parent Session.
_Avoid_: Agent, child session

**Session Card**:
The overlay's on-screen representation of exactly one Session. "Card" alone is fine where it can't be mistaken for anything else.
_Avoid_: Buddy, Session (for the card itself), avatar, icon, agent, panel

**Step**:
One recorded thing a Session did, such as a tool call and its outcome, shown in order in the Session Card's detail view.
_Avoid_: Event, action, log entry

### Session states

**Working**:
The Session is processing a prompt and doesn't need the user.

**Needs you**:
The Session is waiting on the user to answer a permission prompt or question, either in the overlay (during a Hold) or in VS Code (after a Fall-through).
_Avoid_: Blocked, waiting, pending

**Idle**:
The Session has finished responding and is waiting for the user's next prompt.
_Avoid_: Done, stopped, finished

**Ended**:
The Session has terminated and will never do anything again. Its Session Card stays until Dismissed, unless the Session ended because of clearing or resuming: then the new Session replaces it, and its Session Card is removed.
_Avoid_: Closed, dead, done

### Responding

**Hold**:
Keeping a Session waiting on the overlay for the user's answer to a permission prompt or question, for a limited time.
_Avoid_: Block, pause

**Fall-through**:
Giving up a Hold (overlay not running, or time ran out) so the Session's normal VS Code prompt takes over.
_Avoid_: Timeout, fallback

**Jump back**:
Bringing a Session's VS Code window to the front with the Session's Claude Code tab open, from the arrow on its Session Card.
_Avoid_: Focus, go to, switch

**Dismiss**:
The user removing a Session Card from the overlay, usually once its Session is done. A Dismissed Session's Card reappears if the Session does anything new. A Dismissed Ended Session's Card is forgotten, Steps and all: if its conversation is resumed, it comes back as a new Session Card.
_Avoid_: Close, delete, cross off
