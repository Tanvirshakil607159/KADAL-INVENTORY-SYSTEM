import { useEffect, useRef } from 'react';

const WAIT_MS = 1500; // one saved challan changes several tables: reload once, not once per table

/**
 * Reload a screen quietly when another PC changes one of the given cloud tables.
 * `reload` is called with { silent: true } so the page can skip its loading spinner.
 */
export default function useCloudRefresh(tables, reload) {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const tableKey = tables.join(',');

  useEffect(() => {
    const subscribe = window.kadal?.cloud?.onDataChanged;
    if (!subscribe) return undefined;
    const wanted = tableKey.split(',');
    let timer = null;
    const unsubscribe = subscribe((change) => {
      if (!wanted.includes(change?.table)) return;
      clearTimeout(timer);
      timer = setTimeout(() => reloadRef.current({ silent: true }), WAIT_MS);
    });
    return () => {
      clearTimeout(timer);
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [tableKey]);
}
