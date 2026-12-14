import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { SessionCardSnapshot, StepDetails } from "../shared/session-card";
import { IPC, type AgentMonitorApi } from "../shared/ipc";

const api: AgentMonitorApi = {
  getSessionCards: () => ipcRenderer.invoke(IPC.getSessionCards) as Promise<SessionCardSnapshot>,
  onSessionCards(listener) {
    const handler = (_event: IpcRendererEvent, snapshot: SessionCardSnapshot) => listener(snapshot);
    ipcRenderer.on(IPC.sessionCardsChanged, handler);
    return () => {
      ipcRenderer.off(IPC.sessionCardsChanged, handler);
    };
  },
  getStepDetails: (sessionId, stepId) =>
    ipcRenderer.invoke(IPC.getStepDetails, sessionId, stepId) as Promise<StepDetails | null>,
  answerPermission: (holdId, answer) =>
    ipcRenderer.invoke(IPC.answerPermission, holdId, answer) as Promise<boolean>,
  answerQuestion: (holdId, answers) =>
    ipcRenderer.invoke(IPC.answerQuestion, holdId, answers) as Promise<boolean>,
  dismiss: (sessionId) => ipcRenderer.invoke(IPC.dismiss, sessionId) as Promise<boolean>,
  jumpBack: (sessionId) => ipcRenderer.invoke(IPC.jumpBack, sessionId) as Promise<void>,
  setKeyboardFocus: (wanted) => ipcRenderer.invoke(IPC.keyboardFocus, wanted) as Promise<boolean>,
  setPointerOverContent: (over) => ipcRenderer.send(IPC.pointerOverContent, over),
  onShown(listener) {
    const handler = () => listener();
    ipcRenderer.on(IPC.overlayShown, handler);
    return () => {
      ipcRenderer.off(IPC.overlayShown, handler);
    };
  },
  getPointerPosition: () => ipcRenderer.invoke(IPC.pointerPosition) as Promise<{ x: number; y: number } | null>,
  setContentHeight: (height) => ipcRenderer.send(IPC.contentHeight, height),
};

contextBridge.exposeInMainWorld("agentMonitor", api);
