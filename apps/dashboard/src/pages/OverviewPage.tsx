import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Layers,
  Play,
  Timer,
  Zap,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { KpiCard } from "../components/KpiCard";
import type { ProjectMetricsResponse } from "../lib/api";
import { formatDuration, formatNumber, formatRelativeTime } from "../lib/format";

interface OverviewPageProps {
  metrics?: ProjectMetricsResponse;
  isLoading: boolean;
  sseConnected: boolean;
  onNavigate: (tab: string) => void;
}

export function OverviewPage({
  metrics,
  isLoading,
  sseConnected,
  onNavigate,
}: OverviewPageProps) {
  if (isLoading && !metrics) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-28 bg-white border border-slate-200 rounded-xl" />
          ))}
        </div>
        <div className="h-72 bg-white border border-slate-200 rounded-xl" />
      </div>
    );
  }

  const s = metrics?.summary ?? {
    totalProcessed: 0,
    waiting: 0,
    active: 0,
    completed: 0,
    failed: 0,
    retries: 0,
    dlqCount: 0,
    successRate: 100,
    failureRate: 0,
    avgLatencyMs: 0,
    p50LatencyMs: 0,
    p95LatencyMs: 0,
    p99LatencyMs: 0,
    throughputPerMin: 0,
  };

  const chartData = metrics?.timeSeries ?? [];
  const queues = metrics?.queueHealth ?? [];
  const activity = metrics?.recentActivity ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Visão geral</h1>
          <p className="text-sm text-slate-500">
            Monitore o processamento assíncrono e a saúde das suas filas em tempo real.
          </p>
        </div>
        <div className="inline-flex items-center gap-2 self-start rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600">
          <span
            className={`h-2 w-2 rounded-full ${sseConnected ? "bg-emerald-500 animate-pulse" : "bg-amber-400"}`}
          />
          {sseConnected ? "Stream SSE conectado" : "Sincronização sob demanda"}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-6 gap-4">
        <KpiCard
          title="Jobs processados"
          value={formatNumber(s.totalProcessed)}
          subtitle={`${formatNumber(s.completed)} concluídos`}
          icon={<Zap className="h-4 w-4 text-blue-600" />}
          accentClass="bg-blue-50"
        />
        <KpiCard
          title="Jobs aguardando"
          value={formatNumber(s.waiting)}
          subtitle={`${formatNumber(s.retries)} retries registrados`}
          icon={<Clock className="h-4 w-4 text-amber-600" />}
          accentClass="bg-amber-50"
        />
        <KpiCard
          title="Em processamento"
          value={formatNumber(s.active)}
          subtitle={`${s.throughputPerMin} jobs/min`}
          icon={<Play className="h-4 w-4 text-indigo-600" />}
          accentClass="bg-indigo-50"
        />
        <KpiCard
          title="Jobs com falha"
          value={formatNumber(s.failed)}
          subtitle={`${formatNumber(s.dlqCount)} na DLQ`}
          icon={<AlertTriangle className="h-4 w-4 text-rose-600" />}
          accentClass="bg-rose-50"
        />
        <KpiCard
          title="Taxa de sucesso"
          value={`${s.successRate}%`}
          subtitle={`Falha: ${s.failureRate}%`}
          icon={<CheckCircle2 className="h-4 w-4 text-emerald-600" />}
          accentClass="bg-emerald-50"
        />
        <KpiCard
          title="Latência média"
          value={formatDuration(s.avgLatencyMs)}
          subtitle={`p95: ${formatDuration(s.p95LatencyMs)}`}
          icon={<Timer className="h-4 w-4 text-violet-600" />}
          accentClass="bg-violet-50"
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Processamento de Jobs</h2>
              <p className="text-xs text-slate-500">Distribuição por janela de 4 horas</p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-500">
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-blue-600" /> Concluídos
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-indigo-400" /> Recebidos
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-rose-500" /> Falhas
              </span>
            </div>
          </div>

          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                <defs>
                  <linearGradient id="gradCompleted" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#2563EB" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#2563EB" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="gradReceived" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#6366F1" stopOpacity={0.14} />
                    <stop offset="95%" stopColor="#6366F1" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    borderRadius: "10px",
                    border: "1px solid #E2E8F0",
                    fontSize: "12px",
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="received"
                  name="Recebidos"
                  stroke="#818CF8"
                  fill="url(#gradReceived)"
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="completed"
                  name="Concluídos"
                  stroke="#2563EB"
                  fill="url(#gradCompleted)"
                  strokeWidth={2.2}
                />
                <Area
                  type="monotone"
                  dataKey="failed"
                  name="Falhas"
                  stroke="#EF4444"
                  fill="transparent"
                  strokeWidth={1.8}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-900">Saúde das Filas</h2>
            <button
              onClick={() => onNavigate("queues")}
              className="text-xs font-medium text-[#2563EB] hover:underline inline-flex items-center gap-1"
            >
              Ver todas <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {queues.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 text-slate-400">
              <Layers className="h-8 w-8 mb-2 opacity-60" />
              <p className="text-sm font-medium text-slate-600">Nenhuma fila cadastrada</p>
              <p className="text-xs mt-1">Crie sua primeira fila para iniciar o processamento.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-400 border-b border-slate-100">
                    <th className="py-2 font-medium">Fila</th>
                    <th className="py-2 font-medium text-right">Pend.</th>
                    <th className="py-2 font-medium text-right">Concl.</th>
                    <th className="py-2 font-medium text-right">Sucesso</th>
                    <th className="py-2 font-medium text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {queues.slice(0, 6).map((q) => (
                    <tr key={q.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 font-medium text-slate-800">{q.slug}</td>
                      <td className="py-2.5 text-right text-slate-600">{formatNumber(q.waiting)}</td>
                      <td className="py-2.5 text-right text-slate-600">{formatNumber(q.completed)}</td>
                      <td className="py-2.5 text-right text-slate-700 font-medium">{q.successRate}%</td>
                      <td className="py-2.5 text-right">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            q.health === "Saudável"
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-amber-50 text-amber-700"
                          }`}
                        >
                          {q.health}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-900">Atividade recente</h2>
            <button
              onClick={() => onNavigate("logs")}
              className="text-xs font-medium text-[#2563EB] hover:underline"
            >
              Explorar logs
            </button>
          </div>
          {activity.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              Nenhuma atividade registrada neste projeto ainda.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {activity.slice(0, 7).map((item) => (
                <li key={item.id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Activity className="h-4 w-4 text-blue-500 shrink-0" />
                    <span className="font-mono text-xs bg-slate-100 text-slate-700 px-2 py-0.5 rounded">
                      {item.action}
                    </span>
                    <span className="text-slate-600 truncate">
                      {item.resource} {item.resourceId ? `#${item.resourceId.slice(0, 8)}` : ""}
                    </span>
                  </div>
                  <span className="text-xs text-slate-400 shrink-0">
                    {formatRelativeTime(item.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900">Resumo operacional</h2>
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Percentil p50</span>
              <span className="font-semibold text-slate-800">{formatDuration(s.p50LatencyMs)}</span>
            </div>
            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Percentil p95</span>
              <span className="font-semibold text-slate-800">{formatDuration(s.p95LatencyMs)}</span>
            </div>
            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Percentil p99</span>
              <span className="font-semibold text-slate-800">{formatDuration(s.p99LatencyMs)}</span>
            </div>
            <div className="flex items-center justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">Throughput atual</span>
              <span className="font-semibold text-slate-800">{s.throughputPerMin} jobs/min</span>
            </div>
            <div className="flex items-center justify-between py-2">
              <span className="text-slate-500">Jobs na Dead Letter Queue</span>
              <button
                onClick={() => onNavigate("dlq")}
                className="font-semibold text-rose-600 hover:underline"
              >
                {formatNumber(s.dlqCount)} itens
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
