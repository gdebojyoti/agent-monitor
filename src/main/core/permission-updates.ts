// Says in words what Always allow would change: the `permission_suggestions` Claude Code sends
// with a PermissionRequest, which the overlay passes back as `updatedPermissions` (hooks docs,
// "PermissionRequest"). A suggestion can be wider than the call that asked for it, so the user
// sees each rule and where it goes before agreeing to it.

/** Where each destination stores the update, in the words VS Code's own prompt uses where it has them. */
const DESTINATION_TEXT: ReadonlyMap<string, string> = new Map([
  ["session", "for this Session"],
  ["localSettings", "for this project (just you)"],
  ["projectSettings", "for this project (everyone, in .claude/settings.json)"],
  ["userSettings", "for all your projects"],
]);

/** One line per suggestion, in the order Claude Code sent them. */
export function describePermissionUpdates(suggestions: readonly unknown[]): string[] {
  return suggestions.map(describeUpdate);
}

function describeUpdate(update: unknown): string {
  if (!isRecord(update)) return asText(update);
  const where = destinationText(update.destination);
  const rules = rulesText(update.rules);
  const behavior = typeof update.behavior === "string" ? update.behavior : "";
  switch (update.type) {
    case "addRules":
      if (behavior === "allow") return `Allow ${rules} ${where}`;
      if (behavior === "deny") return `Deny ${rules} ${where}`;
      if (behavior === "ask") return `Always ask before ${rules} ${where}`;
      break;
    case "replaceRules":
      return `Replace the ${behavior} rules with ${rules} ${where}`;
    case "removeRules":
      return `Remove the ${behavior} rule ${rules} ${where}`;
    case "setMode":
      if (typeof update.mode === "string") return `Switch to ${update.mode} mode ${where}`;
      break;
    case "addDirectories":
      return `Give access to ${listText(update.directories)} ${where}`;
    case "removeDirectories":
      return `Remove access to ${listText(update.directories)} ${where}`;
  }
  // A kind this overlay doesn't know yet is shown as it came, rather than described wrongly.
  return JSON.stringify(update);
}

function destinationText(destination: unknown): string {
  const text = typeof destination === "string" ? DESTINATION_TEXT.get(destination) : undefined;
  return text ?? `in ${asText(destination)}`;
}

/** Rules as Claude Code writes them in settings: `Tool(content)`, or `Tool` for the whole tool. */
function rulesText(rules: unknown): string {
  if (!Array.isArray(rules)) return "";
  return rules
    .map((rule) => {
      if (!isRecord(rule)) return asText(rule);
      const tool = asText(rule.toolName);
      return typeof rule.ruleContent === "string" ? `${tool}(${rule.ruleContent})` : tool;
    })
    .join(", ");
}

function listText(values: unknown): string {
  return Array.isArray(values) ? values.map(asText).join(", ") : "";
}

/** A value from the payload as text. JSON, not String(): String() throws on some objects. */
function asText(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
