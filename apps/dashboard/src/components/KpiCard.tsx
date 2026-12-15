import type { ReactNode } from "react";

interface KpiCardProps {
  title: string;
  value: string;
  subtitle?: string;
  icon: ReactNode;
  accentClass: string;
}

export function KpiCard({ title, value, subtitle, icon, accentClass }: KpiCardProps) {
  return (
    <div className="bg-white border border-slate-200/90 rounded-xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-slate-300 transition-colors">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{title}</span>
        <span className={`h-7 w-7 rounded-lg flex items-center justify-center ${accentClass}`}>
          {icon}
        </span>
      </div>
      <div className="mt-2.5 text-2xl font-bold tracking-tight text-slate-900">{value}</div>
      {subtitle && <p className="mt-1 text-xs text-slate-500">{subtitle}</p>}
    </div>
  );
}
