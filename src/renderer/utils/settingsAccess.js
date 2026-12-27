// May this user change the given Settings tab? A right given for the single tab wins;
// otherwise the general Settings right decides. (Same rule that decides which tabs are shown.)
export function canEditSettingsTab(user, tabId) {
  if ((user?.roleName || user?.role_name) === 'Super Admin') return true;
  let perms = user?.permissions || {};
  if (typeof perms === 'string') {
    try { perms = JSON.parse(perms) || {}; } catch (e) { perms = {}; }
  }
  const granted = (value) => value === 'rw' || value === true;
  const key = `settings_${tabId}`;
  return Object.hasOwn(perms, key) ? granted(perms[key]) : granted(perms.settings);
}
