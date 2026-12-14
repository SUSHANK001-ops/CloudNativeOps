import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AuthResponse, UserDto } from '@taskflow/shared-types';
import { useQueryClient } from '@tanstack/react-query';
import { api, refreshSession, setAccessToken, setSessionListener } from './api';

type Status = 'loading' | 'authenticated' | 'anonymous';

interface AuthContextValue {
  status: Status;
  user: UserDto | null;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, displayName: string) => Promise<void>;
  logout: () => Promise<void>;
  applySession: (auth: AuthResponse) => void;
  setUser: (user: UserDto) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUser] = useState<UserDto | null>(null);
  const queryClient = useQueryClient();

  const applySession = useCallback((auth: AuthResponse) => {
    setAccessToken(auth.accessToken);
    setUser(auth.user);
    setStatus('authenticated');
  }, []);

  useEffect(() => {
    setSessionListener((auth) => {
      if (auth) {
        setUser(auth.user);
        setStatus('authenticated');
      } else {
        setUser(null);
        setStatus('anonymous');
        queryClient.clear();
      }
    });
    // Restore the session from the HttpOnly refresh cookie, if any.
    void refreshSession().then((auth) => {
      if (!auth) setStatus('anonymous');
    });
  }, [queryClient]);

  // Renew the access token a minute before it expires while the tab is open.
  useEffect(() => {
    if (status !== 'authenticated') return;
    const id = setInterval(() => void refreshSession(), 13 * 60_000);
    return () => clearInterval(id);
  }, [status]);

  const login = useCallback(async (email: string, password: string) => applySession(await api.login(email, password)), [applySession]);
  const register = useCallback(
    async (email: string, password: string, displayName: string) => applySession(await api.register(email, password, displayName)),
    [applySession],
  );
  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setAccessToken(null);
      setUser(null);
      setStatus('anonymous');
      queryClient.clear();
    }
  }, [queryClient]);

  const value = useMemo(() => ({ status, user, login, register, logout, applySession, setUser }), [status, user, login, register, logout, applySession]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
