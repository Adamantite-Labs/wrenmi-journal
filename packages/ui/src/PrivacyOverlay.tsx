import { useEffect, useState } from 'react';

import { pauseForCover, resumeAfterCover } from './audio-playback.js';
import { setCovered } from './cover.js';

export function useWindowFocused(): boolean {
  const [focused, setFocused] = useState(true);

  useEffect(() => {
    const focus = (): void => setFocused(true);
    const blur = (): void => setFocused(false);
    window.addEventListener('focus', focus);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('focus', focus);
      window.removeEventListener('blur', blur);
    };
  }, []);

  return focused;
}

export function PrivacyOverlay({ covered }: { covered: boolean }): React.JSX.Element | null {
  const focused = useWindowFocused();
  const hiding = !focused && covered;
  useEffect(() => {
    if (!hiding) return;
    pauseForCover();
    setCovered(true);
    return () => {
      setCovered(false);
      resumeAfterCover();
    };
  }, [hiding]);
  if (focused || !covered) return null;
  return <div className="privacy-overlay" aria-hidden="true" data-testid="privacy-overlay" />;
}
