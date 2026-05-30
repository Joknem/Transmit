import { contextBridge } from "electron";

contextBridge.exposeInMainWorld("transmit", {
  version: "0.1.0",
  platform: process.platform
});
