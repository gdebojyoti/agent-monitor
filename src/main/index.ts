// The Electron shell: one frameless, transparent, always-on-top window in the
// top-right corner of the primary monitor that never takes focus on its own,
// fed by the overlay core over IPC.
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, screen } from "electron";
import { PERMISSION_ANSWERS, type PermissionAnswer, type QuestionAnswer } from "../shared/session-card";
import { IPC } from "../shared/ipc";
import { readConfig } from "./config";
import { createOverlayCore, type DebugEntry, type OverlayCore } from "./core/overlay-core";
import { vsCodeOpener } from "./vscode-opener";

const WINDOW_WIDTH = 320;
const SCREEN_MARGIN = 12;

let overlay: BrowserWindow | null = null;
let contentHeight = 1;

function fail(message: string): never {
  dialog.showErrorBox("Agent Monitor", message);
  app.exit(1);
  throw new Error(message);
}

/** Top-right of the primary monitor's work area, as tall as the content (within the screen). */
function overlayBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  const height = Math.max(1, Math.min(contentHeight, area.height - 2 * SCREEN_MARGIN));
  return {
    x: area.x + area.width - WINDOW_WIDTH - SCREEN_MARGIN,
    y: area.y + SCREEN_MARGIN,
    width: WINDOW_WIDTH,
    height,
  };
}

function createOverlayWindow(core: OverlayCore) {
  const window = new BrowserWindow({
    ...overlayBounds(),
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // Clicking a Session Card, a Step or an answer must not take keyboard focus from the app the user is
    // typing in. Only clicking into a question's "Other" field makes the overlay focusable, until
    // the user is done with it (see IPC.keyboardFocus).
    focusable: false,
    // Shown with showInactive() below, so it never takes keyboard focus on its own.
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Keep rendering Session Card changes while another window has focus.
      backgroundThrottling: false,
    },
  });
  window.setAlwaysOnTop(true, "screen-saver");
  window.once("ready-to-show", () => window.showInactive());
  // Once the user clicks away from the "Other" field's window, the overlay stops taking focus again.
  window.on("blur", () => window.setFocusable(false));

  const unsubscribe = core.subscribe((snapshot) => {
    if (!window.isDestroyed()) window.webContents.send(IPC.sessionCardsChanged, snapshot);
  });
  window.on("closed", () => {
    unsubscribe();
    overlay = null;
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void window.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
  return window;
}

function isPermissionAnswer(value: unknown): value is PermissionAnswer {
  return (PERMISSION_ANSWERS as readonly unknown[]).includes(value);
}

/** Whether a value from the renderer has the shape of a question's answers. The core checks they fit. */
function isQuestionAnswers(value: unknown): value is QuestionAnswer[] {
  return (
    Array.isArray(value) &&
    value.every((answer: unknown) => {
      if (typeof answer !== "object" || answer === null) return false;
      const { options, other } = answer as Record<string, unknown>;
      return Array.isArray(options) && options.every((o) => typeof o === "string") && typeof other === "string";
    })
  );
}

/**
 * Lets the overlay take keyboard focus while the user types into a text field, then stops it
 * taking focus again. Windows doesn't hand focus back to the app the user was in, and the overlay
 * can't name that app without a native library, so the user clicks back into it.
 */
function setKeyboardFocus(wanted: boolean) {
  if (!overlay) return;
  if (wanted) {
    overlay.setFocusable(true);
    overlay.focus();
  } else {
    // So keys typed next don't go to the overlay, whose field has gone.
    if (overlay.isFocused()) overlay.blur();
    overlay.setFocusable(false);
  }
}

/** One line per event, e.g. "12:04:31.207 SessionStart 9ffb66ad source=startup → idle". */
function printDebugEntry({ event, sessionId, source, reason, agentId, outcome }: DebugEntry) {
  const now = new Date();
  const time = now.toTimeString().slice(0, 8) + "." + String(now.getMilliseconds()).padStart(3, "0");
  const details = [
    source && `source=${source}`,
    reason && `reason=${reason}`,
    agentId && `agent=${agentId.slice(0, 8)}`,
  ].filter(Boolean);
  console.log([time, event, sessionId.slice(0, 8), ...details, "→", outcome].join(" "));
}

async function start() {
  const result = readConfig();
  if (!result.ok) fail(result.problem);
  const { port, secret, debug } = result.config;

  const core = createOverlayCore({ secret, opener: vsCodeOpener, debug: debug ? printDebugEntry : undefined });
  try {
    await core.listen(port);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    fail(
      code === "EADDRINUSE"
        ? `Port ${port} is already in use. Is Agent Monitor already running? To use another port, set AGENT_MONITOR_PORT and update the hook URLs (see the README).`
        : `Couldn't listen on 127.0.0.1:${port}: ${String(error)}`,
    );
  }

  ipcMain.handle(IPC.getSessionCards, () => core.getSessionCards());
  ipcMain.handle(IPC.getStepDetails, (_event, sessionId: unknown, stepId: unknown) =>
    typeof sessionId === "string" && typeof stepId === "number" ? core.getStepDetails(sessionId, stepId) : null,
  );
  ipcMain.handle(IPC.answerPermission, (_event, holdId: unknown, answer: unknown) =>
    typeof holdId === "number" && isPermissionAnswer(answer) ? core.answerPermission(holdId, answer) : false,
  );
  ipcMain.handle(IPC.answerQuestion, (_event, holdId: unknown, answers: unknown) =>
    typeof holdId === "number" && isQuestionAnswers(answers) ? core.answerQuestion(holdId, answers) : false,
  );
  ipcMain.handle(IPC.dismiss, (_event, sessionId: unknown) =>
    typeof sessionId === "string" ? core.dismiss(sessionId) : false,
  );
  ipcMain.handle(IPC.jumpBack, async (_event, sessionId: unknown) => {
    if (typeof sessionId === "string") await core.jumpBack(sessionId);
  });
  ipcMain.handle(IPC.keyboardFocus, (_event, wanted: unknown) => {
    if (typeof wanted === "boolean") setKeyboardFocus(wanted);
  });
  ipcMain.on(IPC.contentHeight, (_event, height: unknown) => {
    if (typeof height !== "number" || !Number.isFinite(height)) return;
    contentHeight = Math.ceil(height);
    overlay?.setBounds(overlayBounds());
  });
  screen.on("display-metrics-changed", () => overlay?.setBounds(overlayBounds()));

  overlay = createOverlayWindow(core);
  app.on("before-quit", () => void core.close());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // The overlay has no other windows; it keeps running until quit from the terminal.
  app.on("window-all-closed", () => {});
  void app.whenReady().then(start);
}
