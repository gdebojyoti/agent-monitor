// How a Session Card's label is built from hook payloads.

const PROMPT_SNIPPET_LENGTH = 40;

/** The last folder of a Windows or POSIX `cwd`. */
export function folderName(cwd: unknown): string {
  if (typeof cwd !== "string") return "";
  return cwd.split(/[\\/]/).filter(Boolean).pop() ?? "";
}

/**
 * The start of a prompt as the user typed it, or null if it has no text of its
 * own. The VS Code extension prefixes prompts with context blocks such as
 * `<ide_opened_file>…</ide_opened_file>`, which are dropped.
 */
export function promptSnippet(prompt: unknown): string | null {
  if (typeof prompt !== "string") return null;
  const text = prompt
    .replace(/<(ide_[a-z_]+)>[\s\S]*?<\/\1>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const chars = Array.from(text);
  if (chars.length <= PROMPT_SNIPPET_LENGTH) return text;
  return chars.slice(0, PROMPT_SNIPPET_LENGTH).join("").trimEnd() + "…";
}
