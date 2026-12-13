import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { BuddySnapshot, StepDetails } from "../shared/buddy";
import { IPC, type AgentMonitorApi } from "../shared/ipc";

const api: AgentMonitorApi = {
  getBuddies: () => ipcRenderer.invoke(IPC.getBuddies) as Promise<BuddySnapshot>,
  onBuddies(listener) {
    const handler = (_event: IpcRendererEvent, snapshot: BuddySnapshot) => listener(snapshot);
    ipcRenderer.on(IPC.buddiesChanged, handler);
    return () => {
      ipcRenderer.off(IPC.buddiesChanged, handler);
    };
  },
  getStepDetails: (sessionId, stepId) =>
    ipcRenderer.invoke(IPC.getStepDetails, sessionId, stepId) as Promise<StepDetails | null>,
  answerPermission: (holdId, answer) =>
    ipcRenderer.invoke(IPC.answerPermission, holdId, answer) as Promise<boolean>,
  answerQuestion: (holdId, answers) =>
    ipcRenderer.invoke(IPC.answerQuestion, holdId, answers) as Promise<boolean>,
  jumpBack: (sessionId) => ipcRenderer.invoke(IPC.jumpBack, sessionId) as Promise<void>,
  setKeyboardFocus: (wanted) => ipcRenderer.invoke(IPC.keyboardFocus, wanted) as Promise<void>,
  setContentHeight: (height) => ipcRenderer.send(IPC.contentHeight, height),
};

contextBridge.exposeInMainWorld("agentMonitor", api);
