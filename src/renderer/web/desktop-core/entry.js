// The desktop app's own services, bundled for the browser by scripts/web-core-plugin.mjs.
// The web version therefore follows the same rules and does the same stock arithmetic as the
// desktop app; only the files in this folder differ.
const context = require('./context');
const SettingsRepo = require('./settings');
const { handlers } = require('./electron');
const { registerIpcHandlers } = require('../../../main/ipc-handlers');

registerIpcHandlers();

export function configure(options) {
  Object.assign(context, options);
}

/** Settings were saved by the page: read them again before the next action. */
export function settingsChanged() {
  SettingsRepo.forget();
}

/** Run one desktop action. Answers { success, data } or { success: false, error }, never throws. */
export async function invoke(channel, args) {
  const handler = handlers.get(channel);
  if (!handler) return { success: false, error: 'This is only available in the KADAL desktop app.' };
  try {
    if (!context.getSupabase()) throw new Error('Supabase not configured');
    await SettingsRepo.refresh();
  } catch (err) {
    return { success: false, error: err.message };
  }
  return handler(null, ...args);
}
