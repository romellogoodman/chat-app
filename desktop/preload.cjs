// Tells the page it's inside the desktop app, so its top bar leaves room for the traffic lights
// (src/app/layout.tsx turns this into data-desktop on <html>). Sandboxed preload, so CommonJS.
const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("chatAppDesktop", { platform: process.platform });
