import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ErrorBoundary from './components/common/ErrorBoundary';
import './styles/index.css';
import './styles/themes.css';
import './styles/liquid-glass.css';
import WindowControls from './components/layout/WindowControls';
import { webBridge } from './web/web-bridge';
import { loadPublishedConfig } from './web/supabase-client';
import useStore from './store/useStore';
import { THEME_STORAGE_KEY, readTheme } from './theme';
import { MOTION_STORAGE_KEY, readMotion } from './motion';

window.addEventListener('storage', (event) => {
  if (event.key === THEME_STORAGE_KEY || event.key === null) {
    useStore.getState().setTheme(readTheme(), false);
  }
  if (event.key === MOTION_STORAGE_KEY || event.key === null) {
    useStore.getState().setMotionEnabled(readMotion(), false);
  }
});

// The desktop app draws its own macOS-style title bar; the browser build keeps the browser's.
if (window.kadal?.window) document.documentElement.classList.add('is-desktop');

// Inject web bridge if running in browser
if (!window.kadal) {
  console.log('[System] Initializing Web Bridge...');
  window.kadal = webBridge;
}

async function init() {
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    await loadPublishedConfig();
  }

  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
      <WindowControls />
    </React.StrictMode>
  );
}

init();
