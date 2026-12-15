import { execSync, spawn } from "node:child_process";

function runStep(cmd, ignoreError = false) {
  console.log(`[start-render] Executando: ${cmd}`);
  try {
    execSync(cmd, { stdio: "inherit" });
  } catch (err) {
    if (ignoreError) {
      console.warn(`[start-render] Aviso em "${cmd}": ${err instanceof Error ? err.message : String(err)}`);
    } else {
      throw err;
    }
  }
}

runStep("npm run db:migrate");
runStep("npm run db:seed", true);

const apiProc = spawn("node", ["apps/api/dist/index.js"], { stdio: "inherit" });
const workerProc = spawn("node", ["apps/worker/dist/index.js"], { stdio: "inherit" });

function shutdown(signal) {
  console.log(`[start-render] Recebido ${signal}, encerrando API e Worker...`);
  apiProc.kill(signal);
  workerProc.kill(signal);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

apiProc.on("exit", (code) => {
  console.log(`[start-render] API finalizou com código ${code ?? 0}`);
  workerProc.kill("SIGTERM");
  process.exit(code ?? 0);
});

workerProc.on("exit", (code) => {
  console.warn(`[start-render] Worker finalizou com código ${code ?? 0}`);
});
