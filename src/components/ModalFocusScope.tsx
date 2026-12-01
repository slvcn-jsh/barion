import { useEffect, useRef } from 'react';

/** Scope browser keyboard focus to the named modal and restore its opener. */
export function ModalFocusScope({ visible, nativeID, onClose }: { visible: boolean; nativeID: string; onClose: () => void }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!visible || typeof document === 'undefined') return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let root: HTMLElement | null = null;
    const timer = window.setTimeout(() => {
      root = document.getElementById(nativeID);
      focusable()[0]?.focus();
    }, 0);
    function focusable() {
      return Array.from(root?.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])') ?? [])
        .filter((element) => !element.hasAttribute('disabled') && element.getAttribute('aria-hidden') !== 'true');
    }
    function keydown(event: KeyboardEvent) {
      if (!root) return;
      if (event.key === 'Escape') { event.preventDefault(); close.current(); return; }
      if (event.key !== 'Tab') return;
      const controls = focusable();
      if (!controls.length) { event.preventDefault(); root.focus(); return; }
      const index = controls.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey && index <= 0) { event.preventDefault(); controls[controls.length - 1].focus(); }
      else if (!event.shiftKey && (index === -1 || index === controls.length - 1)) { event.preventDefault(); controls[0].focus(); }
    }
    document.addEventListener('keydown', keydown);
    return () => { window.clearTimeout(timer); document.removeEventListener('keydown', keydown); previous?.focus(); };
  }, [visible, nativeID]);
  return null;
}
