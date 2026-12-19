import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useDialogA11y } from '../../hooks/useDialogA11y';

interface ConfirmProps {
  title: string;
  submit: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
  error?: string;
  children?: ReactNode;
}
export function AdminConfirm({ title, submit, busy, onClose, onConfirm, error, children }: ConfirmProps) {
  const ref = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useDialogA11y(
    true,
    () => {
      if (!busy) onClose();
    },
    ref,
    cancel,
  );
  return (
    <div
      className="ad-shade"
      onMouseDown={(e) => {
        if (!busy && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ad-confirm-title"
        className="ad-confirm"
      >
        <AlertTriangle size={23} />
        <h2 id="ad-confirm-title">{title}</h2>
        {children}
        {error && <p role="alert">{error}</p>}
        <div className="ad-controls">
          <button className="ad-button" type="button" ref={cancel} onClick={onClose} disabled={busy}>
            Отмена
          </button>
          <button className="ad-button ad-approve" type="button" disabled={busy} onClick={onConfirm}>
            {busy ? 'Выполняю…' : submit}
          </button>
        </div>
      </div>
    </div>
  );
}
export function useAdminSearch(ref: RefObject<HTMLInputElement | null>, clear: () => void) {
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      const field = ref.current;
      if (!field || e.defaultPrevented || e.isComposing || document.querySelector('[aria-modal=true]'))
        return;
      if (e.code === 'KeyF' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        field.focus();
        field.select();
      } else if (e.key === 'Escape' && e.target === field) {
        e.preventDefault();
        if (field.value) clear();
        else field.blur();
      }
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  }, [clear, ref]);
}

export function useSnapshotRefresh(profileId: string | undefined, enabled: boolean, lastCapture?: string) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const lastChecked = useRef(Date.now());
  useEffect(() => {
    lastChecked.current = Date.now();
    setError('');
  }, [lastCapture, profileId]);
  const refresh = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    lastChecked.current = Date.now();
    setLoading(true);
    try {
      const result = await window.sredizemye.adminRefreshSnapshot(profileId);
      setError(result.ok ? '' : result.error || 'Не удалось получить данные.');
    } catch {
      setError('Не удалось связаться с сервером.');
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }, [profileId]);
  useEffect(() => {
    if (!enabled) return;
    let timer = 0;
    const update = () => {
      if (
        Date.now() - lastChecked.current >= 20000 &&
        !document.hidden &&
        !document.querySelector('.ad-confirm')
      )
        void refresh();
      timer = window.setTimeout(update, Math.max(1000, 20000 - (Date.now() - lastChecked.current)));
    };
    update();
    return () => window.clearTimeout(timer);
  }, [enabled, refresh]);
  return { refresh, loading, error };
}
