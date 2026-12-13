import { useEffect, useState } from 'react';

// The video, snow and character previews should share a single rendering lifecycle.
export function useWindowActive(): boolean {
  const [active, setActive] = useState(() => typeof document !== 'undefined' && !document.hidden && document.hasFocus());

  useEffect(() => {
    const onFocus = () => setActive(!document.hidden);
    const onBlur = () => setActive(false);
    const onVisibilityChange = () => setActive(!document.hidden && document.hasFocus());
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    onVisibilityChange();
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  return active;
}
