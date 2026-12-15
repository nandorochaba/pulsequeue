import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertOctagon,
  BarChart3,
  BookOpen,
  Boxes,
  FolderKanban,
  KeyRound,
  Layers,
  LayoutDashboard,
  ListChecks,
  Search,
  Settings,
  Terminal,
  Webhook,
  Zap,
} from "lucide-react";
import { useState } from "react";

type ModuleKey =
  | "overview"
  | "queues"
  | "jobs"
  | "webhooks"
  | "dlq"
  | "metrics"
  | "logs"
  | "api-keys"
  | "projects"
  | "settings";

interface HealthResponse {
  service: string;
  status: "ok" | "degraded";
  timestamp: string;
  dependencies: {
    postgres: "up" | "down";
    redis: "up" | "down";
  };
}

const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:3333";

async function fetchHealth(): Promise<HealthResponse> {
  const response = await fetch(`${API_BASE}/health`);
  if (!response.ok) {
    throw new Error("API indisponível");
  }
  return response.json() as Promise<HealthResponse>;
}

const NAV_GROUPS: Array<{
  label: string;
  items: Array<{ key: ModuleKey; title: string; icon: typeof LayoutDashboard }>;
}> = [
  {
    label: "Workspace",
    items: [
      { key: "overview", title: "Visão geral", icon: LayoutDashboard },
      { key: "queues", title: "Filas", icon: Layers },
      { key: "jobs", title: "Jobs", icon: ListChecks },
      { key: "webhooks", title: "Webhooks", icon: Webhook },
      { key: "dlq", title: "Dead Letter Queue", icon: AlertOctagon },
    ],
  },
  {
    label: "Monitoramento",
    items: [
      { key: "metrics", title: "Métricas", icon: BarChart3 },
      { key: "logs", title: "Logs", icon: Terminal },
    ],
  },
  {
    label: "Configurações",
    items: [
      { key: "api-keys", title: "API Keys", icon: KeyRound },
      { key: "projects", title: "Projetos", icon: FolderKanban },
      { key: "settings", title: "Configurações", icon: Settings },
    ],
  },
];

export default function App() {
  const [activeModule, setActiveModule] = useState<ModuleKey>("overview");
  const { data: health, isError, isLoading } = useQuery({
    queryKey: ["system-health"],
    queryFn: fetchHealth,
    refetchInterval: 15_000,
  });

  const activeTitle =
    NAV_GROUPS.flatMap((g) => g.items).find((item) => item.key === activeModule)?.title ??
    "Visão geral";

  return (
    <div className="flex min-h-screen bg-canvas text-slate-900">
      <aside className="flex w-64 shrink-0 flex-col bg-sidebar text-slate-200">
        <div className="flex h-16 items-center gap-2.5 border-b border-slate-800 px-5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Zap className="h-4 w-4" />
          </span>
          <span className="text-base font-semibold tracking-tight text-white">PulseQueue</span>
        </div>

        <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-5">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {group.label}
              </p>
              <ul className="space-y-1">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = item.key === activeModule;
                  return (
                    <li key={item.key}>
                      <button
                        type="button"
                        onClick={() => setActiveModule(item.key)}
                        className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                          isActive
                            ? "bg-blue-600 text-white"
                            : "text-slate-300 hover:bg-slate-800/80 hover:text-white"
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span>{item.title}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="border-t border-slate-800 p-4">
          <div className="rounded-lg bg-slate-800/70 p-3 text-xs">
            <div className="flex items-center justify-between text-slate-300">
              <span>Status do servidor</span>
              <span
                className={`inline-flex items-center gap-1.5 font-medium ${
                  isError
                    ? "text-red-400"
                    : health?.status === "ok"
                      ? "text-emerald-400"
                      : "text-amber-400"
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    isError
                      ? "bg-red-400"
                      : health?.status === "ok"
                        ? "bg-emerald-400"
                        : "bg-amber-400"
                  }`}
                />
                {isLoading ? "Verificando" : isError ? "Offline" : health?.status === "ok" ? "Online" : "Degradado"}
              </span>
            </div>
            {health ? (
              <p className="mt-1.5 text-[11px] text-slate-400">
                PostgreSQL: {health.dependencies.postgres} · Redis: {health.dependencies.redis}
              </p>
            ) : null}
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-6">
          <div className="flex w-full max-w-md items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500">
            <Search className="h-4 w-4 text-slate-400" />
            <span className="flex-1 truncate">Buscar jobs, filas, webhooks...</span>
            <kbd className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-500">
              Ctrl + K
            </kbd>
          </div>

          <div className="flex items-center gap-3">
            <a
              href={`${API_BASE}/docs`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <BookOpen className="h-4 w-4" />
              Documentação API
            </a>
          </div>
        </header>

        <main className="flex-1 p-6">
          <div className="mb-6 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                <Activity className="h-5 w-5" />
              </span>
              <div>
                <h1 className="text-xl font-semibold tracking-tight text-slate-900">
                  {activeTitle}
                </h1>
                <p className="text-sm text-slate-500">
                  Fundação operacional conectada ao endpoint de saúde da API Fastify.
                </p>
              </div>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  API Fastify
                </span>
                <Boxes className="h-4 w-4 text-blue-600" />
              </div>
              <p className="mt-2 text-lg font-semibold text-slate-900">
                {isError ? "Sem conexão local" : health ? "Respondendo em /health" : "Consultando..."}
              </p>
              <p className="mt-1 text-xs text-slate-500">Endpoint base: {API_BASE}</p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                PostgreSQL (Prisma)
              </span>
              <p className="mt-2 text-lg font-semibold text-slate-900">
                {health ? health.dependencies.postgres.toUpperCase() : "Aguardando API"}
              </p>
              <p className="mt-1 text-xs text-slate-500">15 entidades modeladas com migrations</p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Redis (BullMQ)
              </span>
              <p className="mt-2 text-lg font-semibold text-slate-900">
                {health ? health.dependencies.redis.toUpperCase() : "Aguardando API"}
              </p>
              <p className="mt-1 text-xs text-slate-500">Filas assíncronas e concorrência</p>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
