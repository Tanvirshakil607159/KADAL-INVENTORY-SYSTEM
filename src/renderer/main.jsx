import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ErrorBoundary from './components/common/ErrorBoundary';
import './styles/index.css';
import './styles/themes.css';
import './styles/liquid-glass.css';
import WindowControls from './components/layout/WindowControls';
import SnowOverlay from './components/common/SnowOverlay';
import { webBridge } from './web/web-bridge';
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
  if (event.key === 'kadal_snow' || event.key === null) {
    useStore.getState().setSnowEnabled(localStorage.getItem('kadal_snow') !== 'false', false);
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
    const hasParams = new URLSearchParams(window.location.search).get('u') || 
                      (window.location.hash && new URLSearchParams(window.location.hash.substring(window.location.hash.indexOf('?'))).get('u'));
    
    if (!hasParams && !localStorage.getItem('supabase_url') && !sessionStorage.getItem('temp_supabase_url')) {
      try {
        console.log('[System] Pre-loading backend configuration...');
        const res = await fetch('/config.json');
        if (res.ok) {
          const config = await res.json();
          if (config.supabase_url && config.supabase_key) {
            sessionStorage.setItem('temp_supabase_url', config.supabase_url);
            sessionStorage.setItem('temp_supabase_key', config.supabase_key);
            console.log('[System] Backend configuration loaded successfully.');
          }
        }
      } catch (e) {
        console.warn('[System] Failed to pre-load config.json:', e);
      }
    }
  }

  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
      <SnowOverlay />
      <WindowControls />
    </React.StrictMode>
  );
}

init();
