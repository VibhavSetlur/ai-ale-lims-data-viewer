'use client';

import { useEffect, useState } from 'react';

/**
 * Returns a debounced copy of `value` that only catches up after `delay` ms
 * have passed without `value` changing. Used to keep search/filter inputs
 * from re-querying on every keystroke (default 250 ms).
 */
export function useDebouncedValue<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState<T>(value);
  useEffect(() => {
    if (delay <= 0) {
      setDebounced(value);
      return;
    }
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

export default useDebouncedValue;
