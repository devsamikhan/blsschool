import React, { useEffect, useRef } from 'react';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  id?: string;
  name?: string;
  resultCount?: number;
  totalCount?: number;
  showResultCount?: boolean;
  /** Enables `/` keyboard shortcut to focus this search bar when not typing in an input or modal. */
  enableShortcut?: boolean;
  /** Pressing Escape clears non-empty search text (stopping propagation so modals don't close). */
  clearOnEscape?: boolean;
  onEnter?: () => void;
  accentColor?: 'indigo' | 'emerald' | 'slate';
  className?: string;
  inputClassName?: string;
  autoFocus?: boolean;
}

export const SearchBar = React.forwardRef<HTMLInputElement, SearchBarProps>(
  function SearchBar(
    {
      value,
      onChange,
      placeholder = 'Search...',
      ariaLabel,
      id,
      name,
      resultCount,
      totalCount,
      showResultCount = false,
      enableShortcut = false,
      clearOnEscape = true,
      onEnter,
      accentColor = 'indigo',
      className,
      inputClassName,
      autoFocus = false,
    },
    forwardedRef
  ) {
    const internalRef = useRef<HTMLInputElement>(null);

    const setRefs = (el: HTMLInputElement | null) => {
      internalRef.current = el;
      if (typeof forwardedRef === 'function') {
        forwardedRef(el);
      } else if (forwardedRef) {
        forwardedRef.current = el;
      }
    };

    useEffect(() => {
      if (!enableShortcut) return;
      const handleGlobalSlash = (e: KeyboardEvent) => {
        if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        ) {
          return;
        }
        // Do not steal focus if a modal/dialog is open above the page
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
          return;
        }
        e.preventDefault();
        internalRef.current?.focus();
        internalRef.current?.select();
      };
      window.addEventListener('keydown', handleGlobalSlash);
      return () => window.removeEventListener('keydown', handleGlobalSlash);
    }, [enableShortcut]);

    const hasValue = value.trim().length > 0;
    const showBadge = Boolean(showResultCount && hasValue && typeof resultCount === 'number');
    const showSlashHint = Boolean(enableShortcut && !hasValue);

    const focusClasses =
      accentColor === 'emerald'
        ? 'focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 dark:focus:border-emerald-400'
        : accentColor === 'slate'
        ? 'focus:border-slate-500 focus:ring-2 focus:ring-slate-500/20 dark:focus:border-slate-400'
        : 'focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:focus:border-indigo-400';

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Escape' && clearOnEscape && value.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        onChange('');
        return;
      }
      if (e.key === 'Enter' && onEnter) {
        onEnter();
      }
    };

    return (
      <div className={cn('relative w-full min-w-0', className)}>
        <Search
          className="absolute start-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 dark:text-slate-500 pointer-events-none"
          aria-hidden="true"
        />
        <input
          ref={setRefs}
          id={id}
          name={name}
          type="search"
          autoFocus={autoFocus}
          enterKeyHint="search"
          aria-label={ariaLabel || placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className={cn(
            'w-full h-11 min-h-[44px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl ps-10 text-base sm:text-sm not-italic font-medium text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none transition-all [&::-webkit-search-cancel-button]:hidden',
            showBadge ? 'pe-28 sm:pe-32' : hasValue || showSlashHint ? 'pe-12' : 'pe-4',
            focusClasses,
            inputClassName
          )}
        />

        {/* Right accessory stack: Live match count / keyboard hint / 44px clear button */}
        <div className="absolute end-0 inset-y-0 flex items-center gap-1 pe-1 pointer-events-none">
          {showBadge && (
            <span
              aria-live="polite"
              className="px-2 py-0.5 rounded-md text-[11px] font-bold tabular-nums bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/70 whitespace-nowrap"
            >
              {typeof totalCount === 'number' ? `${resultCount}/${totalCount}` : `${resultCount}`}
            </span>
          )}

          {showSlashHint && (
            <kbd
              aria-hidden="true"
              className="hidden md:inline-flex items-center justify-center h-6 min-w-[24px] px-1.5 me-2 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400"
            >
              /
            </kbd>
          )}

          {value.length > 0 && (
            <button
              type="button"
              data-compact="true"
              onClick={() => {
                onChange('');
                internalRef.current?.focus();
              }}
              aria-label="Clear search"
              title="Clear search (Esc)"
              className="pointer-events-auto h-11 w-11 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/80 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <X className="h-4 w-4 shrink-0" />
            </button>
          )}
        </div>
      </div>
    );
  }
);
