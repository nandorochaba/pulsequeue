import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pause, Play, Plus, Search, Trash2, X } from "lucide-react";
import { api, ApiError, type QueueItem } from "../lib/api";
import { formatNumber, formatRelativeTime } from "../lib/format";

interface QueuesPageProps {
  projectId: string;
}

export function QueuesPage({ projectId }: QueuesPageProps) {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [selectedQueue, setSelectedQueue] = useState<QueueItem | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [concurrency, setConcurrency] = useState(5);
  const [maxAttempts, setMaxAttempts] = useState(5);
  const [initialDelayMs, setInitialDelayMs] = useState(2000);
  const [backoffMult, setBackoffMult] = useState(2);
  const [maxDelayMs, setMaxDelayMs] = useState(60000);

  const { data, isLoading } = useQuery({
    queryKey: ["queues", projectId, search],
    queryFn: () => api.listQueues(projectId, search || undefined),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      api.createQueue(projectId, {
        name,
        slug: slug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        description: description || undefined,
        concurrency,
        retryPolicy: {
          maxAttempts,
          initialDelayMs,
          multiplier: backoffMult,
          maxDelayMs,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["queues", projectId] });
      void qc.invalidateQueries({ queryKey: ["metrics", projectId] });
      setShowModal(false);
      setName("");
      setSlug("");
      setDescription("");
      setFormError(null);
    },
    onError: (err) => setFormError(err instanceof ApiError ? err.message : "Erro ao criar fila."),
  });

  const pauseMutation = useMutation({
    mutationFn: (q: QueueItem) =>
      q.status === "ACTIVE" ? api.pauseQueue(projectId, q.id) : api.resumeQueue(projectId, q.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["queues", projectId] });
      void qc.invalidateQueries({ queryKey: ["metrics", projectId] });
    },
  });

  const cleanMutation = useMutation({
    mutationFn: (queueId: string) => api.cleanQueue(projectId, queueId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["queues", projectId] });
      void qc.invalidateQueries({ queryKey: ["jobs", projectId] });
    },
  });

  const queues = data?.queues ?? [];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Filas</h1>
          <p className="text-sm text-slate-500">
            Configure concorrência, políticas de retry exponencial e controle de execução.
          </p>
        </div>
        <button
          onClick={() => setShowModal(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white px-4 py-2 text-sm font-medium"
        >
          <Plus className="h-4 w-4" /> Nova Fila
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex items-center gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar filas por nome ou slug..."
              className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
          <span className="text-xs text-slate-400">{queues.length} filas</span>
        </div>

        {isLoading ? (
          <div className="p-8 text-center text-sm text-slate-500">Carregando filas...</div>
        ) : queues.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Nenhuma fila encontrada neste projeto.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50/80 text-xs text-slate-500 uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 text-left font-medium">Nome</th>
                  <th className="px-4 py-3 text-left font-medium">Identificador</th>
                  <th className="px-4 py-3 text-left font-medium">Status</th>
                  <th className="px-4 py-3 text-right font-medium">Pendentes</th>
                  <th className="px-4 py-3 text-right font-medium">Ativas</th>
                  <th className="px-4 py-3 text-right font-medium">Concluídos</th>
                  <th className="px-4 py-3 text-right font-medium">Falhas</th>
                  <th className="px-4 py-3 text-right font-medium">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {queues.map((q) => (
                  <tr
                    key={q.id}
                    onClick={() => setSelectedQueue(q)}
                    className={`cursor-pointer hover:bg-slate-50 ${selectedQueue?.id === q.id ? "bg-blue-50/40" : ""}`}
                  >
                    <td className="px-4 py-3 font-medium text-slate-900">{q.name}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">{q.slug}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium ${
                          q.status === "ACTIVE"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${q.status === "ACTIVE" ? "bg-emerald-500" : "bg-amber-500"}`}
                        />
                        {q.status === "ACTIVE" ? "Ativa" : "Pausada"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right text-slate-700">{formatNumber(q.stats?.waiting ?? 0)}</td>
                    <td className="px-4 py-3 text-right text-slate-700">{formatNumber(q.stats?.active ?? 0)}</td>
                    <td className="px-4 py-3 text-right text-slate-700">{formatNumber(q.stats?.completed ?? 0)}</td>
                    <td className="px-4 py-3 text-right text-rose-600 font-medium">{formatNumber(q.stats?.failed ?? 0)}</td>
                    <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          onClick={() => pauseMutation.mutate(q)}
                          title={q.status === "ACTIVE" ? "Pausar fila" : "Retomar fila"}
                          className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600"
                        >
                          {q.status === "ACTIVE" ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          onClick={() => cleanMutation.mutate(q.id)}
                          title="Limpar jobs concluídos"
                          className="p-1.5 rounded-lg border border-slate-200 hover:bg-rose-50 hover:text-rose-600 text-slate-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedQueue && (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">{selectedQueue.name}</h2>
              <p className="text-xs text-slate-500">
                {selectedQueue.description || "Sem descrição configurada."} · Atualizada{" "}
                {formatRelativeTime(selectedQueue.lastActivityAt ?? selectedQueue.createdAt)}
              </p>
            </div>
            <button onClick={() => setSelectedQueue(null)} className="text-slate-400 hover:text-slate-600">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
            <div className="rounded-lg bg-slate-50 border border-slate-100 p-3">
              <span className="text-slate-500">Concorrência máx.</span>
              <div className="mt-1 text-base font-bold text-slate-900">{selectedQueue.concurrency}</div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-100 p-3">
              <span className="text-slate-500">Máx. tentativas</span>
              <div className="mt-1 text-base font-bold text-slate-900">{selectedQueue.maxAttempts}</div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-100 p-3">
              <span className="text-slate-500">Intervalo inicial</span>
              <div className="mt-1 text-base font-bold text-slate-900">{selectedQueue.initialDelayMs}ms</div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-100 p-3">
              <span className="text-slate-500">Multiplicador</span>
              <div className="mt-1 text-base font-bold text-slate-900">{selectedQueue.backoffMult}x</div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-100 p-3">
              <span className="text-slate-500">Backoff máximo</span>
              <div className="mt-1 text-base font-bold text-slate-900">{selectedQueue.maxDelayMs}ms</div>
            </div>
          </div>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-lg p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">Criar nova fila</h3>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="h-4 w-4" />
              </button>
            </div>
            {formError && (
              <div className="mb-3 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
                {formError}
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createMutation.mutate();
              }}
              className="space-y-3.5 text-sm"
            >
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Nome</label>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ex.: Billing Events"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Slug</label>
                  <input
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="billing-events"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Descrição</label>
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Processamento de eventos de cobrança"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Concorrência</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={concurrency}
                    onChange={(e) => setConcurrency(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Tentativas</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={maxAttempts}
                    onChange={(e) => setMaxAttempts(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Delay inicial (ms)</label>
                  <input
                    type="number"
                    min={100}
                    value={initialDelayMs}
                    onChange={(e) => setInitialDelayMs(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Multiplicador backoff</label>
                  <input
                    type="number"
                    step="0.5"
                    min={1}
                    value={backoffMult}
                    onChange={(e) => setBackoffMult(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Backoff máximo (ms)</label>
                  <input
                    type="number"
                    min={1000}
                    value={maxDelayMs}
                    onChange={(e) => setMaxDelayMs(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={createMutation.isPending}
                  className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white font-medium"
                >
                  {createMutation.isPending ? "Criando..." : "Criar fila"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
