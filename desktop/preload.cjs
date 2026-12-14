const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("mediaLibrary", {
  call: (command, parameters = {}) =>
    ipcRenderer.invoke("media:call", command, parameters),
  window: (action) => ipcRenderer.invoke("media:window", action),
  reportUiState: (response) => ipcRenderer.invoke("media:ui-state", response),
  subscribe: (callback) => {
    if (typeof callback !== "function") throw new Error("订阅回调无效。");
    const listener = (_event, message) => callback(message);
    ipcRenderer.on("media:event", listener);
    return () => ipcRenderer.removeListener("media:event", listener);
  },
});
