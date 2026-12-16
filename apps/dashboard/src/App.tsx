import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertOctagon,
  BarChart3,
  BookOpen,
  FolderKanban,
  KeyRound,
  Layers,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  Settings,
  Webhook,
  X,
  Zap,
} from "lucide-react";
import { AuthView } from "./components/AuthView";
import {
  ApiError,
  api,
  getStoredToken,
  setStoredToken,
  subscribeProjectStream,
  type ProjectMetricsResponse,
} from "./lib/api";
import { DlqPage } from "./pages/DlqPage";
import { JobsPage } from "./pages/JobsPage";
import { LogsPage, MetricsPage } from "./pages/LogsMetricsPage";
import { OverviewPage } from "./pages/OverviewPage";
import { QueuesPage } from "./pages/QueuesPage";
import { ApiKeysPage, ProjectsPage, SettingsPage } from "./pages/SettingsWorkspacePages";
import { WebhooksPage } from "./pages/WebhooksPage";

const NAV_GROUPS = [
  {
    title: "Workspace",
    items: [
      { id: "overview", label: "Visão geral", icon: LayoutDashboard },
      { id: "queues", label: "Filas", icon: Layers },
      { id: "jobs", label: "Jobs", icon: ListChecks },
      { id: "webhooks", label: "Webhooks", icon: Webhook },
      { id: "dlq", label: "Dead Letter Queue", icon: AlertOctagon },
    ],
  },
  {
    title: "Monitoramento",
    items: [
      { id: "metrics", label: "Métricas", icon: BarChart3 },
      { id: "logs", label: "Logs", icon: Activity },
    ],
  },
  {
    title: "Configurações",
    items: [
      { id: "api-keys", label: "API Keys", icon: KeyRound },
      { id: "projects", label: "Projetos", icon: FolderKanban },
      { id: "settings", label: "Configurações", icon: Settings },
    ],
  },
];

export default function App() {
  const qc = useQueryClient();
  const [hasToken, setHasToken] = useState(() => Boolean(getStoredToken()));
  const [activeTab, setActiveTab] = useState("overview");
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [liveMetrics, setLiveMetrics] = useState<ProjectMetricsResponse | undefined>(undefined);

  const meQuery = useQuery({
    queryKey: ["auth-me"],
    queryFn: () => api.me(),
    enabled: hasToken,
    retry: (failureCount, error) =>
      !(error instanceof ApiError && error.status === 401) && failureCount < 2,
    retryDelay: 2000,
  });

  const projectsQuery = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.listProjects(),
    enabled: hasToken && Boolean(meQuery.data),
  });

  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: () => api.health(),
    enabled: hasToken,
    refetchInterval: 30000,
  });

  const projects = useMemo(() => projectsQuery.data?.projects ?? [], [projectsQuery.data]);
  const activeProjectId = selectedProjectId || projects[0]?.id || "";

  useEffect(() => {
    if (!selectedProjectId && projects[0]?.id) {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects, selectedProjectId]);

  const metricsQuery = useQuery({
    queryKey: ["metrics", activeProjectId],
    queryFn: () => api.getMetrics(activeProjectId),
    enabled: Boolean(activeProjectId),
    refetchInterval: sseConnected ? false : 15000,
  });

  useEffect(() => {
    setLiveMetrics(undefined);
    if (!activeProjectId || !hasToken) return;
    const unsubscribe = subscribeProjectStream(
      activeProjectId,
      (payload) => setLiveMetrics(payload),
      (connected) => setSseConnected(connected)
    );
    return unsubscribe;
  }, [activeProjectId, hasToken]);

  useEffect(() => {
    if (meQuery.isError && meQuery.error instanceof ApiError && meQuery.error.status === 401) {
      setStoredToken(null);
      setHasToken(false);
    }
  }, [meQuery.isError, meQuery.error]);

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setStoredToken(null);
    setHasToken(false);
    qc.clear();
  };

  if (!hasToken) {
    return (
      <AuthView
        onAuthenticated={() => {
          setHasToken(true);
          void qc.invalidateQueries();
        }}
      />
    );
  }

  const currentMetrics = liveMetrics ?? metricsQuery.data;
  const user = meQuery.data?.user;
  const organizations = meQuery.data?.organizations ?? [];
  const apiBase = import.meta.env.VITE_API_URL ?? "http://localhost:3333";

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex">
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-[#0F172A] text-slate-200 flex flex-col transform transition-transform lg:static lg:translate-x-0 ${
          mobileMenuOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="h-16 px-5 flex items-center justify-between border-b border-slate-800/80">
          <div className="flex items-center gap-2.5 font-bold text-white tracking-tight">
            <span className="h-8 w-8 rounded-lg bg-[#2563EB] flex items-center justify-center">
              <Zap className="h-4 w-4 text-white" />
            </span>
            PulseQueue
          </div>
          <button
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden text-slate-400 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="px-4 py-3 border-b border-slate-800/80">
          <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
            Projeto ativo
          </label>
          <select
            value={activeProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {NAV_GROUPS.map((group) => (
            <div key={group.title}>
              <div className="px-2.5 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                        active
                          ? "bg-[#2563EB] text-white"
                          : "text-slate-300 hover:bg-slate-800/80 hover:text-white"
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="p-4 border-t border-slate-800/80 space-y-3">
          <div className="rounded-lg bg-slate-900/90 border border-slate-800 px-3 py-2 text-xs">
            <div className="flex items-center justify-between text-slate-400">
              <span>Status da API</span>
              <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                {healthQuery.data?.status === "ok" ? "Online" : "Verificando"}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white truncate">
                {user?.name ?? "Carregando..."}
              </div>
              <div className="text-[11px] text-slate-400 truncate">{user?.email ?? ""}</div>
            </div>
            <button
              onClick={() => void handleLogout()}
              title="Sair"
              className="p-2 rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-slate-200 text-slate-600"
            >
              <Menu className="h-4 w-4" />
            </button>
            <span className="text-xs font-medium text-slate-500 hidden sm:inline">
              {organizations[0]?.name ?? "Workspace"} /{" "}
              <strong className="text-slate-800">
                {projects.find((p) => p.id === activeProjectId)?.name ?? "Selecione um projeto"}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            {(import.meta.env.DEV || import.meta.env.VITE_ENABLE_DOCS === "true") && (
              <a
                href={`${apiBase}/docs`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700"
              >
                <BookOpen className="h-3.5 w-3.5" /> OpenAPI
              </a>
            )}
            <button
              onClick={() => setActiveTab("projects")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white px-3.5 py-1.5 text-xs font-medium"
            >
              + Novo Projeto
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-8 max-w-[1440px] w-full mx-auto">
          {!activeProjectId ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
              <h2 className="text-base font-semibold text-slate-900">Nenhum projeto selecionado</h2>
              <p className="text-sm text-slate-500 mt-1">
                Crie um projeto na aba Projetos para começar a operar filas e webhooks.
              </p>
            </div>
          ) : (
            <>
              {activeTab === "overview" && (
                <OverviewPage
                  metrics={currentMetrics}
                  isLoading={metricsQuery.isLoading}
                  sseConnected={sseConnected}
                  onNavigate={setActiveTab}
                />
              )}
              {activeTab === "queues" && <QueuesPage projectId={activeProjectId} />}
              {activeTab === "jobs" && <JobsPage projectId={activeProjectId} />}
              {activeTab === "webhooks" && <WebhooksPage projectId={activeProjectId} />}
              {activeTab === "dlq" && <DlqPage projectId={activeProjectId} />}
              {activeTab === "logs" && <LogsPage projectId={activeProjectId} />}
              {activeTab === "metrics" && <MetricsPage metrics={currentMetrics} />}
              {activeTab === "api-keys" && <ApiKeysPage projectId={activeProjectId} />}
              {activeTab === "projects" && (
                <ProjectsPage
                  organizations={organizations}
                  projects={projects}
                  activeProjectId={activeProjectId}
                  onSelectProject={setSelectedProjectId}
                  onProjectCreated={() => void qc.invalidateQueries({ queryKey: ["projects"] })}
                />
              )}
              {activeTab === "settings" && (
                <SettingsPage projectId={activeProjectId} health={healthQuery.data} />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
