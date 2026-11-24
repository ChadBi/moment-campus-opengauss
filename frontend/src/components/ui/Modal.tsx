import React, { useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  closeDisabled?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

const sizeStyles: Record<NonNullable<ModalProps['size']>, string> = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-2xl',
};

const focusableSelector = 'button, a[href], input, select, textarea, [tabindex]';

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  children,
  footer,
  closeDisabled = false,
  size = 'md',
}) => {
  const titleId = useId();
  const overlayRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const previousFocus = document.activeElement;
    const keepFocusInside = (event: FocusEvent) => {
      const overlays = document.querySelectorAll('[data-app-modal]');
      if (overlays[overlays.length - 1] !== overlayRef.current) return;
      if (event.target instanceof Node && !panelRef.current?.contains(event.target)) {
        panelRef.current?.focus({ preventScroll: true });
      }
    };
    panelRef.current?.focus({ preventScroll: true });
    document.addEventListener('focusin', keepFocusInside);

    return () => {
      document.removeEventListener('focusin', keepFocusInside);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return createPortal(
    <div
      ref={overlayRef}
      data-app-modal
      className="fixed inset-0 z-50 grid place-items-center bg-ink/[0.45] p-3 sm:p-5"
      onClick={(event) => {
        if (event.target === event.currentTarget && !closeDisabled) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : '对话框'}
        tabIndex={-1}
        className={`flex max-h-[calc(100dvh-1.5rem)] min-h-0 w-full flex-col overflow-hidden rounded-[16px] border border-line bg-paper outline-none shadow-modal motion-safe:animate-modal-in sm:max-h-[calc(100dvh-2.5rem)] ${sizeStyles[size]}`}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (!closeDisabled) onClose();
          }
          if (event.key !== 'Tab') return;

          const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(focusableSelector))
            .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length > 0);
          const first = focusable[0];
          const last = focusable.at(-1);
          const focused = document.activeElement;
          if (!first) {
            event.preventDefault();
          } else if (focused === event.currentTarget || (event.shiftKey ? focused === first : focused === last)) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          }
        }}
      >
        {title && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-2.5 sm:px-5">
            <h2 id={titleId} className="font-display text-lg font-bold text-ink">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              disabled={closeDisabled}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-[10px] text-ink-sub transition-colors hover:bg-paper-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-lake disabled:opacity-40"
              aria-label="关闭"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          {children}
        </div>
        {footer && <div className="shrink-0 border-t border-line px-4 py-3 sm:px-5">{footer}</div>}
      </div>
    </div>,
    document.getElementById('root') ?? document.body,
  );
};
