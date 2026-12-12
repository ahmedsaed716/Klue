import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AuthConfigResponse, AuthUser } from '../../shared/types';
import { api, getStoredToken, setStoredToken } from '../lib/api';

interface AuthContextValue {
  user: AuthUser | null;
  authConfig: AuthConfigResponse | null;
  loading: boolean;
  canView: boolean;
  canManage: boolean;
  isAdmin: boolean;
  login: (email: string, password: string) => Promise<void>;
  loginWithSsoToken: (token: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authConfig, setAuthConfig] = useState<AuthConfigResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const loadSession = useCallback(async () => {
    try {
      // Support SSO handoff from HR Portal via ?sso_token=<jwt>
      const url = new URL(window.location.href);
      const ssoParam = url.searchParams.get('sso_token');
      if (ssoParam && ssoParam.trim()) {
        setStoredToken(ssoParam.trim());
        url.searchParams.delete('sso_token');
        window.history.replaceState({}, '', url.toString());
      }

      const cfg = await api.getAuthConfig();
      setAuthConfig(cfg);

      const token = getStoredToken();
      if (!token) {
        setUser(null);
        return;
      }

      const { user: me } = await api.getMe();
      setUser(me);
    } catch {
      setStoredToken(null);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const login = async (email: string, password: string) => {
    const res = await api.login(email, password);
    setStoredToken(res.token);
    setUser(res.user);
  };

  const loginWithSsoToken = async (token: string) => {
    setStoredToken(token.trim());
    try {
      const { user: me } = await api.getMe();
      setUser(me);
    } catch (err) {
      setStoredToken(null);
      setUser(null);
      throw err;
    }
  };

  const logout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setStoredToken(null);
    setUser(null);
  };

  const role = (user?.role ?? '').toLowerCase();
  const isAdmin = role === 'super_admin' || role === 'admin';
  const canManage = isAdmin || Boolean(user?.permissions.includes('telecom_manage'));
  const canView = canManage || Boolean(user?.permissions.includes('telecom_view'));

  return (
    <AuthContext.Provider
      value={{
        user,
        authConfig,
        loading,
        canView,
        canManage,
        isAdmin,
        login,
        loginWithSsoToken,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
