// Collects the handlers that ipc-handlers.js registers, so the web page can call them directly.
const handlers = new Map();

module.exports = {
  handlers,
  ipcMain: {
    handle: (channel, fn) => handlers.set(channel, fn),
    removeHandler: (channel) => handlers.delete(channel),
  },
  app: { getVersion: () => 'web' },
};
