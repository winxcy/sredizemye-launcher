import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

// While panels overlap during navigation, only the topmost dialog owns
// navigation until it closes, including when focus is inside a nested input.
const dialogs: HTMLElement[] = [];

/**
 * Provides desktop-grade modal accessibility:
 * - Closes on Escape (via stable ref so parent re-renders never steal focus)
 * - Moves focus into the dialog on open (to initialFocusRef or first visible focusable element)
 * - Traps Tab / Shift+Tab strictly inside the dialog
 * - Restores focus to the triggering element on close
 */
export function useDialogA11y(
  open: boolean,
  onClose: () => void,
  containerRef: RefObject<HTMLElement | null>,
  initialFocusRef?: RefObject<HTMLElement | null>,
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const initialFocusRefHolder = useRef(initialFocusRef);
  initialFocusRefHolder.current = initialFocusRef;

  useEffect(() => {
    if (!open) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    const container = containerRef.current;
    if (!container) return;
    dialogs.push(container);
    const isTop = () => dialogs.at(-1) === container;

    const getVisibleFocusables = (root: HTMLElement): HTMLElement[] =>
      Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.getClientRects().length > 0 && !el.matches(':disabled, [tabindex="-1"]') &&
          !el.closest('[inert], [aria-hidden=true]') && getComputedStyle(el).visibility === 'visible',
      );

    const focusInitial = () => {
      if (!isTop()) return;
      const preferred = initialFocusRefHolder.current?.current;
      // A visible fixed-position surface has no offsetParent in Chromium.
      if (preferred && preferred.getClientRects().length) {
        preferred.focus();
        return;
      }
      const focusables = getVisibleFocusables(container);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        container.focus();
      }
    };

    const rafId = requestAnimationFrame(focusInitial);

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTop() || e.defaultPrevented || e.isComposing) return;
      if (e.key === 'Escape') {
        if (e.repeat) return;
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (e.key === 'Tab') {
        const focusables = getVisibleFocusables(container);
        if (focusables.length === 0) {
          e.preventDefault();
          container.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === container || active === first || !container.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!active || active === last || !container.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', onKeyDown, true);
      const restore = isTop();
      dialogs.splice(dialogs.lastIndexOf(container), 1);
      if (restore && previouslyFocused && typeof previouslyFocused.focus === 'function' && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [open, containerRef]);
}
