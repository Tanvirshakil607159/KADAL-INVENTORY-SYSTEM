// Stands in for services that need the desktop app (files, printing, Excel, updates).
module.exports = new Proxy({}, {
  get(_target, name) {
    if (typeof name !== 'string' || name === '__esModule' || name === 'then') return undefined;
    return () => { throw new Error('This is only available in the KADAL desktop app.'); };
  },
});
