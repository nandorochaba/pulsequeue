import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Plus, RefreshCw, RotateCcw, Search, X, XCircle } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { formatDuration, formatRelativeTime, getJobStatusMeta } from "../lib/format";

interface JobsPageProps {
  projectId: string;
}

const STATUS_TABS = [
  { key: "ALL", label: "Todos" },
  { key: "WAITING", label: "Aguardando" },
  { key: "ACTIVE", label: "Processando" },
  { key: "COMPLETED", label: "Concluídos" },
  { key: "FAILED", label: "Falhos" },
  { key: "CANCELLED", label: "Cancelados" },
];

export function JobsPage({ projectId }: JobsPageProps) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<"details" | "attempts">("details");
  const [showCreateModal, setShowCreateModal] = useState(false);

  const [selectedQueueId, setSelectedQueueId] = useState("");
  const [jobName, setJobName] = useState("");
  const [priority, setPriority] = useState(10);
  const [delayMs, setDelayMs] = useState(0);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [payloadText, setPayloadText] = useState('{\n  "event": "order.created",\n  "orderId": "ord_1001"\n}');
  const [formError, setFormError] = useState<string | null>(null);

  const queuesQuery = useQuery({
    queryKey: ["queues", projectId],
    queryFn: () => api.listQueues(projectId),
  });

  const jobsQuery = useQuery({
    queryKey: ["jobs", projectId, statusFilter, search],
    queryFn: () =>
      api.listJobs(projectId, {
        status: statusFilter,
        q: search || undefined,
      }),
  });

  const jobDetailQuery = useQuery({
    queryKey: ["job-detail", projectId, selectedJobId],
    queryFn: () => api.getJob(projectId, selectedJobId!),
    enabled: Boolean(selectedJobId),
  });

  const createJobMutation = useMutation({
    mutationFn: () => {
      let parsedPayload: Record<string, unknown>;
      try {
        parsedPayload = JSON.parse(payloadText);
      } catch {
        throw new ApiError("Payload JSON inválido.", 400);
      }
      const targetQueueId = selectedQueueId || queuesQuery.data?.queues[0]?.id || "";
      if (!targetQueueId) throw new ApiError("Crie uma fila antes de enviar jobs.", 400);

      return api.createJob(projectId, {
        queueId: targetQueueId,
        name: jobName,
        payload: parsedPayload,
        priority,
        delayMs,
        idempotencyKey: idempotencyKey.trim() || undefined,
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jobs", projectId] });
      void qc.invalidateQueries({ queryKey: ["metrics", projectId] });
      setShowCreateModal(false);
      setJobName("");
      setIdempotencyKey("");
      setFormError(null);
    },
    onError: (err) => setFormError(err instanceof ApiError ? err.message : "Erro ao enfileirar job."),
  });

  const retryMutation = useMutation({
    mutationFn: (jobId: string) => api.retryJob(projectId, jobId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jobs", projectId] });
      void qc.invalidateQueries({ queryKey: ["job-detail", projectId, selectedJobId] });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (jobId: string) => api.cancelJob(projectId, jobId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jobs", projectId] });
      void qc.invalidateQueries({ queryKey: ["job-detail", projectId, selectedJobId] });
    },
  });

  const jobs = jobsQuery.data?.items ?? [];
  const activeJob = jobDetailQuery.data?.job;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Jobs</h1>
          <p className="text-sm text-slate-500">
            Inspecione payloads, tentativas, chaves de idempotência e execução em tempo real.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void jobsQuery.refetch()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 px-3 py-2 text-sm font-medium"
          >
            <RefreshCw className="h-4 w-4" /> Atualizar
          </button>
          <button
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white px-4 py-2 text-sm font-medium"
          >
            <Plus className="h-4 w-4" /> Novo Job
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.key}
                onClick={() => setStatusFilter(tab.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                  statusFilter === tab.key
                    ? "bg-[#2563EB] text-white"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="relative w-full md:w-72">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por ID, nome ou correlationId..."
              className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
        </div>

        {jobsQuery.isLoading ? (
          <div className="p-8 text-center text-sm text-slate-500">Carregando jobs...</div>
        ) : jobs.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">Nenhum job encontrado.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50/80 text-xs text-slate-500 uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 text-left font-medium">ID</th>
                  <th className="px-4 py-3 text-left font-medium">Nome</th>
                  <th className="px-4 py-3 text-left font-medium">Fila</th>
                  <th className="px-4 py-3 text-left font-medium">Status</th>
                  <th className="px-4 py-3 text-right font-medium">Tentativas</th>
                  <th className="px-4 py-3 text-right font-medium">Criado</th>
                  <th className="px-4 py-3 text-right font-medium">Duração</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {jobs.map((job) => {
                  const meta = getJobStatusMeta(job.status);
                  return (
                    <tr
                      key={job.id}
                      onClick={() => setSelectedJobId(job.id)}
                      className="cursor-pointer hover:bg-slate-50"
                    >
                      <td className="px-4 py-3 font-mono text-xs text-blue-700">
                        #{job.id.slice(0, 8)}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">{job.name}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">
                        {job.queue?.slug ?? "—"}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${meta.badgeClass}`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                          {meta.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right text-slate-600">
                        {job.attempts}/{job.maxAttempts}
                      </td>
                      <td className="px-4 py-3 text-right text-slate-500 text-xs">
                        {formatRelativeTime(job.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right text-slate-700 font-mono text-xs">
                        {formatDuration(job.durationMs)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedJobId && (
        <div className="fixed inset-0 z-50 bg-slate-900/35 flex justify-end">
          <div className="w-full max-w-xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col">
            <div className="p-5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Detalhes do Job</h2>
                <p className="text-xs font-mono text-slate-500 mt-0.5">#{selectedJobId}</p>
              </div>
              <button
                onClick={() => setSelectedJobId(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {activeJob ? (
              <div className="flex-1 overflow-y-auto p-5 space-y-5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{activeJob.name}</div>
                    <div className="text-xs text-slate-500">
                      Fila: <span className="font-mono">{activeJob.queue?.slug}</span> · Prioridade:{" "}
                      {activeJob.priority}
                    </div>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-xs font-medium border ${
                      getJobStatusMeta(activeJob.status).badgeClass
                    }`}
                  >
                    {getJobStatusMeta(activeJob.status).label}
                  </span>
                </div>

                <div className="flex gap-2 border-b border-slate-200 text-xs font-medium">
                  <button
                    onClick={() => setDrawerTab("details")}
                    className={`pb-2 px-1 border-b-2 ${
                      drawerTab === "details"
                        ? "border-[#2563EB] text-[#2563EB]"
                        : "border-transparent text-slate-500"
                    }`}
                  >
                    Payload e Metadados
                  </button>
                  <button
                    onClick={() => setDrawerTab("attempts")}
                    className={`pb-2 px-1 border-b-2 ${
                      drawerTab === "attempts"
                        ? "border-[#2563EB] text-[#2563EB]"
                        : "border-transparent text-slate-500"
                    }`}
                  >
                    Tentativas ({activeJob.attemptHistory?.length ?? 0})
                  </button>
                </div>

                {drawerTab === "details" ? (
                  <div className="space-y-4">
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-xs font-medium text-slate-700">Payload (JSON)</span>
                        <button
                          onClick={() =>
                            void navigator.clipboard.writeText(
                              JSON.stringify(activeJob.payload, null, 2)
                            )
                          }
                          className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"
                        >
                          <Copy className="h-3.5 w-3.5" /> Copiar
                        </button>
                      </div>
                      <pre className="rounded-xl bg-slate-900 text-slate-100 p-3.5 text-xs overflow-x-auto">
                        {JSON.stringify(activeJob.payload, null, 2)}
                      </pre>
                    </div>

                    {activeJob.errorMessage && (
                      <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                        <div className="font-semibold mb-1">Último erro</div>
                        {activeJob.errorMessage}
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div className="rounded-lg bg-slate-50 p-3 border border-slate-100">
                        <span className="text-slate-500">Correlation ID</span>
                        <div className="font-mono text-slate-800 mt-0.5 truncate">
                          {activeJob.correlationId}
                        </div>
                      </div>
                      <div className="rounded-lg bg-slate-50 p-3 border border-slate-100">
                        <span className="text-slate-500">Idempotency Key</span>
                        <div className="font-mono text-slate-800 mt-0.5 truncate">
                          {activeJob.idempotencyKey ?? "—"}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {(activeJob.attemptHistory ?? []).length === 0 ? (
                      <p className="text-xs text-slate-500">Nenhuma tentativa registrada ainda.</p>
                    ) : (
                      activeJob.attemptHistory?.map((att) => (
                        <div
                          key={att.id}
                          className="rounded-lg border border-slate-200 p-3 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-slate-800">
                              Tentativa #{att.attemptNum}
                            </span>
                            <span className="font-mono text-slate-500">
                              {formatDuration(att.durationMs)}
                            </span>
                          </div>
                          <div className="text-slate-600">Status: {att.status}</div>
                          {att.errorMessage && (
                            <div className="text-rose-600">{att.errorMessage}</div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-6 text-sm text-slate-500">Carregando detalhes...</div>
            )}

            {activeJob && (
              <div className="p-4 border-t border-slate-200 flex items-center gap-2">
                <button
                  onClick={() => retryMutation.mutate(activeJob.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Reprocessar
                </button>
                <button
                  onClick={() => cancelMutation.mutate(activeJob.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 hover:bg-rose-50 hover:text-rose-700 text-slate-700 px-4 py-2 text-xs font-medium"
                >
                  <XCircle className="h-3.5 w-3.5" /> Cancelar
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-lg p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">Enfileirar novo job</h3>
              <button onClick={() => setShowCreateModal(false)} className="text-slate-400 hover:text-slate-600">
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
                createJobMutation.mutate();
              }}
              className="space-y-3 text-sm"
            >
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Fila</label>
                  <select
                    value={selectedQueueId || queuesQuery.data?.queues[0]?.id || ""}
                    onChange={(e) => setSelectedQueueId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white"
                  >
                    {(queuesQuery.data?.queues ?? []).map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.slug}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Nome da tarefa</label>
                  <input
                    required
                    value={jobName}
                    onChange={(e) => setJobName(e.target.value)}
                    placeholder="send-email"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Prioridade</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={priority}
                    onChange={(e) => setPriority(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Delay (ms)</label>
                  <input
                    type="number"
                    min={0}
                    value={delayMs}
                    onChange={(e) => setDelayMs(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Idempotency Key</label>
                  <input
                    value={idempotencyKey}
                    onChange={(e) => setIdempotencyKey(e.target.value)}
                    placeholder="opcional"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Payload JSON</label>
                <textarea
                  rows={5}
                  value={payloadText}
                  onChange={(e) => setPayloadText(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono text-xs"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={createJobMutation.isPending}
                  className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white font-medium"
                >
                  {createJobMutation.isPending ? "Enfileirando..." : "Enfileirar"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
