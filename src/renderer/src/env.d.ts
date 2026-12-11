import type { AgentMonitorApi } from "../../shared/ipc";

declare global {
  interface Window {
    agentMonitor: AgentMonitorApi;
  }
}
