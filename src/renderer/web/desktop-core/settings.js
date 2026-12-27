// Browser version of the settings repository: reads and writes the shared cloud settings.
const context = require('./context');

const FRESH_MS = 5000;
let cache = {};
let loadedAt = 0;

const SettingsRepo = {
  async refresh(force = false) {
    if (!force && Date.now() - loadedAt < FRESH_MS) return;
    const { data, error } = await context.getSupabase().from('settings').select('key, value').order('key').limit(1000);
    if (error) throw error;
    cache = Object.fromEntries((data || []).map(r => [r.key, r.value]));
    loadedAt = Date.now();
  },
  forget() { loadedAt = 0; },
  async getAll() {
    await this.refresh(true);
    return { ...cache };
  },
  get(key) {
    return cache[key] ?? null;
  },
  async set(key, value) {
    const { error } = await context.getSupabase().from('settings')
      .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw new Error(`The setting "${key}" could not be saved: ${error.message}`);
    cache[key] = value;
  },
  setLocal() {},
  async setBulk(settings) {
    for (const [key, value] of Object.entries(settings)) await this.set(key, value);
  },
};

module.exports = SettingsRepo;
