import React, { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Gauge,
  Globe,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Palette,
  Radio,
  Settings,
  ShieldCheck,
  Sun,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import type { TelecomStatusResponse } from '../../shared/types';

interface LayoutProps {
  status: TelecomStatusResponse | null;
  children: React.ReactNode;
}

export function Layout({ status, children }: LayoutProps) {
  const { t } = useTranslation();
  const { brand, toggleBrand, mode, toggleMode, lang, toggleLang, isRtl } = useTheme();
  const { user, logout, canManage } = useAuth();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems = [
    { to: '/', label: t('nav.dashboard'), icon: LayoutDashboard, end: true },
    { to: '/analytics', label: t('nav.analytics'), icon: BarChart3, end: false },
    { to: '/speedtest', label: t('nav.speedTest'), icon: Gauge, end: false },
    ...(canManage ? [{ to: '/sophos', label: t('sophos.navLabel'), icon: ShieldCheck, end: false }] : []),
    { to: '/settings', label: t('nav.settings'), icon: Settings, end: false },
  ];

  const roleLabel = () => {
    const r = (user?.role ?? '').toLowerCase();
    if (r === 'super_admin') return t('header.roleSuperAdmin');
    if (r === 'admin') return t('header.roleAdmin');
    return t('header.roleViewer');
  };

  const initials = (user?.name ?? user?.email ?? 'U')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const pageTitle =
    location.pathname.startsWith('/sophos')
      ? t('sophos.title')
      : location.pathname.startsWith('/analytics')
      ? t('nav.analytics')
      : location.pathname.startsWith('/speedtest')
        ? t('nav.speedTest')
        : location.pathname.startsWith('/settings')
          ? t('nav.settings')
          : t('nav.dashboard');

  const CollapseIcon = isRtl
    ? collapsed
      ? ChevronLeft
      : ChevronRight
    : collapsed
      ? ChevronRight
      : ChevronLeft;

  const sidebarContent = (isMobile: boolean) => (
    <div
      className="flex h-full flex-col select-none"
      style={{
        backgroundColor: 'var(--sidebar-bg)',
        color: 'var(--sidebar-text)',
        borderInlineEnd: '1px solid var(--sidebar-border)',
      }}
    >
      {/* Logo / Brand Header */}
      <div
        className="flex h-16 items-center justify-between px-4 shrink-0"
        style={{ borderBottom: '1px solid var(--sidebar-border)' }}
      >
        <div className="flex items-center gap-2.5 overflow-hidden">
          <div
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg font-bold shadow-sm"
            style={{
              backgroundColor: 'var(--brand-primary)',
              color: 'var(--brand-primary-fg)',
            }}
          >
            <Radio className="h-5 w-5" />
          </div>
          {(!collapsed || isMobile) && (
            <div className="min-w-0">
              <div className="truncate text-sm font-bold tracking-tight text-white">
                {t('app.title')}
              </div>
              <div
                className="truncate text-[11px]"
                style={{ color: 'var(--sidebar-text-muted)' }}
              >
                {brand === 'paradigm' ? t('app.brandParadigm') : t('app.brandOdoo')}
              </div>
            </div>
          )}
        </div>
        {isMobile ? (
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="rounded-lg p-1.5 transition hover:bg-white/10"
            aria-label={t('modals.close')}
          >
            <X className="h-5 w-5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="hidden lg:flex rounded-lg p-1.5 transition hover:bg-white/10"
            title={collapsed ? t('nav.expand') : t('nav.collapse')}
            aria-label={collapsed ? t('nav.expand') : t('nav.collapse')}
          >
            <CollapseIcon className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 space-y-1 p-3 overflow-y-auto">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => setMobileOpen(false)}
              className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors"
              style={({ isActive }) => ({
                backgroundColor: isActive ? 'var(--sidebar-active-bg)' : 'transparent',
                color: isActive ? 'var(--sidebar-active-fg)' : 'var(--sidebar-text)',
              })}
              title={collapsed && !isMobile ? item.label : undefined}
            >
              <Icon className="h-4.5 w-4.5 shrink-0" />
              {(!collapsed || isMobile) && <span className="truncate">{item.label}</span>}
            </NavLink>
          );
        })}
      </nav>

      {/* Bottom Server Status Card */}
      <div
        className="p-3 shrink-0"
        style={{ borderTop: '1px solid var(--sidebar-border)' }}
      >
        <div
          className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs ${
            collapsed && !isMobile ? 'justify-center px-2' : ''
          }`}
          style={{ backgroundColor: 'var(--sidebar-hover)' }}
          title={
            status?.connected
              ? `${t('header.connected')} (${status.serverName ?? 'Klue'})`
              : status?.configured
                ? t('header.offline')
                : t('header.unconfigured')
          }
        >
          {status?.connected ? (
            <Wifi className="h-4 w-4 shrink-0" style={{ color: 'var(--status-ok)' }} />
          ) : (
            <WifiOff
              className="h-4 w-4 shrink-0"
              style={{ color: status?.configured ? 'var(--status-danger)' : 'var(--status-warn)' }}
            />
          )}
          {(!collapsed || isMobile) && (
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">
                {status?.connected
                  ? t('header.connected')
                  : status?.configured
                    ? t('header.offline')
                    : t('header.unconfigured')}
              </div>
              <div
                className="truncate text-[11px]"
                style={{ color: 'var(--sidebar-text-muted)' }}
              >
                {status?.version ? `Klue v${status.version}` : status?.klueHost || 'klue-server'}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen" style={{ backgroundColor: 'var(--bg-page)' }}>
      {/* Desktop Collapsible Sidebar */}
      <aside
        className={`hidden lg:block shrink-0 transition-all duration-200 ${
          collapsed ? 'w-[72px]' : 'w-64'
        }`}
      >
        <div className="sticky top-0 h-screen">{sidebarContent(false)}</div>
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative z-10 w-68 max-w-[82vw] h-full">{sidebarContent(true)}</div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Header */}
        <header
          className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 px-4 lg:px-6"
          style={{
            backgroundColor: 'var(--bg-card)',
            borderBottom: '1px solid var(--border-default)',
          }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="flex lg:hidden rounded-lg p-2 transition"
              style={{
                backgroundColor: 'var(--bg-raised)',
                color: 'var(--text-primary)',
              }}
              aria-label="Menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="truncate text-base sm:text-lg font-semibold tracking-tight">
              {pageTitle}
            </h1>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Brand Switcher (Odoo <-> Paradigm) */}
            <button
              type="button"
              onClick={toggleBrand}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-raised)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-default)',
              }}
              title={t('header.switchBrand')}
            >
              <Palette className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
              <span className="hidden sm:inline">
                {brand === 'odoo' ? t('app.brandOdoo') : t('app.brandParadigm')}
              </span>
            </button>

            {/* EN / AR Toggle */}
            <button
              type="button"
              onClick={toggleLang}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-raised)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-default)',
              }}
              title={t('header.language')}
            >
              <Globe className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
              <span>{lang === 'en' ? 'AR' : 'EN'}</span>
            </button>

            {/* Light / Dark Mode Toggle */}
            <button
              type="button"
              onClick={toggleMode}
              className="inline-flex items-center justify-center rounded-lg p-2 transition cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-raised)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-default)',
              }}
              title={mode === 'light' ? t('header.darkMode') : t('header.lightMode')}
              aria-label={mode === 'light' ? t('header.darkMode') : t('header.lightMode')}
            >
              {mode === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>

            {/* User Pill + Logout */}
            {user && (
              <div
                className="ms-1 flex items-center gap-2 rounded-lg ps-2 pe-1.5 py-1"
                style={{
                  backgroundColor: 'var(--bg-raised)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <div
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-xs font-bold"
                  style={{
                    backgroundColor: 'var(--brand-primary)',
                    color: 'var(--brand-primary-fg)',
                  }}
                >
                  {initials}
                </div>
                <div className="hidden md:block leading-tight max-w-[140px]">
                  <div className="truncate text-xs font-semibold">{user.name}</div>
                  <div className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    <span>{roleLabel()}</span>
                    {user.authSource === 'sso' && (
                      <span
                        className="rounded px-1 font-semibold"
                        style={{
                          backgroundColor: 'var(--brand-accent-subtle)',
                          color: 'var(--brand-accent)',
                        }}
                      >
                        {t('header.ssoBadge')}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="rounded-md p-1.5 transition hover:opacity-80 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                  title={t('header.logout')}
                  aria-label={t('header.logout')}
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        </header>

        {/* Page Content */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
}
