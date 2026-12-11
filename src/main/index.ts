// The Electron shell: one frameless, transparent, always-on-top window in the
// top-right corner of the primary monitor that never takes focus on its own,
// fed by the overlay core over IPC.
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, screen } from "electron";
import type { PermissionAnswer } from "../shared/buddy";
import { IPC } from "../shared/ipc";
import { readConfig } from "./config";
import { createOverlayCore, type DebugEntry, type OverlayCore } from "./core/overlay-core";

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
    // Clicking a Buddy or a Step must not take keyboard focus from the app the user is typing in.
    // When the overlay gets a text field (the "Other" answer), it'll make itself focusable while
    // that field is in use.
    focusable: false,
    // Shown with showInactive() below, so it never takes keyboard focus on its own.
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Keep rendering Buddy changes while another window has focus.
      backgroundThrottling: false,
    },
  });
  window.setAlwaysOnTop(true, "screen-saver");
  window.once("ready-to-show", () => window.showInactive());

  const unsubscribe = core.subscribe((snapshot) => {
    if (!window.isDestroyed()) window.webContents.send(IPC.buddiesChanged, snapshot);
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

const PERMISSION_ANSWERS: ReadonlySet<unknown> = new Set<PermissionAnswer>(["allow", "deny", "always-allow"]);

function isPermissionAnswer(value: unknown): value is PermissionAnswer {
  return PERMISSION_ANSWERS.has(value);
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
  const { port, secret, permissionHoldSeconds, debug } = result.config;

  const core = createOverlayCore({
    secret,
    permissionHoldMs: permissionHoldSeconds * 1000,
    debug: debug ? printDebugEntry : undefined,
  });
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

  ipcMain.handle(IPC.getBuddies, () => core.getBuddies());
  ipcMain.handle(IPC.getStepDetails, (_event, sessionId: unknown, stepId: unknown) =>
    typeof sessionId === "string" && typeof stepId === "number" ? core.getStepDetails(sessionId, stepId) : null,
  );
  ipcMain.handle(IPC.answerPermission, (_event, holdId: unknown, answer: unknown) =>
    typeof holdId === "number" && isPermissionAnswer(answer) ? core.answerPermission(holdId, answer) : false,
  );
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
