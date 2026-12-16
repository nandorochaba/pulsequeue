import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Plus, Send, Trash2, X } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { formatDuration, formatRelativeTime } from "../lib/format";

interface WebhooksPageProps {
  projectId: string;
}

export function WebhooksPage({ projectId }: WebhooksPageProps) {
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [showDispatch, setShowDispatch] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [url, setUrl] = useState("https://webhook.site/pulsequeue-demo");
  const [description, setDescription] = useState("");
  const [eventsText, setEventsText] = useState("job.completed, payment.confirmed");
  const [timeoutMs, setTimeoutMs] = useState(5000);

  const [eventType, setEventType] = useState("payment.confirmed");
  const [eventPayload, setEventPayload] = useState('{\n  "orderId": "ord_901",\n  "amount": 199.9\n}');

  const endpointsQuery = useQuery({
    queryKey: ["webhooks", projectId],
    queryFn: () => api.listWebhooks(projectId),
  });

  const deliveriesQuery = useQuery({
    queryKey: ["webhook-deliveries", projectId],
    queryFn: () => api.listWebhookDeliveries(projectId),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      api.createWebhook(projectId, {
        url,
        description: description || undefined,
        events: eventsText
          .split(",")
          .map((e) => e.trim())
          .filter(Boolean),
        timeoutMs,
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["webhooks", projectId] });
      setShowCreate(false);
      setRevealedSecret(res.signingSecret);
      setFormError(null);
    },
    onError: (err) => setFormError(err instanceof ApiError ? err.message : "Erro ao criar endpoint."),
  });

  const rotateMutation = useMutation({
    mutationFn: (endpointId: string) => api.rotateWebhookSecret(projectId, endpointId),
    onSuccess: (res) => setRevealedSecret(res.signingSecret),
  });

  const deleteMutation = useMutation({
    mutationFn: (endpointId: string) => api.deleteWebhook(projectId, endpointId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["webhooks", projectId] }),
  });

  const dispatchMutation = useMutation({
    mutationFn: () => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(eventPayload);
      } catch {
        throw new ApiError("Payload JSON inválido.", 400);
      }
      return api.dispatchWebhookEvent(projectId, { eventType, payload: parsed });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["webhook-deliveries", projectId] });
      setShowDispatch(false);
      setFormError(null);
    },
    onError: (err) => setFormError(err instanceof ApiError ? err.message : "Erro ao disparar evento."),
  });

  const endpoints = endpointsQuery.data?.endpoints ?? [];
  const deliveries = deliveriesQuery.data?.deliveries ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Webhooks</h1>
          <p className="text-sm text-slate-500">
            Cadastre endpoints, assine payloads com HMAC-SHA256 e acompanhe o histórico de entregas.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowDispatch(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 px-3.5 py-2 text-sm font-medium"
          >
            <Send className="h-4 w-4" /> Disparar evento
          </button>
          <button
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white px-4 py-2 text-sm font-medium"
          >
            <Plus className="h-4 w-4" /> Novo Webhook
          </button>
        </div>
      </div>

      {revealedSecret && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-amber-900">
              Segredo HMAC-SHA256 gerado (exibido apenas esta vez)
            </p>
            <code className="text-xs font-mono text-amber-800 break-all">{revealedSecret}</code>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => void navigator.clipboard.writeText(revealedSecret)}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-900 text-white px-3 py-1.5 text-xs font-medium"
            >
              <Copy className="h-3.5 w-3.5" /> Copiar
            </button>
            <button
              onClick={() => setRevealedSecret(null)}
              className="text-amber-800 hover:text-amber-950 p-1"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 text-sm font-semibold text-slate-900">
          Endpoints cadastrados ({endpoints.length})
        </div>
        {endpoints.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">Nenhum endpoint cadastrado.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50/80 text-xs text-slate-500 uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 text-left font-medium">Endpoint</th>
                  <th className="px-4 py-3 text-left font-medium">Eventos</th>
                  <th className="px-4 py-3 text-left font-medium">Status</th>
                  <th className="px-4 py-3 text-right font-medium">Taxa de sucesso</th>
                  <th className="px-4 py-3 text-right font-medium">Última entrega</th>
                  <th className="px-4 py-3 text-right font-medium">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {endpoints.map((ep) => (
                  <tr key={ep.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-xs text-slate-800">{ep.url}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {ep.events.join(", ")}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${
                          ep.isActive ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        {ep.isActive ? "Ativo" : "Inativo"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-slate-800">
                      {ep.successRate}%
                    </td>
                    <td className="px-4 py-3 text-right text-xs text-slate-500">
                      {formatRelativeTime(ep.lastDeliveryAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          onClick={() => rotateMutation.mutate(ep.id)}
                          title="Rotacionar segredo HMAC"
                          className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => deleteMutation.mutate(ep.id)}
                          title="Remover endpoint"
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

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 text-sm font-semibold text-slate-900">
          Histórico recente de entregas ({deliveries.length})
        </div>
        {deliveries.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">Nenhuma entrega registrada.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50/80 text-slate-500 uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-2.5 text-left font-medium">Evento</th>
                  <th className="px-4 py-2.5 text-left font-medium">Endpoint</th>
                  <th className="px-4 py-2.5 text-left font-medium">Status</th>
                  <th className="px-4 py-2.5 text-right font-medium">HTTP</th>
                  <th className="px-4 py-2.5 text-right font-medium">Duração</th>
                  <th className="px-4 py-2.5 text-right font-medium">Quando</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {deliveries.slice(0, 25).map((d) => (
                  <tr key={d.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono text-slate-800">
                      {d.event?.eventType ?? "evento"}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-600 truncate max-w-xs">
                      {d.endpoint?.url ?? "—"}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full font-medium ${
                          d.status === "SUCCESS"
                            ? "bg-emerald-50 text-emerald-700"
                            : d.status === "FAILED"
                              ? "bg-rose-50 text-rose-700"
                              : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        {d.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono">{d.httpStatus ?? "—"}</td>
                    <td className="px-4 py-2.5 text-right font-mono">
                      {formatDuration(d.durationMs)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-slate-500">
                      {formatRelativeTime(d.deliveredAt ?? d.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-md p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">Novo endpoint de webhook</h3>
              <button onClick={() => setShowCreate(false)} className="text-slate-400">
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
              className="space-y-3 text-sm"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">URL do endpoint</label>
                <input
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Eventos (separados por vírgula)
                </label>
                <input
                  required
                  value={eventsText}
                  onChange={(e) => setEventsText(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Timeout (ms)</label>
                  <input
                    type="number"
                    min={1000}
                    max={15000}
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Descrição</label>
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-[#2563EB] text-white font-medium"
                >
                  Cadastrar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showDispatch && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-md p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">Disparar evento de webhook</h3>
              <button onClick={() => setShowDispatch(false)} className="text-slate-400">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                dispatchMutation.mutate();
              }}
              className="space-y-3 text-sm"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tipo do evento</label>
                <input
                  required
                  value={eventType}
                  onChange={(e) => setEventType(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Payload JSON</label>
                <textarea
                  rows={5}
                  value={eventPayload}
                  onChange={(e) => setEventPayload(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono text-xs"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDispatch(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-[#2563EB] text-white font-medium"
                >
                  Agendar entrega
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
