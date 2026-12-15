import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertOctagon, Clock, Layers, RotateCcw, ShieldAlert, Trash2 } from "lucide-react";
import { KpiCard } from "../components/KpiCard";
import { api } from "../lib/api";
import { formatNumber, formatRelativeTime } from "../lib/format";

interface DlqPageProps {
  projectId: string;
}

export function DlqPage({ projectId }: DlqPageProps) {
  const qc = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ["dlq", projectId],
    queryFn: () => api.listDlq(projectId),
  });

  const reprocessOne = useMutation({
    mutationFn: (dlqId: string) => api.reprocessDlqItem(projectId, dlqId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["dlq", projectId] });
      void qc.invalidateQueries({ queryKey: ["jobs", projectId] });
      void qc.invalidateQueries({ queryKey: ["metrics", projectId] });
    },
  });

  const reprocessBatch = useMutation({
    mutationFn: () => api.reprocessDlqBatch(projectId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["dlq", projectId] });
      void qc.invalidateQueries({ queryKey: ["jobs", projectId] });
      void qc.invalidateQueries({ queryKey: ["metrics", projectId] });
    },
  });

  const clearDlq = useMutation({
    mutationFn: () => api.clearDlq(projectId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["dlq", projectId] });
      void qc.invalidateQueries({ queryKey: ["metrics", projectId] });
    },
  });

  const items = data?.items ?? [];
  const summary = data?.summary ?? {
    total: 0,
    recent24h: 0,
    topReason: "Nenhuma falha",
    queuesAffected: 0,
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Dead Letter Queue</h1>
          <p className="text-sm text-slate-500">
            Tarefas que esgotaram todas as tentativas automáticas e aguardam análise ou reprocessamento.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            disabled={items.length === 0 || reprocessBatch.isPending}
            onClick={() => reprocessBatch.mutate()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 px-3.5 py-2 text-sm font-medium"
          >
            <RotateCcw className="h-4 w-4" /> Reprocessar Lote
          </button>
          <button
            disabled={items.length === 0 || clearDlq.isPending}
            onClick={() => clearDlq.mutate()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-3.5 py-2 text-sm font-medium"
          >
            <Trash2 className="h-4 w-4" /> Limpar DLQ
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="Total na DLQ"
          value={formatNumber(summary.total)}
          icon={<AlertOctagon className="h-4 w-4 text-rose-600" />}
          accentClass="bg-rose-50"
        />
        <KpiCard
          title="Falhas recentes (24h)"
          value={formatNumber(summary.recent24h)}
          icon={<Clock className="h-4 w-4 text-amber-600" />}
          accentClass="bg-amber-50"
        />
        <KpiCard
          title="Motivo mais frequente"
          value={summary.topReason}
          icon={<ShieldAlert className="h-4 w-4 text-indigo-600" />}
          accentClass="bg-indigo-50"
        />
        <KpiCard
          title="Filas afetadas"
          value={formatNumber(summary.queuesAffected)}
          icon={<Layers className="h-4 w-4 text-blue-600" />}
          accentClass="bg-blue-50"
        />
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {isLoading ? (
          <div className="p-8 text-center text-sm text-slate-500">Carregando DLQ...</div>
        ) : items.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Nenhum job na Dead Letter Queue. Todas as filas estão operando sem falhas definitivas.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50/80 text-xs text-slate-500 uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 text-left font-medium">Job Original</th>
                  <th className="px-4 py-3 text-left font-medium">Fila Original</th>
                  <th className="px-4 py-3 text-left font-medium">Motivo da Falha</th>
                  <th className="px-4 py-3 text-right font-medium">Tentativas</th>
                  <th className="px-4 py-3 text-right font-medium">Última Falha</th>
                  <th className="px-4 py-3 text-right font-medium">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-mono text-xs text-blue-700">
                        #{item.originalJobId.slice(0, 8)}
                      </div>
                      <div className="text-xs text-slate-600">{item.name}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {item.queue?.slug ?? "—"}
                    </td>
                    <td className="px-4 py-3 text-xs text-rose-700 max-w-md truncate">
                      {item.failureReason}
                    </td>
                    <td className="px-4 py-3 text-right text-xs font-medium text-slate-700">
                      {item.attempts}
                    </td>
                    <td className="px-4 py-3 text-right text-xs text-slate-500">
                      {formatRelativeTime(item.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => reprocessOne.mutate(item.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white px-3 py-1.5 text-xs font-medium"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Reprocessar
                      </button>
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
