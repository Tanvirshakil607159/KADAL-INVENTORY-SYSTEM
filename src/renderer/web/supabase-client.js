import { createClient } from '@supabase/supabase-js';

let supabase = null;
let linkConnection = null; // from the ?u=&k= of an old printed QR code, for this page view only

const newClient = (url, key) => createClient(url, key, { auth: { persistSession: false } });

// Old challan QR codes carry the database address in the link. It is accepted only for looking up
// that challan: a link must never decide which database the login page sends a password to.
function getLinkConnection() {
  const { pathname, hash, search } = window.location;
  if (!/\/challan\//.test(pathname) && !/\/challan\//.test(hash)) return null;
  const inHash = hash.indexOf('?') === -1 ? '' : hash.slice(hash.indexOf('?'));
  for (const query of [search, inHash]) {
    const params = new URLSearchParams(query);
    if (params.get('u') && params.get('k')) return { url: params.get('u'), key: params.get('k') };
  }
  return null;
}

/** The connection saved on this browser, or the one read from config.json. */
export function getConnection() {
  const pairs = [
    [localStorage.getItem('supabase_url'), localStorage.getItem('supabase_key')],
    [sessionStorage.getItem('temp_supabase_url'), sessionStorage.getItem('temp_supabase_key')],
  ];
  const [url, key] = pairs.find(([u, k]) => u && k) || [null, null];
  return { url, key };
}

export function getSupabase() {
  if (supabase) return supabase;
  const { url, key } = getConnection();
  if (url && key) {
    supabase = newClient(url, key);
    return supabase;
  }
  if (!linkConnection) {
    const link = getLinkConnection();
    if (link) linkConnection = newClient(link.url, link.key);
  }
  return getLinkConnection() ? linkConnection : null;
}

export function initSupabase(url, key) {
  localStorage.setItem('supabase_url', url);
  localStorage.setItem('supabase_key', key);
  supabase = newClient(url, key);
  return supabase;
}

export function clearConnection() {
  for (const name of ['supabase_url', 'supabase_key']) {
    localStorage.removeItem(name);
    sessionStorage.removeItem(`temp_${name}`);
  }
  supabase = null;
}

/** Read the connection published with the website, unless this browser already has one. */
export async function loadPublishedConfig() {
  if (getConnection().url) return;
  for (const cfgUrl of ['./config.json', '/config.json']) {
    try {
      const res = await fetch(cfgUrl);
      if (!res.ok) continue;
      const cfg = await res.json();
      if (cfg?.supabase_url && cfg?.supabase_key) {
        sessionStorage.setItem('temp_supabase_url', cfg.supabase_url);
        sessionStorage.setItem('temp_supabase_key', cfg.supabase_key);
        return;
      }
    } catch (e) {}
  }
}

export async function ensureRendererSupabase() {
  if (!getConnection().url) await loadPublishedConfig();
  return getSupabase();
}
