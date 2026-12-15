import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, AlertTriangle, Gauge, RefreshCw, Search, Timer } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { KpiCard } from "../components/KpiCard";
import { api, type ProjectMetricsResponse } from "../lib/api";
import { formatDuration, formatNumber, formatRelativeTime } from "../lib/format";

export function LogsPage({ projectId }: { projectId: string }) {
  const [jobId, setJobId] = useState("");
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["logs", projectId, jobId, action, from],
    queryFn: () =>
      api.listLogs(projectId, {
        jobId: jobId.trim() || undefined,
        action: action.trim() || undefined,
        from: from || undefined,
      }),
  });

  const logs = data?.logs ?? [];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Logs estruturados</h1>
          <p className="text-sm text-slate-500">
            Rastreie eventos entre API, filas, workers e webhooks usando identificadores de correlação.
          </p>
        </div>
        <button
          onClick={() => void refetch()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 px-3.5 py-2 text-sm font-medium self-start"
        >
          <RefreshCw className="h-4 w-4" /> Atualizar
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="relative">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            value={jobId}
            onChange={(e) => setJobId(e.target.value)}
            placeholder="Filtrar por Job ID / Resource ID"
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-lg font-mono"
          />
        </div>
        <input
          value={action}
          onChange={(e) => setAction(e.target.value)}
          placeholder="Ação (ex.: job.created, dlq.reprocessed)"
          className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg font-mono"
        />
        <input
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
        />
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {isLoading ? (
          <div className="p-8 text-center text-sm text-slate-500">Consultando logs...</div>
        ) : logs.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Nenhum registro encontrado para os filtros informados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50/80 text-slate-500 uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 text-left font-medium">Ação</th>
                  <th className="px-4 py-3 text-left font-medium">Recurso</th>
                  <th className="px-4 py-3 text-left font-medium">Correlation ID</th>
                  <th className="px-4 py-3 text-left font-medium">Metadados</th>
                  <th className="px-4 py-3 text-right font-medium">Data</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-semibold text-blue-700">{log.action}</td>
                    <td className="px-4 py-3 text-slate-700">
                      {log.resource} {log.resourceId ? `#${log.resourceId.slice(0, 8)}` : ""}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-500">
                      {log.correlationId.slice(0, 14)}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600 max-w-md truncate">
                      {log.metadata ? JSON.stringify(log.metadata) : "{}"}
                    </td>
                    <td className="px-4 py-3 text-right text-slate-500">
                      {formatRelativeTime(log.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function MetricsPage({ metrics }: { metrics?: ProjectMetricsResponse }) {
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

  const latencyBars = [
    { name: "Média", ms: s.avgLatencyMs },
    { name: "p50", ms: s.p50LatencyMs },
    { name: "p95", ms: s.p95LatencyMs },
    { name: "p99", ms: s.p99LatencyMs },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Métricas operacionais</h1>
        <p className="text-sm text-slate-500">
          Percentis de latência, throughput por minuto, retries e distribuição de falhas por fila.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="Throughput"
          value={`${s.throughputPerMin} /min`}
          subtitle="Jobs recebidos na última hora"
          icon={<Gauge className="h-4 w-4 text-blue-600" />}
          accentClass="bg-blue-50"
        />
        <KpiCard
          title="Latência p95"
          value={formatDuration(s.p95LatencyMs)}
          subtitle={`p99: ${formatDuration(s.p99LatencyMs)}`}
          icon={<Timer className="h-4 w-4 text-violet-600" />}
          accentClass="bg-violet-50"
        />
        <KpiCard
          title="Total de Retries"
          value={formatNumber(s.retries)}
          subtitle={`Taxa de sucesso: ${s.successRate}%`}
          icon={<Activity className="h-4 w-4 text-amber-600" />}
          accentClass="bg-amber-50"
        />
        <KpiCard
          title="Taxa de Falha"
          value={`${s.failureRate}%`}
          subtitle={`${formatNumber(s.dlqCount)} jobs na DLQ`}
          icon={<AlertTriangle className="h-4 w-4 text-rose-600" />}
          accentClass="bg-rose-50"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-4">Percentis de Latência (ms)</h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={latencyBars}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 12, fill: "#64748B" }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 12, fill: "#64748B" }} axisLine={false} tickLine={false} />
                <Tooltip />
                <Bar dataKey="ms" name="Latência (ms)" fill="#2563EB" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-4">Volume por Fila</h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={metrics?.queueHealth ?? []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="slug" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                <Tooltip />
                <Bar dataKey="completed" name="Concluídos" fill="#10B981" radius={[4, 4, 0, 0]} />
                <Bar dataKey="failed" name="Falhas" fill="#EF4444" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
}
