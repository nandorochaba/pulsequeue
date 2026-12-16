export function formatNumber(value: number): string {
  return new Intl.NumberFormat("pt-BR").format(value);
}

export function formatDuration(ms?: number | null): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return "—";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `há ${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `há ${diffHours}h`;
  return `há ${Math.floor(diffHours / 24)}d`;
}

export interface StatusMeta {
  label: string;
  badgeClass: string;
  dotClass: string;
}

const DEFAULT_STATUS_META: StatusMeta = {
  label: "Aguardando",
  badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
  dotClass: "bg-amber-500",
};

export const JOB_STATUS_META: Record<string, StatusMeta> = {
  WAITING: DEFAULT_STATUS_META,
  DELAYED: {
    label: "Agendado",
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
    dotClass: "bg-amber-500",
  },
  WAITING_RETRY: {
    label: "Aguardando retry",
    badgeClass: "bg-orange-50 text-orange-700 border-orange-200",
    dotClass: "bg-orange-500",
  },
  ACTIVE: {
    label: "Processando",
    badgeClass: "bg-blue-50 text-blue-700 border-blue-200",
    dotClass: "bg-blue-600",
  },
  COMPLETED: {
    label: "Concluído",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
    dotClass: "bg-emerald-500",
  },
  FAILED: {
    label: "Falhou",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
    dotClass: "bg-rose-500",
  },
  CANCELLED: {
    label: "Cancelado",
    badgeClass: "bg-slate-100 text-slate-600 border-slate-200",
    dotClass: "bg-slate-400",
  },
};

export function getJobStatusMeta(status: string): StatusMeta {
  return JOB_STATUS_META[status] ?? DEFAULT_STATUS_META;
}
