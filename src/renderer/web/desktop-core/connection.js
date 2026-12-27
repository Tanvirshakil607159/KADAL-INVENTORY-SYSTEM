// Browser version of src/main/database/connection.js: there is only the cloud, no local database.
const context = require('./context');

const noLocalDatabase = () => { throw new Error('The web version works only with the cloud database.'); };

module.exports = {
  getSupabase: () => context.getSupabase(),
  isCloudEnabled: () => true,
  // The cloud has no multi-step transactions; the services undo their own steps when one fails
  dbTransaction: (fn) => async (...args) => fn(...args),
  dbPrepare: noLocalDatabase,
  dbExec: noLocalDatabase,
  getDb: noLocalDatabase,
  getDbPath: noLocalDatabase,
  setCustomDbPath: noLocalDatabase,
  initSupabase: () => {},
  saveDatabase: () => {},
};
