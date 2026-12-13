// The real opener for jump back: VS Code's `code` command and the Claude Code extension's link.
// Windows only, as the overlay is.
import { execFile } from "node:child_process";
import { shell } from "electron";
import type { VsCodeOpener } from "./core/overlay-core";

/** `code <cwd>` hands the folder to the running VS Code and exits. Past this, it's taken to have hung. */
const CODE_TIMEOUT_MS = 15_000;

/**
 * A folder on a drive, such as `C:\work`, mapped network drives included. A `\\host\share` path is
 * left out: `code` would make Windows contact that host, and possibly sign in to it, for whoever
 * sent the hook event, since a hook event can name any folder.
 */
const DRIVE_FOLDER = /^[A-Za-z]:\\/;

/**
 * `code` is a batch file, which only cmd.exe can run, and cmd.exe reads its command line itself.
 * Inside double quotes it takes `&`, `|`, `^` and spaces literally, but still expands `%`, so a
 * folder with `%` (or `"`, which Windows doesn't allow in names) isn't passed to it.
 */
function codeCommand(cwd: string): string[] {
  if (!DRIVE_FOLDER.test(cwd) || /["%\r\n]/.test(cwd)) {
    throw new Error(`can't pass this folder to code safely: ${JSON.stringify(cwd)}`);
  }
  // VS Code's CLI would read a backslash before the closing quote as an escaped quote.
  const folder = cwd.endsWith("\\") ? `${cwd}.` : cwd;
  // /d skips AutoRun commands, /v:off keeps `!` literal, and /s /c runs the rest with only its outer quotes removed.
  return ["/d", "/v:off", "/s", "/c", `"code "${folder}""`];
}

function runCode(cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      "cmd.exe",
      codeCommand(cwd),
      {
        timeout: CODE_TIMEOUT_MS,
        windowsHide: true,
        // The arguments are already quoted for cmd.exe, so Node mustn't quote them again.
        windowsVerbatimArguments: true,
        // cmd.exe looks for `code` only on the PATH, not in the overlay's own folder first.
        env: { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" },
      },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}

export const vsCodeOpener: VsCodeOpener = {
  openWindow: runCode,
  openSessionLink: (url) => shell.openExternal(url),
};
