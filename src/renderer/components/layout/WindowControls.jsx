import React, { useEffect, useState } from 'react';
import { X, Minus, Plus } from 'lucide-react';

/* macOS-style traffic lights for the frameless desktop window.
   They drive the real window through preload; the browser build renders nothing. */
export default function WindowControls() {
  const win = window.kadal?.window;
  const [focused, setFocused] = useState(() => document.hasFocus());

  useEffect(() => {
    if (!win) return undefined;
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, [win]);

  if (!win) return null;

  return (
    <>
      <div className="window-drag no-print" aria-hidden="true" />
      <div className={`window-controls no-print ${focused ? '' : 'is-blurred'}`} role="group" aria-label="Window">
        <button type="button" className="window-light close" onClick={() => win.close()} aria-label="Close window" title="Close"><X strokeWidth={3.5} /></button>
        <button type="button" className="window-light minimize" onClick={() => win.minimize()} aria-label="Minimize window" title="Minimize"><Minus strokeWidth={4} /></button>
        <button type="button" className="window-light zoom" onClick={() => win.toggleMaximize()} aria-label="Maximize or restore window" title="Maximize / Restore"><Plus strokeWidth={4} /></button>
      </div>
    </>
  );
}
