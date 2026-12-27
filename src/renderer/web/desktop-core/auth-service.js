// Browser version of the auth service: the user is the one logged in on this page.
const context = require('./context');

module.exports = {
  getCurrentUser: () => context.getWebUser(),
  hasPermission(module, level = 'r') {
    const user = context.getWebUser();
    if (!user) return false;
    if (user.roleName === 'Super Admin') return true;
    let perms = user.permissions || {};
    if (typeof perms === 'string') { try { perms = JSON.parse(perms) || {}; } catch (e) { perms = {}; } }
    const value = perms[module];
    if (value === true || value === 'rw') return true;
    return level === 'r' && value === 'r';
  },
};
