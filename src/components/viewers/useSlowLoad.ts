'use client';

import { useEffect, useState } from 'react';

/**
 * Returns true once `active` has stayed true for longer than `ms`
 * (default 3 s). Viewers use it to swap the loading skeleton for a
 * ProgressBar only on genuinely slow loads, so quick loads never flash.
 */
export function useSlowLoad(active: boolean, ms = 3000): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Resets the flag when the load ends.
      setSlow(false);
      return;
    }
    const id = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(id);
  }, [active, ms]);
  return slow;
}

export default useSlowLoad;
