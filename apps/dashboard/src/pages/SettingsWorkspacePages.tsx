import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, FolderPlus, KeyRound, Plus, Send, Server, ShieldOff, X } from "lucide-react";
import {
  api,
  ApiError,
  type HealthResponse,
  type OrganizationItem,
  type ProjectItem,
} from "../lib/api";
import { formatRelativeTime } from "../lib/format";

export function ApiKeysPage({ projectId }: { projectId: string }) {
  const qc = useQueryClient();
  const [showModal, setShowModal] = useState(false);
  const [rawKey, setRawKey] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [rateLimit, setRateLimit] = useState(120);
  const [scopes, setScopes] = useState("queues:read, jobs:write, webhooks:write, dlq:manage");
  const [error, setError] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ["api-keys", projectId],
    queryFn: () => api.listApiKeys(projectId),
  });

  const createKey = useMutation({
    mutationFn: () =>
      api.createApiKey(projectId, {
        name,
        rateLimit,
        scopes: scopes
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["api-keys", projectId] });
      setRawKey(res.rawKey);
      setShowModal(false);
      setName("");
      setError(null);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : "Erro ao gerar chave."),
  });

  const revokeKey = useMutation({
    mutationFn: (keyId: string) => api.revokeApiKey(projectId, keyId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["api-keys", projectId] }),
  });

  const keys = data?.apiKeys ?? [];

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">API Keys</h1>
          <p className="text-sm text-slate-500">
            Chaves criptograficamente seguras armazenadas apenas em hash SHA-256 com escopos e rate limit.
          </p>
        </div>
        <button
          onClick={() => setShowModal(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white px-4 py-2 text-sm font-medium"
        >
          <Plus className="h-4 w-4" /> Nova API Key
        </button>
      </div>

      {rawKey && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-amber-900">
              Copie sua API Key agora — ela não poderá ser exibida novamente:
            </p>
            <code className="text-xs font-mono text-amber-800 break-all">{rawKey}</code>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void navigator.clipboard.writeText(rawKey)}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-900 text-white px-3 py-1.5 text-xs font-medium"
            >
              <Copy className="h-3.5 w-3.5" /> Copiar
            </button>
            <button onClick={() => setRawKey(null)} className="text-amber-800">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {keys.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">Nenhuma API Key criada.</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50/80 text-xs text-slate-500 uppercase">
              <tr>
                <th className="px-4 py-3 text-left font-medium">Nome</th>
                <th className="px-4 py-3 text-left font-medium">Prefixo</th>
                <th className="px-4 py-3 text-left font-medium">Escopos</th>
                <th className="px-4 py-3 text-right font-medium">Limite/min</th>
                <th className="px-4 py-3 text-left font-medium">Status</th>
                <th className="px-4 py-3 text-right font-medium">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {keys.map((k) => (
                <tr key={k.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-medium text-slate-900 flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-slate-400" /> {k.name}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">{k.keyPrefix}...</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{k.scopes.join(", ")}</td>
                  <td className="px-4 py-3 text-right font-mono text-xs">{k.rateLimit}/min</td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${
                        k.revokedAt ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-700"
                      }`}
                    >
                      {k.revokedAt ? "Revogada" : "Ativa"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {!k.revokedAt && (
                      <button
                        onClick={() => revokeKey.mutate(k.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 px-2.5 py-1 text-xs font-medium"
                      >
                        <ShieldOff className="h-3.5 w-3.5" /> Revogar
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-md p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900">Gerar nova API Key</h3>
              <button onClick={() => setShowModal(false)} className="text-slate-400">
                <X className="h-4 w-4" />
              </button>
            </div>
            {error && (
              <div className="mb-3 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
                {error}
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createKey.mutate();
              }}
              className="space-y-3 text-sm"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nome</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Backend Produção"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Escopos (separados por vírgula)
                </label>
                <input
                  value={scopes}
                  onChange={(e) => setScopes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Rate limit (req/min)
                </label>
                <input
                  type="number"
                  min={10}
                  value={rateLimit}
                  onChange={(e) => setRateLimit(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600"
                >
                  Cancelar
                </button>
                <button type="submit" className="px-4 py-2 rounded-lg bg-[#2563EB] text-white font-medium">
                  Gerar chave
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export function ProjectsPage({
  organizations,
  projects,
  activeProjectId,
  onSelectProject,
  onProjectCreated,
}: {
  organizations: OrganizationItem[];
  projects: ProjectItem[];
  activeProjectId: string;
  onSelectProject: (id: string) => void;
  onProjectCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [orgId, setOrgId] = useState(organizations[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: () =>
      api.createProject({
        organizationId: orgId || organizations[0]?.id || "",
        name,
        slug: slug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        description: description || undefined,
      }),
    onSuccess: (res) => {
      onProjectCreated();
      onSelectProject(res.project.id);
      setName("");
      setSlug("");
      setDescription("");
      setError(null);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : "Erro ao criar projeto."),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Projetos</h1>
        <p className="text-sm text-slate-500">
          Cada projeto possui isolamento completo de filas, jobs, webhooks, chaves de API e logs.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {projects.map((p) => {
          const isSelected = p.id === activeProjectId;
          return (
            <div
              key={p.id}
              onClick={() => onSelectProject(p.id)}
              className={`cursor-pointer rounded-xl border p-5 bg-white transition-all ${
                isSelected ? "border-[#2563EB] ring-2 ring-blue-500/15" : "border-slate-200 hover:border-slate-300"
              }`}
            >
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-slate-900">{p.name}</h3>
                {isSelected && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB]">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Ativo
                  </span>
                )}
              </div>
              <p className="text-xs font-mono text-slate-500 mt-1">{p.slug}</p>
              <p className="text-xs text-slate-600 mt-2 line-clamp-2">
                {p.description || "Projeto configurado no PulseQueue."}
              </p>
              <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                <span>{p._count?.queues ?? 0} filas</span>
                <span>{p._count?.webhookEndpoints ?? 0} webhooks</span>
                <span>{formatRelativeTime(p.createdAt)}</span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-5 max-w-2xl">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2 mb-4">
          <FolderPlus className="h-4 w-4 text-[#2563EB]" /> Criar novo projeto
        </h2>
        {error && (
          <div className="mb-3 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
          className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm"
        >
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nome do projeto"
            className="px-3 py-2 border border-slate-200 rounded-lg"
          />
          <input
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="slug-do-projeto"
            className="px-3 py-2 border border-slate-200 rounded-lg font-mono text-xs"
          />
          {organizations.length > 1 && (
            <select
              value={orgId}
              onChange={(e) => setOrgId(e.target.value)}
              className="px-3 py-2 border border-slate-200 rounded-lg bg-white sm:col-span-2"
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </select>
          )}
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Descrição opcional"
            className="px-3 py-2 border border-slate-200 rounded-lg sm:col-span-2"
          />
          <div className="sm:col-span-2 flex justify-end">
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white font-medium"
            >
              {createMutation.isPending ? "Criando..." : "Criar projeto"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function SettingsPage({
  projectId,
  health,
}: {
  projectId: string;
  health?: HealthResponse;
}) {
  const qc = useQueryClient();
  const [channel, setChannel] = useState<"EMAIL" | "WEBHOOK" | "HTTP" | "WHATSAPP">("EMAIL");
  const [recipient, setRecipient] = useState("ops@exemplo.com.br");
  const [subject, setSubject] = useState("Teste de notificação PulseQueue");
  const [feedback, setFeedback] = useState<string | null>(null);

  const notificationsQuery = useQuery({
    queryKey: ["notifications", projectId],
    queryFn: () => api.listNotifications(projectId),
  });

  const sendNotification = useMutation({
    mutationFn: () =>
      api.createNotification(projectId, {
        channel,
        recipient,
        subject,
        payload: { source: "dashboard", timestamp: new Date().toISOString() },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["notifications", projectId] });
      setFeedback("Notificação enfileirada para entrega assíncrona.");
    },
  });

  const notifications = notificationsQuery.data?.notifications ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Configurações</h1>
        <p className="text-sm text-slate-500">
          Diagnóstico da infraestrutura e teste dos adaptadores assíncronos de notificação.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Server className="h-4 w-4 text-[#2563EB]" /> Saúde dos Serviços
          </h2>
          <div className="space-y-2 text-xs">
            <div className="flex justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">API Fastify</span>
              <span className="font-semibold text-emerald-700">{health?.status ?? "verificando"}</span>
            </div>
            <div className="flex justify-between py-2 border-b border-slate-100">
              <span className="text-slate-500">PostgreSQL (Prisma)</span>
              <span className="font-semibold text-slate-800">{health?.dependencies.postgres ?? "—"}</span>
            </div>
            <div className="flex justify-between py-2">
              <span className="text-slate-500">Redis (BullMQ)</span>
              <span className="font-semibold text-slate-800">{health?.dependencies.redis ?? "—"}</span>
            </div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2 mb-3">
            <Send className="h-4 w-4 text-[#2563EB]" /> Testar Notificação Assíncrona
          </h2>
          {feedback && (
            <div className="mb-3 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-700">
              {feedback}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendNotification.mutate();
            }}
            className="space-y-3 text-sm"
          >
            <div className="grid grid-cols-2 gap-3">
              <select
                value={channel}
                onChange={(e) => setChannel(e.target.value as typeof channel)}
                className="px-3 py-2 border border-slate-200 rounded-lg bg-white text-xs"
              >
                <option value="EMAIL">E-mail (SMTP)</option>
                <option value="WEBHOOK">Webhook</option>
                <option value="HTTP">HTTP</option>
                <option value="WHATSAPP">WhatsApp</option>
              </select>
              <input
                required
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder="Destinatário ou URL"
                className="px-3 py-2 border border-slate-200 rounded-lg text-xs"
              />
            </div>
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Assunto"
              className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs"
            />
            <button
              type="submit"
              disabled={sendNotification.isPending}
              className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-medium"
            >
              Enfileirar notificação
            </button>
          </form>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 text-sm font-semibold text-slate-900">
          Notificações recentes ({notifications.length})
        </div>
        {notifications.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">Nenhuma notificação enfileirada.</div>
        ) : (
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase">
              <tr>
                <th className="px-4 py-2.5 text-left font-medium">Canal</th>
                <th className="px-4 py-2.5 text-left font-medium">Destinatário</th>
                <th className="px-4 py-2.5 text-left font-medium">Status</th>
                <th className="px-4 py-2.5 text-right font-medium">Quando</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {notifications.slice(0, 15).map((n) => (
                <tr key={n.id}>
                  <td className="px-4 py-2.5 font-mono">{n.channel}</td>
                  <td className="px-4 py-2.5 text-slate-700">{n.recipient}</td>
                  <td className="px-4 py-2.5">{n.status}</td>
                  <td className="px-4 py-2.5 text-right text-slate-500">
                    {formatRelativeTime(n.sentAt ?? n.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
