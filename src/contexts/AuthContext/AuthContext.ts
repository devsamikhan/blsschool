import { createContext, useContext } from 'react';
import { SaaSTenant, User } from '../../types';

export interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  login: (schoolId: string, password: string, tenantCode?: string) => Promise<void>;
  loginWithToken: (tokenBundle: string) => Promise<User>;
  logout: () => void;
  isLoading: boolean;
  isResumedSession: boolean;
  activeTenantId: string;
  activeTenant: SaaSTenant | null;
  impersonatedTenantId: string | null;
  impersonateTenant: (tenantId: string) => Promise<void>;
  exitImpersonation: () => Promise<void>;
  refreshTenantConfig: () => Promise<SaaSTenant | null>;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
