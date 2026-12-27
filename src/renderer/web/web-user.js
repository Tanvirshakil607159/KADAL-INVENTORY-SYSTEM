// The user logged in on this page (kept for the browser tab only)
export function getWebUser() {
  try {
    const raw = sessionStorage.getItem('kadal_user');
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

// Returns a module whose every method answers with a clear "desktop only" error instead of
// leaving the page to crash on `undefined`.
export function desktopOnly(label) {
  return new Proxy({}, {
    get(_target, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      if (prop.startsWith('on')) return () => () => {};
      return () => Promise.resolve({ success: false, error: `${label} is only available in the KADAL desktop app.` });
    },
  });
}
