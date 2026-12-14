// The Electron shell: one frameless, transparent, always-on-top window in the
// top-right corner of the primary monitor that never takes focus on its own,
// fed by the overlay core over IPC. Clicks on its transparent parts go to the
// window underneath. A global hotkey and a tray icon show and hide it.
import path from "node:path";
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, screen, Tray } from "electron";
import { PERMISSION_ANSWERS, type PermissionAnswer, type QuestionAnswer } from "../shared/session-card";
import { IPC } from "../shared/ipc";
import { readConfig } from "./config";
import { createOverlayCore, type DebugEntry, type OverlayCore } from "./core/overlay-core";
import { readSettings } from "./settings";
import { drawTrayDot } from "./tray-icon";
import { vsCodeOpener } from "./vscode-opener";

const WINDOW_WIDTH = 320;
const SCREEN_MARGIN = 12;

let overlay: BrowserWindow | null = null;
let contentHeight = 1;
/** Whether the user wants the overlay shown: false once they hide it with the hotkey or the tray icon. */
let shown = true;
/** What the renderer last said: whether the pointer is over a Session Card (see IPC.pointerOverContent). */
let pointerOverContent = false;
/** Set once Agent Monitor is quitting, the only time the overlay window may close. */
let quitting = false;
/** Kept here so the tray icon isn't garbage-collected away. */
let tray: Tray | null = null;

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
  // Clicks go through to the window underneath until the pointer is over a Session Card (see
  // applyClickThrough and IPC.pointerOverContent).
  window.setIgnoreMouseEvents(true, { forward: true });
  // Shown even if the user has hidden it already: hiding only makes it see-through (see setShown).
  window.once("ready-to-show", () => window.showInactive());
  // Once the user clicks away from the "Other" field's window, the overlay stops taking focus again.
  window.on("blur", () => window.setFocusable(false));
  // Alt+F4 while typing in an "Other" field would close it, leaving nothing for Show to bring back.
  // It closes only when Agent Monitor quits.
  window.on("close", (event) => {
    if (!quitting) event.preventDefault();
  });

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
function setKeyboardFocus(wanted: boolean): boolean {
  if (!overlay) return false;
  if (wanted) {
    // A click into the field just before the overlay was hidden mustn't give focus to a field the user can't see.
    if (!shown) return false;
    overlay.setFocusable(true);
    overlay.focus();
  } else {
    // So keys typed next don't go to the overlay, whose field has gone.
    if (overlay.isFocused()) overlay.blur();
    overlay.setFocusable(false);
  }
  return wanted;
}

/**
 * Clicks go to the window underneath, except over a Session Card while the overlay is shown.
 * forward sends the renderer mouse moves even while clicks go through, so it can tell when the
 * pointer reaches a Session Card. A hidden overlay needs none.
 */
function applyClickThrough() {
  if (!overlay) return;
  if (shown) overlay.setIgnoreMouseEvents(!pointerOverContent, { forward: true });
  else overlay.setIgnoreMouseEvents(true);
}

/**
 * Shows or hides the overlay, without taking keyboard focus from the app the user is in.
 *
 * Hidden means see-through and letting every click through, not hide(): after hide() and
 * showInactive(), Windows still sends the overlay's clicks to it, but Chromium drops every mouse
 * press (only the release reaches the page), so no button on it works until it next takes focus.
 */
function setShown(wanted: boolean) {
  shown = wanted;
  if (overlay) {
    // So keys typed next can't go to an "Other" field the user can no longer see.
    if (!wanted) setKeyboardFocus(false);
    overlay.setOpacity(wanted ? 1 : 0);
    applyClickThrough();
    // The pointer may have moved on or off a Session Card while the overlay was hidden.
    if (wanted) overlay.webContents.send(IPC.overlayShown);
  }
  updateTrayMenu();
}

const toggleShown = () => setShown(!shown);

function updateTrayMenu() {
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Show", enabled: !shown, click: () => setShown(true) },
      { label: "Hide", enabled: shown, click: () => setShown(false) },
      { type: "separator" },
      { label: "Quit Agent Monitor", click: () => app.quit() },
    ]),
  );
}

function createTray(hotkey: string | null) {
  const icon = nativeImage.createEmpty();
  for (const [size, scaleFactor] of [[16, 1], [24, 1.5], [32, 2]] as const) {
    icon.addRepresentation({ scaleFactor, width: size, height: size, buffer: drawTrayDot(size) });
  }
  tray = new Tray(icon);
  tray.setToolTip(hotkey ? `Agent Monitor: ${hotkey} shows and hides it` : "Agent Monitor");
  // A left click shows or hides the overlay too; a right click opens the menu.
  tray.on("click", toggleShown);
  updateTrayMenu();
}

/**
 * Registers the hotkey that shows and hides the overlay. If another app has it, or it isn't a
 * key combination Electron knows, the overlay runs without it: the tray icon still shows and hides it.
 */
function registerHotkey(hotkey: string, settingsFile: string): boolean {
  let registered = false;
  try {
    registered = globalShortcut.register(hotkey, toggleShown);
  } catch {
    // Electron throws on a key combination it can't read.
  }
  if (!registered) {
    void dialog.showMessageBox({
      type: "warning",
      title: "Agent Monitor",
      message: `Couldn't set up the hotkey ${hotkey}.`,
      detail:
        "Another app may be using it, or it isn't a key combination Agent Monitor understands. " +
        `To use another one, set "hotkey" in ${settingsFile} (see the README), then restart Agent Monitor. ` +
        "Until then, show and hide the overlay from its tray icon.",
    });
  }
  return registered;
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
  const settingsFile = path.join(app.getPath("userData"), "settings.json");
  const settingsResult = readSettings(settingsFile);
  if (!settingsResult.ok) fail(settingsResult.problem);
  const { hotkey } = settingsResult.settings;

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
    return typeof wanted === "boolean" ? setKeyboardFocus(wanted) : false;
  });
  ipcMain.on(IPC.pointerOverContent, (_event, over: unknown) => {
    if (typeof over !== "boolean") return;
    pointerOverContent = over;
    applyClickThrough();
  });
  // Where the pointer is only while it's over the shown overlay, so the page learns nothing about
  // the rest of the desktop.
  ipcMain.handle(IPC.pointerPosition, () => {
    if (!overlay || !shown) return null;
    const pointer = screen.getCursorScreenPoint();
    const content = overlay.getContentBounds();
    const x = pointer.x - content.x;
    const y = pointer.y - content.y;
    return x >= 0 && y >= 0 && x < content.width && y < content.height ? { x, y } : null;
  });
  ipcMain.on(IPC.contentHeight, (_event, height: unknown) => {
    if (typeof height !== "number" || !Number.isFinite(height)) return;
    contentHeight = Math.ceil(height);
    overlay?.setBounds(overlayBounds());
  });
  screen.on("display-metrics-changed", () => overlay?.setBounds(overlayBounds()));

  overlay = createOverlayWindow(core);
  createTray(registerHotkey(hotkey, settingsFile) ? hotkey : null);
  app.on("before-quit", () => {
    quitting = true;
    void core.close();
  });
  app.on("will-quit", () => globalShortcut.unregisterAll());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // The overlay has no other windows; it keeps running until quit from its tray icon or the terminal.
  app.on("window-all-closed", () => {});
  void app.whenReady().then(start);
}
