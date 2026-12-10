'use client';

import { FiSun, FiMonitor, FiMoon } from 'react-icons/fi';
import { useTheme } from '@/components/ThemeProvider';
import { useTranslation } from '@/components/LanguageProvider';

const OPTIONS = [
  { value: 'light', icon: FiSun,     labelKey: 'shell.themeLight' },
  { value: 'auto',  icon: FiMonitor, labelKey: 'shell.themeAuto' },
  { value: 'dark',  icon: FiMoon,    labelKey: 'shell.themeDark' },
];

// Three-position slider: light / auto / dark. The thumb slides under the
// selected icon; clicking any position (or using the arrow keys) selects it.
export default function ThemeSwitch({ size = 'md' }) {
  const { preference, setTheme } = useTheme();
  const { t } = useTranslation();

  const seg = size === 'sm' ? 24 : 30;
  const icon = size === 'sm' ? 12 : 14;
  const pad = 3;
  const index = Math.max(0, OPTIONS.findIndex((o) => o.value === preference));

  const onKeyDown = (e) => {
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = Math.min(OPTIONS.length - 1, index + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = Math.max(0, index - 1);
    if (next === null) return;
    e.preventDefault();
    setTheme(OPTIONS[next].value);
    e.currentTarget.querySelectorAll('[role="radio"]')[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={t('shell.theme')}
      onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'relative',
        display: 'inline-flex',
        padding: pad,
        borderRadius: 99,
        background: 'var(--surface-2)',
        border: '1px solid var(--border)',
        flexShrink: 0,
      }}
    >
      <div
        aria-hidden
        style={{
          position: 'absolute',
          top: pad,
          left: pad,
          width: seg,
          height: seg,
          borderRadius: 99,
          background: 'var(--accent)',
          boxShadow: '0 1px 4px rgba(0,0,0,.2)',
          transform: `translateX(${index * seg}px)`,
          transition: 'transform 200ms',
        }}
      />
      {OPTIONS.map(({ value, icon: Icon, labelKey }, i) => {
        const active = i === index;
        const label = t(labelKey);
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={label}
            title={label}
            tabIndex={active ? 0 : -1}
            onClick={() => setTheme(value)}
            style={{
              position: 'relative',
              width: seg,
              height: seg,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: 'none',
              borderRadius: 99,
              background: 'transparent',
              cursor: 'pointer',
              color: active ? '#fff' : 'var(--text-3)',
              transition: 'color 200ms',
              padding: 0,
            }}
          >
            <Icon size={icon} />
          </button>
        );
      })}
    </div>
  );
}
