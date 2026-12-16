import { useState } from "react";
import { AlertCircle, CheckCircle2, Lock, Mail, User, Zap } from "lucide-react";
import { api, ApiError, setStoredToken } from "../lib/api";

interface AuthViewProps {
  onAuthenticated: () => void;
}

const IS_DEMO_MODE =
  import.meta.env.VITE_DEMO_MODE === "true" || import.meta.env.DEV;

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<"login" | "register" | "forgot">("login");
  const [name, setName] = useState("");
  const [orgName, setOrgName] = useState("");
  const [email, setEmail] = useState(IS_DEMO_MODE ? "admin@exemplo.com.br" : "");
  const [password, setPassword] = useState(IS_DEMO_MODE ? "PulseQueue@2026" : "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setLoading(true);

    try {
      if (mode === "login") {
        const res = await api.login({ email, password });
        setStoredToken(res.token);
        onAuthenticated();
      } else if (mode === "register") {
        const res = await api.register({
          name,
          email,
          password,
          organizationName: orgName || undefined,
        });
        setStoredToken(res.token);
        onAuthenticated();
      } else {
        const res = await api.forgotPassword(email);
        setFeedback(res.message);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível conectar à API.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      <div className="hidden lg:flex lg:w-[440px] bg-[#0F172A] text-white p-10 flex-col justify-between">
        <div>
          <div className="flex items-center gap-2.5 text-xl font-bold tracking-tight">
            <span className="h-9 w-9 rounded-lg bg-[#2563EB] flex items-center justify-center">
              <Zap className="h-5 w-5 text-white" />
            </span>
            PulseQueue
          </div>
          <h1 className="mt-12 text-3xl font-semibold leading-tight text-slate-50">
            Infraestrutura profissional de filas, webhooks e processamento assíncrono.
          </h1>
          <p className="mt-4 text-sm text-slate-400 leading-relaxed">
            Gerencie workers BullMQ, políticas de backoff exponencial, Dead Letter Queue, chaves
            de idempotência e assinaturas HMAC-SHA256 em tempo real.
          </p>
        </div>

        {IS_DEMO_MODE && (
          <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-4 text-xs text-slate-400 space-y-1.5">
            <p className="font-medium text-slate-200">Credenciais de demonstração (portfólio):</p>
            <p>E-mail: <code className="text-blue-400">admin@exemplo.com.br</code></p>
            <p>Senha: <code className="text-blue-400">PulseQueue@2026</code></p>
          </div>
        )}
      </div>

      <div className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-sm p-8">
          <div className="flex items-center gap-2 lg:hidden mb-6">
            <span className="h-8 w-8 rounded-lg bg-[#2563EB] flex items-center justify-center">
              <Zap className="h-4 w-4 text-white" />
            </span>
            <span className="font-bold text-slate-900">PulseQueue</span>
          </div>

          <h2 className="text-xl font-semibold text-slate-900">
            {mode === "login"
              ? "Entrar na plataforma"
              : mode === "register"
                ? "Criar conta e workspace"
                : "Recuperar senha"}
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            {mode === "login"
              ? "Acesse suas filas, workers e entregas de webhooks."
              : mode === "register"
                ? "Configure seu primeiro projeto em segundos."
                : "Informe seu e-mail cadastrado para iniciar a recuperação."}
          </p>

          {error && (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {feedback && (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-700">
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{feedback}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {mode === "register" && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Nome completo</label>
                  <div className="relative">
                    <User className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Seu nome"
                      className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Organização</label>
                  <input
                    type="text"
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    placeholder="Ex.: Sanyr Tecnologia"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">E-mail</label>
              <div className="relative">
                <Mail className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
                />
              </div>
            </div>

            {mode !== "forgot" && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Senha</label>
                <div className="relative">
                  <Lock className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-lg bg-[#2563EB] hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-medium transition-colors"
            >
              {loading
                ? "Processando..."
                : mode === "login"
                  ? "Entrar"
                  : mode === "register"
                    ? "Criar conta"
                    : "Enviar instruções"}
            </button>
          </form>

          <div className="mt-5 flex items-center justify-between text-xs text-slate-500">
            {mode !== "login" ? (
              <button onClick={() => setMode("login")} className="text-[#2563EB] hover:underline">
                Voltar ao login
              </button>
            ) : (
              <button onClick={() => setMode("register")} className="text-[#2563EB] hover:underline">
                Criar nova conta
              </button>
            )}
            {mode === "login" && (
              <button onClick={() => setMode("forgot")} className="hover:text-slate-700">
                Esqueci minha senha
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
