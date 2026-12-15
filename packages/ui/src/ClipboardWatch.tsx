import { useEffect } from 'react';

import { isUnguardedCopy } from './copy.js';
import { copyStarting, noteCopy } from './transport.js';

export function ClipboardWatch(): null {
  useEffect(() => {
    const onCopy = (): void => {
      if (isUnguardedCopy()) return;
      copyStarting();
      setTimeout(noteCopy, 0);
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
    };
  }, []);

  return null;
}
