import { useEffect } from 'react';
import { todayStr } from './format.js';

// Half-filled forms are kept in this browser tab (sessionStorage), so a page reload —
// phone pull-to-refresh, the browser reloading a tab it put to sleep — does not make the
// client type everything again. A draft is only used on the day it was made.

export function readDraft(key) {
  try {
    const d = JSON.parse(window.sessionStorage.getItem(key) || 'null');
    return d && d.day === todayStr() ? d.data : null;
  } catch {
    return null;
  }
}

export function clearDraft(key) {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    /* storage blocked: nothing to clear */
  }
}

/** Save `data` under `key` while `enabled` (debounced a little). */
export function useDraft(key, data, enabled = true) {
  const json = JSON.stringify(data);
  useEffect(() => {
    if (!enabled) return undefined;
    const t = setTimeout(() => {
      try {
        window.sessionStorage.setItem(key, JSON.stringify({ day: todayStr(), data: JSON.parse(json) }));
      } catch {
        /* storage full / blocked: the form still works, it just is not kept */
      }
    }, 300);
    return () => clearTimeout(t);
  }, [key, json, enabled]);
}
