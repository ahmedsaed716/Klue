import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Search, Terminal, Trash2 } from 'lucide-react';
import type { LogEntry, LogLevel } from '../../../shared/types';
import { api } from '../../lib/api';

type LevelFilter = 'all' | LogLevel;

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export function ConsolePanel() {
  const { t } = useTranslation();
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [level, setLevel] = useState<LevelFilter>('all');
  const [search, setSearch] = useState('');
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    void api.getLogs(400).then(({ logs: initial }) => {
      if (active) setLogs(initial);
    });

    const closeSse = api.openEvents((evt) => {
      if (evt.type === 'log' && evt.entry) {
        const entry = evt.entry as LogEntry;
        setLogs((prev) => {
          if (prev.some((x) => x.id === entry.id)) return prev;
          return [...prev.slice(-499), entry];
        });
      }
    });

    return () => {
      active = false;
      closeSse();
    };
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((line) => {
      if (level !== 'all' && LEVEL_RANK[line.level] < LEVEL_RANK[level]) return false;
      if (!q) return true;
      return (
        line.message.toLowerCase().includes(q) ||
        line.target.toLowerCase().includes(q) ||
        line.level.includes(q)
      );
    });
  }, [logs, level, search]);

  useEffect(() => {
    if (follow && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [filtered, follow]);

  const handleCopy = () => {
    const text = filtered
      .map((l) => `${l.at.slice(11, 23)} ${l.level.toUpperCase().padEnd(5)} [${l.target}] ${l.message}`)
      .join('\n');
    void navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleClear = async () => {
    await api.clearLogs();
    setLogs([]);
  };

  const levelColor = (lvl: LogLevel): string => {
    if (lvl === 'error') return 'var(--status-danger)';
    if (lvl === 'warn') return 'var(--status-warn)';
    if (lvl === 'info') return 'var(--brand-accent)';
    return 'var(--text-muted)';
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
          <h3 className="text-sm font-bold">{t('settings.console.title')}</h3>
          <span
            className="rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
            style={{ backgroundColor: 'var(--bg-raised)', color: 'var(--text-muted)' }}
          >
            {filtered.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={follow}
              onChange={(e) => setFollow(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[var(--brand-accent)]"
            />
            <span>{t('settings.console.follow')}</span>
          </label>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px solid var(--border-default)',
            }}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? t('settings.channels.copied') : t('settings.console.copy')}
          </button>
          <button
            type="button"
            onClick={() => void handleClear()}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-raised)',
              border: '1px solid var(--border-default)',
              color: 'var(--status-danger)',
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t('settings.console.clear')}
          </button>
        </div>
      </div>

      {/* Level filter pills + search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex flex-wrap rounded-xl p-1"
          style={{
            backgroundColor: 'var(--bg-raised)',
            border: '1px solid var(--border-default)',
          }}
        >
          {(
            [
              ['all', t('settings.console.all')],
              ['debug', 'Debug'],
              ['info', 'Info'],
              ['warn', t('settings.console.warnings')],
              ['error', t('settings.console.errors')],
            ] as const
          ).map(([lvl, label]) => {
            const active = level === lvl;
            return (
              <button
                key={lvl}
                type="button"
                onClick={() => setLevel(lvl)}
                className="rounded-lg px-2.5 py-1 text-xs font-bold transition cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--brand-primary)' : 'transparent',
                  color: active ? 'var(--brand-primary-fg)' : 'var(--text-secondary)',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-56">
          <Search
            className="pointer-events-none absolute top-1/2 start-2.5 h-3.5 w-3.5 -translate-y-1/2"
            style={{ color: 'var(--text-muted)' }}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('settings.console.searchPlaceholder')}
            className="w-full rounded-lg py-1.5 ps-8 pe-3 text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-input)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          />
        </div>
      </div>

      {/* Scrollable monospace log view */}
      <div
        ref={scrollRef}
        dir="ltr"
        className="h-80 overflow-y-auto rounded-xl p-3 font-mono text-[11px] leading-relaxed"
        style={{
          backgroundColor: 'var(--bg-page)',
          border: '1px solid var(--border-default)',
        }}
      >
        {filtered.length === 0 ? (
          <div className="py-12 text-center" style={{ color: 'var(--text-muted)' }}>
            {t('settings.console.empty')}
          </div>
        ) : (
          filtered.map((line) => (
            <div key={line.id} className="flex gap-2.5 py-0.5">
              <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>
                {line.at.slice(11, 23)}
              </span>
              <span
                className="w-11 shrink-0 font-bold uppercase"
                style={{ color: levelColor(line.level) }}
              >
                {line.level}
              </span>
              <span
                className="w-28 shrink-0 truncate"
                style={{ color: 'var(--text-muted)' }}
                title={line.target}
              >
                {line.target}
              </span>
              <span className="break-all" style={{ color: 'var(--text-primary)' }}>
                {line.message}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
