import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Bot,
  Building2,
  Cpu,
  FileSearch,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Package,
  Pause,
  Play,
  Plug,
  Search,
  Settings,
  Share2,
  Shield,
  Sparkles,
  Sun,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import type {
  AuthenticatedSessionInfo,
  GlobalSearchHit,
  MfaStatusView,
  NexoraEnv,
  OrderStatus,
  PermissionCode,
} from './shared/nexoraTypes';
import { apiRequest } from './lib/apiClient';
import {
  canReadAlerts,
  canReadAudit,
  canReadOrders,
  canUpdateOrg,
} from './lib/permissions';
import { AuthBootstrapView } from './components/AuthBootstrapView';
import { DashboardView, type DashboardTargetTab } from './components/DashboardView';
import { MasterControlView } from './components/MasterControlView';
import { RbacView } from './components/RbacView';
import { AgentsView } from './components/AgentsView';
import { IntegrationsView } from './components/IntegrationsView';
import { AuditView } from './components/AuditView';
import { AutonomousCoreView } from './components/AutonomousCoreView';
import { N8nView } from './components/N8nView';
import { AutomationsView } from './components/AutomationsView';
import { SocialView } from './components/SocialView';
import { AiProvidersView } from './components/AiProvidersView';
import { CredentialsView } from './components/CredentialsView';
import { SettingsView } from './components/SettingsView';
import { OrdersView } from './components/ops/OrdersView';
import { OrderDetailView } from './components/ops/OrderDetailView';
import { ErrorsCenterView } from './components/ops/ErrorsCenterView';
import { AlertsView } from './components/ops/AlertsView';
import { ReportsView } from './components/ops/ReportsView';
import { GlobalSearchModal } from './components/ops/GlobalSearchModal';

type NavTab =
  | 'dashboard'
  | 'orders'
  | 'errors'
  | 'alerts'
  | 'reports'
  | 'core'
  | 'automations'
  | 'n8n'
  | 'integrations'
  | 'social'
  | 'agents'
  | 'rbac'
  | 'ai_providers'
  | 'credentials'
  | 'audit'
  | 'settings'
  | 'master';

export default function App() {
  const [darkMode, setDarkMode] = useState(false);
  const [bootLoading, setBootLoading] = useState(true);
  const [initialized, setInitialized] = useState(false);
  const [environment, setEnvironment] = useState<NexoraEnv>('development');
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Token mantenido exclusivamente en memoria React (nunca en localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [session, setSession] = useState<AuthenticatedSessionInfo | null>(null);
  const [mfaStatus, setMfaStatus] = useState<MfaStatusView | null>(null);
  const [activeOrgId, setActiveOrgId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');

  // Estado operativo v0.2
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [ordersInitialFilter, setOrdersInitialFilter] = useState<{
    status: '' | OrderStatus;
    conflictingOnly: boolean;
  }>({ status: '', conflictingOnly: false });
  const [searchOpen, setSearchOpen] = useState(false);
  const [livePolling, setLivePolling] = useState(true);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [openFailuresCount, setOpenFailuresCount] = useState(0);
  const [activeAlertsCount, setActiveAlertsCount] = useState(0);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    apiRequest<{
      initialized: boolean;
      environment: NexoraEnv;
      geminiConfigured: boolean;
    }>('/api/auth/status')
      .then((res) => {
        setInitialized(res.initialized);
        setEnvironment(res.environment);
        setGeminiConfigured(res.geminiConfigured);
      })
      .finally(() => setBootLoading(false));
  }, []);

  // Atajo global Cmd+K / Ctrl+K
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (token && activeOrgId) setSearchOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [token, activeOrgId]);

  const activeOrgContext = useMemo(() => {
    if (!session || !activeOrgId) return null;
    return session.organizations.find((o) => o.organization.id === activeOrgId) ?? null;
  }, [session, activeOrgId]);

  const activePermissions = useMemo(() => {
    return new Set<PermissionCode>(activeOrgContext?.permissions ?? []);
  }, [activeOrgContext]);

  const refreshOpsBadges = useCallback(async () => {
    if (!token || !activeOrgId) return;
    try {
      const requests: Array<Promise<unknown>> = [];
      if (canReadOrders(activePermissions)) {
        requests.push(
          apiRequest<{ counts: Record<string, number> }>(
            `/api/orgs/${activeOrgId}/errors`,
            { token }
          ).then((res) => {
            const c = res.counts ?? {};
            setOpenFailuresCount(
              (c.pending ?? 0) + (c.retry_requested ?? 0) + (c.retrying ?? 0) + (c.abandoned ?? 0)
            );
          })
        );
      }
      if (canReadAlerts(activePermissions)) {
        requests.push(
          apiRequest<{ activeCount: number }>(
            `/api/orgs/${activeOrgId}/alerts?statusGroup=active`,
            { token }
          ).then((res) => setActiveAlertsCount(res.activeCount ?? 0))
        );
      }
      await Promise.allSettled(requests);
    } catch {
      // Silenciar errores transitorios de polling
    }
  }, [token, activeOrgId, activePermissions]);

  useEffect(() => {
    void refreshOpsBadges();
  }, [refreshOpsBadges, refreshNonce]);

  // Polling periódico cada 30s cuando está activo
  useEffect(() => {
    if (!token || !activeOrgId || !livePolling) return;
    const timer = setInterval(() => {
      setRefreshNonce((n) => n + 1);
    }, 30_000);
    return () => clearInterval(timer);
  }, [token, activeOrgId, livePolling]);

  async function refreshSession(currentToken = token) {
    if (!currentToken) return;
    const res = await apiRequest<{ session: AuthenticatedSessionInfo; mfa?: MfaStatusView }>(
      '/api/auth/me',
      { token: currentToken }
    );
    setSession(res.session);
    if (res.mfa) setMfaStatus(res.mfa);
    if (
      res.session.organizations.length > 0 &&
      !res.session.organizations.some((o) => o.organization.id === activeOrgId)
    ) {
      setActiveOrgId(res.session.organizations[0].organization.id);
    }
  }

  function handleAuthenticated(newToken: string, newSession: AuthenticatedSessionInfo) {
    setToken(newToken);
    setSession(newSession);
    setInitialized(true);
    setEnvironment(newSession.environment);
    if (newSession.organizations.length > 0) {
      setActiveOrgId(newSession.organizations[0].organization.id);
    }
    setActiveTab('dashboard');
    setSelectedOrderId(null);
    void refreshSession(newToken);
  }

  function handleLogout() {
    setToken(null);
    setSession(null);
    setMfaStatus(null);
    setActiveOrgId(null);
    setSelectedOrderId(null);
    setActiveTab('dashboard');
    setMobileMenuOpen(false);
    setOpenFailuresCount(0);
    setActiveAlertsCount(0);
  }

  function handleOrgChange(nextOrgId: string) {
    setActiveOrgId(nextOrgId);
    setSelectedOrderId(null);
    setOrdersInitialFilter({ status: '', conflictingOnly: false });
  }

  function navigateTo(
    tab: NavTab,
    filter?: { orderStatus?: OrderStatus; conflictingOnly?: boolean }
  ) {
    setSelectedOrderId(null);
    if (tab === 'orders') {
      setOrdersInitialFilter({
        status: filter?.orderStatus ?? '',
        conflictingOnly: Boolean(filter?.conflictingOnly),
      });
    }
    setActiveTab(tab);
    setMobileMenuOpen(false);
  }

  function handleSearchHit(hit: GlobalSearchHit) {
    setSearchOpen(false);
    if (hit.orderId) {
      setActiveTab('orders');
      setSelectedOrderId(hit.orderId);
      return;
    }
    if (hit.entityType === 'order') {
      setActiveTab('orders');
      setSelectedOrderId(hit.entityId);
    } else if (hit.entityType === 'error') {
      navigateTo('errors');
    } else if (hit.entityType === 'alert') {
      navigateTo('alerts');
    } else if (hit.entityType === 'integration') {
      navigateTo('integrations');
    } else if (hit.entityType === 'audit') {
      navigateTo('audit');
    }
  }

  if (bootLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-sm text-slate-500">
        Verificando entorno NEXORA...
      </div>
    );
  }

  if (!token || !session) {
    return (
      <AuthBootstrapView
        initialized={initialized}
        environment={environment}
        geminiConfigured={geminiConfigured}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const timeZone = activeOrgContext?.organization.timezone ?? 'UTC';
  const isAdminNeedingMfa =
    (session.user.isPlatformAdmin || canUpdateOrg(activePermissions)) &&
    mfaStatus &&
    mfaStatus.aal !== 'aal2';

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: typeof LayoutDashboard;
    visible: boolean;
    badge?: number;
  }> = [
    {
      id: 'dashboard',
      label: 'Resumen',
      icon: LayoutDashboard,
      visible: Boolean(activeOrgContext),
    },
    {
      id: 'orders',
      label: 'Pedidos',
      icon: Package,
      visible: Boolean(activeOrgContext) && canReadOrders(activePermissions),
    },
    {
      id: 'errors',
      label: 'Centro de Errores',
      icon: AlertTriangle,
      visible: Boolean(activeOrgContext) && canReadOrders(activePermissions),
      badge: openFailuresCount > 0 ? openFailuresCount : undefined,
    },
    {
      id: 'alerts',
      label: 'Alertas',
      icon: Bell,
      visible: Boolean(activeOrgContext) && canReadAlerts(activePermissions),
      badge: activeAlertsCount > 0 ? activeAlertsCount : undefined,
    },
    {
      id: 'reports',
      label: 'Reportes',
      icon: BarChart3,
      visible: Boolean(activeOrgContext) && activePermissions.has('dashboard:read'),
    },
    {
      id: 'integrations',
      label: 'Integraciones',
      icon: Plug,
      visible: Boolean(activeOrgContext) && activePermissions.has('integrations:read'),
    },
    {
      id: 'n8n',
      label: 'n8n',
      icon: Workflow,
      visible: Boolean(activeOrgContext) && activePermissions.has('integrations:read'),
    },
    {
      id: 'core',
      label: 'Autonomous Core',
      icon: Cpu,
      visible: Boolean(activeOrgContext) && activePermissions.has('core:read'),
    },
    {
      id: 'automations',
      label: 'Automatizaciones',
      icon: Zap,
      visible:
        Boolean(activeOrgContext) &&
        (activePermissions.has('integrations:read') || activePermissions.has('agents:read')),
    },
    {
      id: 'social',
      label: 'Redes sociales',
      icon: Share2,
      visible: Boolean(activeOrgContext) && activePermissions.has('integrations:read'),
    },
    {
      id: 'agents',
      label: 'Agentes de IA',
      icon: Bot,
      visible: Boolean(activeOrgContext) && activePermissions.has('agents:read'),
    },
    {
      id: 'ai_providers',
      label: 'Proveedores de IA',
      icon: Sparkles,
      visible: Boolean(activeOrgContext) && activePermissions.has('agents:read'),
    },
    {
      id: 'credentials',
      label: 'Credenciales',
      icon: KeyRound,
      visible: Boolean(activeOrgContext) && activePermissions.has('integrations:read'),
    },
    {
      id: 'rbac',
      label: 'Empresas y usuarios',
      icon: Building2,
      visible:
        Boolean(activeOrgContext) &&
        (activePermissions.has('roles:read') || activePermissions.has('members:read')),
    },
    {
      id: 'audit',
      label: 'Historial y auditoría',
      icon: FileSearch,
      visible: Boolean(activeOrgContext) && canReadAudit(activePermissions),
    },
    {
      id: 'settings',
      label: 'Configuración',
      icon: Settings,
      visible: Boolean(activeOrgContext) && activePermissions.has('org:read'),
    },
    {
      id: 'master',
      label: 'Master Control',
      icon: Shield,
      visible: session.user.isPlatformAdmin,
    },
  ];

  const tabTitles: Record<NavTab, string> = {
    dashboard: 'NEXORA Control Center',
    orders: selectedOrderId ? 'Detalle de Pedido' : 'Pedidos',
    errors: 'Centro de Errores',
    alerts: 'Alertas Operativas',
    reports: 'Reportes Operativos',
    core: 'NEXORA Autonomous Core',
    automations: 'Automatizaciones',
    n8n: 'Administración de n8n',
    integrations: 'Integraciones y Fuentes',
    social: 'Redes sociales',
    agents: 'Agentes de IA',
    rbac: 'Empresas y usuarios',
    ai_providers: 'Proveedores de IA',
    credentials: 'Credenciales y conexiones',
    audit: 'Historial y auditoría',
    settings: 'Configuración',
    master: 'Master Control',
  };

  const sidebarContent = (
    <div className="h-full flex flex-col justify-between bg-white dark:bg-slate-900">
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="h-16 px-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div>
            <span className="font-display text-lg font-bold tracking-tight block leading-none">
              NEXORA
            </span>
            <span className="text-[10px] font-mono uppercase text-slate-500 dark:text-slate-400">
              Control Center · {environment}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Cerrar menú"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
            Organización activa
          </label>
          <select
            value={activeOrgId ?? ''}
            onChange={(e) => handleOrgChange(e.target.value)}
            className="w-full px-2.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          >
            {session.organizations.map((entry) => (
              <option key={entry.organization.id} value={entry.organization.id}>
                {entry.organization.name}
              </option>
            ))}
          </select>
          {activeOrgContext && (
            <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
              Rol: {activeOrgContext.role.name} · {activeOrgContext.organization.timezone ?? 'UTC'}
            </p>
          )}
        </div>

        <nav className="p-3 space-y-0.5 overflow-y-auto flex-1">
          {navItems
            .filter((item) => item.visible)
            .map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTo(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge !== undefined && (
                    <span className="px-1.5 py-0.5 text-[11px] font-mono tabular-nums rounded bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 shrink-0">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
        </nav>
      </div>

      <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 shrink-0">
        <div className="text-xs">
          <div className="font-medium truncate">{session.user.fullName}</div>
          <div className="text-slate-500 dark:text-slate-400 truncate">{session.user.email}</div>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="w-full px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Cerrar sesión</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 pb-14 md:pb-0">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 w-72 max-w-[85vw] h-full border-r border-slate-200 dark:border-slate-800 shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-6 flex items-center justify-between gap-3 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              aria-label="Abrir navegación"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
              <span>NEXORA</span>
              <span className="mx-2">/</span>
              <span>
                {activeTab === 'master' ? 'Plataforma Global' : activeOrgContext?.organization.name}
              </span>
              <span className="mx-2">/</span>
              <span className="text-slate-900 dark:text-slate-100 font-medium">
                {tabTitles[activeTab]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeOrgId && (
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 text-slate-600 dark:text-slate-300"
                title="Búsqueda global (⌘K / Ctrl+K)"
              >
                <Search className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Buscar</span>
                <kbd className="hidden md:inline text-[10px] font-mono text-slate-400 border border-slate-200 dark:border-slate-700 px-1 rounded">
                  ⌘K
                </kbd>
              </button>
            )}

            {activeOrgContext && canReadAlerts(activePermissions) && (
              <button
                type="button"
                onClick={() => navigateTo('alerts')}
                className="px-2.5 py-1.5 text-xs border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 tabular-nums"
                title="Alertas activas"
              >
                <Bell
                  className={`w-3.5 h-3.5 ${
                    activeAlertsCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500'
                  }`}
                />
                <span className="font-mono">{activeAlertsCount}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setLivePolling((v) => !v)}
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
              title="Actualizar conteos cada 30 segundos"
            >
              {livePolling ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              <span>{livePolling ? 'Auto 30s' : 'Pausado'}</span>
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{darkMode ? 'Claro' : 'Oscuro'}</span>
            </button>
          </div>
        </header>

        {isAdminNeedingMfa && activeTab !== 'settings' && (
          <div className="bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
            <span>
              Sesión administrativa en nivel AAL1: activa y verifica MFA TOTP para elevar seguridad
              de cuenta a AAL2.
            </span>
            <button
              type="button"
              onClick={() => navigateTo('settings')}
              className="font-medium underline hover:no-underline"
            >
              Configurar MFA ahora →
            </button>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'master' && session.user.isPlatformAdmin && (
            <MasterControlView
              token={token}
              onOrganizationsChanged={() => void refreshSession(token)}
              onSelectOrganization={(orgId) => {
                handleOrgChange(orgId);
                navigateTo('dashboard');
              }}
            />
          )}

          {activeTab === 'dashboard' && activeOrgId && (
            <DashboardView
              token={token}
              organizationId={activeOrgId}
              userPermissions={activePermissions}
              refreshNonce={refreshNonce}
              onNavigate={(tab: DashboardTargetTab, filter) => navigateTo(tab, filter)}
              onDataMutated={() => {
                setRefreshNonce((n) => n + 1);
                void refreshOpsBadges();
              }}
            />
          )}

          {activeTab === 'orders' && activeOrgId && (
            selectedOrderId ? (
              <OrderDetailView
                token={token}
                organizationId={activeOrgId}
                orderId={selectedOrderId}
                timeZone={timeZone}
                permissions={activePermissions}
                onBack={() => setSelectedOrderId(null)}
                onChanged={() => {
                  setRefreshNonce((n) => n + 1);
                  void refreshOpsBadges();
                }}
              />
            ) : (
              <OrdersView
                token={token}
                organizationId={activeOrgId}
                timeZone={timeZone}
                permissions={activePermissions}
                initialStatusFilter={ordersInitialFilter.status}
                initialConflictingOnly={ordersInitialFilter.conflictingOnly}
                onSelectOrder={(oid) => setSelectedOrderId(oid)}
                onDataMutated={() => {
                  setRefreshNonce((n) => n + 1);
                  void refreshOpsBadges();
                }}
              />
            )
          )}

          {activeTab === 'errors' && activeOrgId && (
            <ErrorsCenterView
              token={token}
              organizationId={activeOrgId}
              timeZone={timeZone}
              permissions={activePermissions}
              onSelectOrder={(oid) => {
                setActiveTab('orders');
                setSelectedOrderId(oid);
              }}
              onChanged={() => {
                setRefreshNonce((n) => n + 1);
                void refreshOpsBadges();
              }}
            />
          )}

          {activeTab === 'alerts' && activeOrgId && (
            <AlertsView
              token={token}
              organizationId={activeOrgId}
              timeZone={timeZone}
              permissions={activePermissions}
              onSelectOrder={(oid) => {
                setActiveTab('orders');
                setSelectedOrderId(oid);
              }}
              onNavigateSettings={() => navigateTo('settings')}
              onChanged={() => {
                setRefreshNonce((n) => n + 1);
                void refreshOpsBadges();
              }}
            />
          )}

          {activeTab === 'reports' && activeOrgId && (
            <ReportsView
              token={token}
              organizationId={activeOrgId}
              permissions={activePermissions}
            />
          )}

          {activeTab === 'core' && activeOrgId && activeOrgContext && (
            <AutonomousCoreView
              token={token}
              organizationId={activeOrgId}
              organizationName={activeOrgContext.organization.name}
              userPermissions={activePermissions}
              isPlatformAdmin={session.user.isPlatformAdmin}
              onEcosystemChanged={() => void refreshSession(token)}
            />
          )}

          {activeTab === 'automations' && activeOrgId && (
            <AutomationsView
              token={token}
              organizationId={activeOrgId}
              onOpenN8n={() => navigateTo('n8n')}
            />
          )}

          {activeTab === 'n8n' && activeOrgId && (
            <N8nView
              token={token}
              organizationId={activeOrgId}
              userPermissions={activePermissions}
            />
          )}

          {activeTab === 'integrations' && activeOrgId && (
            <IntegrationsView
              token={token}
              organizationId={activeOrgId}
              userPermissions={activePermissions}
              timeZone={timeZone}
              onDataMutated={() => {
                setRefreshNonce((n) => n + 1);
                void refreshOpsBadges();
              }}
            />
          )}

          {activeTab === 'social' && activeOrgId && (
            <SocialView
              token={token}
              organizationId={activeOrgId}
              userPermissions={activePermissions}
            />
          )}

          {activeTab === 'agents' && activeOrgId && (
            <AgentsView
              token={token}
              organizationId={activeOrgId}
              userPermissions={activePermissions}
            />
          )}

          {activeTab === 'rbac' && activeOrgId && (
            <RbacView
              token={token}
              organizationId={activeOrgId}
              userPermissions={activePermissions}
              onChanged={() => void refreshSession(token)}
            />
          )}

          {activeTab === 'ai_providers' && activeOrgId && (
            <AiProvidersView
              token={token}
              organizationId={activeOrgId}
              userPermissions={activePermissions}
            />
          )}

          {activeTab === 'credentials' && activeOrgId && (
            <CredentialsView
              token={token}
              organizationId={activeOrgId}
              onNavigateModule={(tab) => navigateTo(tab)}
            />
          )}

          {activeTab === 'audit' && activeOrgId && (
            <AuditView token={token} organizationId={activeOrgId} timeZone={timeZone} />
          )}

          {activeTab === 'settings' && activeOrgId && activeOrgContext && (
            <SettingsView
              token={token}
              organization={activeOrgContext.organization}
              role={activeOrgContext.role}
              environment={environment}
              geminiConfigured={geminiConfigured}
              userPermissions={activePermissions}
              onUpdated={() => refreshSession(token)}
              onTokenUpdated={(newToken) => setToken(newToken)}
            />
          )}
        </main>
      </div>

      {/* Navegación inferior móvil (<768px) */}
      {activeOrgContext && (
        <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 text-[10px]">
          {(
            [
              { id: 'dashboard', label: 'Resumen', icon: LayoutDashboard },
              { id: 'orders', label: 'Pedidos', icon: Package },
              { id: 'errors', label: 'Errores', icon: AlertTriangle, badge: openFailuresCount },
              { id: 'alerts', label: 'Alertas', icon: Bell, badge: activeAlertsCount },
              { id: 'reports', label: 'Reportes', icon: BarChart3 },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTo(item.id)}
                className={`flex flex-col items-center justify-center gap-0.5 relative ${
                  active
                    ? 'text-blue-600 dark:text-blue-400 font-semibold'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{item.label}</span>
                {'badge' in item && item.badge && item.badge > 0 ? (
                  <span className="absolute top-1 right-3 text-[9px] font-mono tabular-nums text-rose-600 dark:text-rose-400 font-bold">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
      )}

      {activeOrgId && (
        <GlobalSearchModal
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          token={token}
          organizationId={activeOrgId}
          canReadAudit={canReadAudit(activePermissions)}
          onNavigateHit={handleSearchHit}
        />
      )}
    </div>
  );
}
