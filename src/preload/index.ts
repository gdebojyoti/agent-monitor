import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { BuddySnapshot } from "../shared/buddy";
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
  setContentHeight: (height) => ipcRenderer.send(IPC.contentHeight, height),
};

contextBridge.exposeInMainWorld("agentMonitor", api);
