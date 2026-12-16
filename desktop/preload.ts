import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("vibeDesktop", {
  info: () => ipcRenderer.invoke("canvas:info"),
  openBundle: () => ipcRenderer.invoke("canvas:open-bundle"),
  saveBundle: (documentId: string) => ipcRenderer.invoke("canvas:save-bundle", documentId),
  checkSourceFiles: (documentId: string, sourceId: string) => ipcRenderer.invoke("canvas:check-source-files", documentId, sourceId),
  onCommand: (callback: (name: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, name: string) => callback(name);
    ipcRenderer.on("canvas:command", listener);
    return () => ipcRenderer.removeListener("canvas:command", listener);
  },
  onDocument: (callback: (id: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, id: string) => callback(id);
    ipcRenderer.on("canvas:document", listener);
    return () => ipcRenderer.removeListener("canvas:document", listener);
  },
});
