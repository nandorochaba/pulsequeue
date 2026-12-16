import { execSync, spawn } from "node:child_process";

function runStep(cmd, ignoreError = false) {
  console.log(`[start-render] Executando: ${cmd}`);
  try {
    execSync(cmd, { stdio: "inherit" });
  } catch (err) {
    if (ignoreError) {
      console.warn(
        `[start-render] Aviso em "${cmd}": ${err instanceof Error ? err.message : String(err)}`
      );
    } else {
      throw err;
    }
  }
}

runStep("npm run db:migrate");

// Opt-in explícito: seed de demonstração só roda quando RUN_DEMO_SEED="true" (PQ-AUD-05)
if (process.env.RUN_DEMO_SEED === "true") {
  runStep("npm run db:seed", true);
}

let shuttingDown = false;
let workerRestarts = 0;
const MAX_WORKER_RESTARTS = 10;
let workerProc = null;

function startWorker() {
  workerProc = spawn("node", ["apps/worker/dist/index.js"], { stdio: "inherit" });
  workerProc.on("exit", (code, signal) => {
    if (shuttingDown) return;
    workerRestarts += 1;
    console.warn(
      `[start-render] Worker finalizou inesperadamente (code=${code ?? "null"}, signal=${signal ?? "null"}). Reinício ${workerRestarts}/${MAX_WORKER_RESTARTS}.`
    );
    if (workerRestarts > MAX_WORKER_RESTARTS) {
      console.error("[start-render] Limite de reinícios do Worker excedido. Encerrando container.");
      apiProc.kill("SIGTERM");
      process.exit(1);
    }
    const delayMs = Math.min(30_000, 1000 * 2 ** (workerRestarts - 1));
    setTimeout(() => {
      if (!shuttingDown) startWorker();
    }, delayMs);
  });
}

const apiProc = spawn("node", ["apps/api/dist/index.js"], { stdio: "inherit" });
startWorker();

function shutdown(signal) {
  shuttingDown = true;
  console.log(`[start-render] Recebido ${signal}, encerrando API e Worker...`);
  apiProc.kill(signal);
  if (workerProc) workerProc.kill(signal);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

apiProc.on("exit", (code) => {
  shuttingDown = true;
  console.log(`[start-render] API finalizou com código ${code ?? 0}`);
  if (workerProc) workerProc.kill("SIGTERM");
  process.exit(code ?? 0);
});
