import { loadServerEnv } from "@pulsequeue/config";
import { prisma } from "@pulsequeue/database";
import { createLogger } from "@pulsequeue/shared";
import { buildApiServer } from "./server.js";

const logger = createLogger("api");

async function start() {
  const env = loadServerEnv();
  const app = await buildApiServer(env);

  const shutdown = async (signal: string) => {
    logger.info(`Recebido ${signal}, encerrando API`, {});
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ port: env.API_PORT, host: env.API_HOST });
  logger.info(`PulseQueue API ativa em http://${env.API_HOST}:${env.API_PORT}`, {});
}

start().catch((error) => {
  logger.error("Falha ao iniciar PulseQueue API", {
    meta: { error: error instanceof Error ? error.message : String(error) },
  });
  process.exit(1);
});
