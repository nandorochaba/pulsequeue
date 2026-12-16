import { createCipheriv, createHash, hkdfSync, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function encryptSecret(plaintext: string, masterKey: string): string {
  const key = createHash("sha256").update(masterKey, "utf8").digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

function resolveWebhookEncKey(jwtSecret: string): string {
  const dedicated = process.env.WEBHOOK_ENCRYPTION_KEY;
  if (dedicated && dedicated.length >= 32) return dedicated;
  return Buffer.from(
    hkdfSync("sha256", jwtSecret, "pulsequeue-kdf-v1", "webhook-secret-encryption", 32)
  ).toString("hex");
}

async function seed() {
  const jwtSecret =
    process.env.JWT_SECRET ?? "pulsequeue-dev-secret-change-in-production-32chars";
  const webhookEncKey = resolveWebhookEncKey(jwtSecret);
  const demoEmail = (process.env.DEMO_ADMIN_EMAIL ?? "admin@exemplo.com.br").trim().toLowerCase();
  const demoPassword = process.env.DEMO_ADMIN_PASSWORD ?? "PulseQueue@2026";

  console.log("Iniciando seed de demonstração (portfólio) do PulseQueue...");

  const user = await prisma.user.upsert({
    where: { email: demoEmail },
    update: {},
    create: {
      name: "Nando Rocha",
      email: demoEmail,
      passwordHash: hashPassword(demoPassword),
    },
  });

  const org = await prisma.organization.upsert({
    where: { slug: "sanyr-tecnologia" },
    update: {},
    create: {
      name: "Sanyr Tecnologia",
      slug: "sanyr-tecnologia",
    },
  });

  await prisma.organizationMember.upsert({
    where: {
      organizationId_userId: {
        organizationId: org.id,
        userId: user.id,
      },
    },
    update: { role: "OWNER" },
    create: {
      organizationId: org.id,
      userId: user.id,
      role: "OWNER",
    },
  });

  const sanyrProject = await prisma.project.upsert({
    where: {
      organizationId_slug: {
        organizationId: org.id,
        slug: "sanyr-automations",
      },
    },
    update: {},
    create: {
      organizationId: org.id,
      name: "Sanyr Automations",
      slug: "sanyr-automations",
      description: "Filas de produção para notificações, mensagens WhatsApp e webhooks de pagamento.",
      isDemo: true,
    },
  });

  await prisma.project.upsert({
    where: {
      organizationId_slug: {
        organizationId: org.id,
        slug: "demo-commerce",
      },
    },
    update: {},
    create: {
      organizationId: org.id,
      name: "Demo Commerce",
      slug: "demo-commerce",
      description: "Ambiente de demonstração para processamento de pedidos e eventos de clientes.",
      isDemo: true,
    },
  });

  const queueDefinitions = [
    {
      name: "Email Notifications",
      slug: "email-notifications",
      description: "Envio assíncrono de e-mails transacionais via SMTP.",
      concurrency: 10,
      maxAttempts: 5,
      status: "ACTIVE" as const,
    },
    {
      name: "WhatsApp Messages",
      slug: "whatsapp-messages",
      description: "Disparo de atualizações de pedidos via mensageria.",
      concurrency: 8,
      maxAttempts: 5,
      status: "ACTIVE" as const,
    },
    {
      name: "Payment Webhooks",
      slug: "payment-webhooks",
      description: "Confirmações financeiras e conciliação de gateways.",
      concurrency: 6,
      maxAttempts: 5,
      status: "ACTIVE" as const,
    },
    {
      name: "Order Processing",
      slug: "order-processing",
      description: "Sincronização de estoque, emissão de recibos e despacho.",
      concurrency: 4,
      maxAttempts: 4,
      status: "PAUSED" as const,
    },
    {
      name: "Customer Events",
      slug: "customer-events",
      description: "Eventos de cadastro, segmentação e CRM.",
      concurrency: 5,
      maxAttempts: 3,
      status: "ACTIVE" as const,
    },
  ];

  const createdQueues = [];
  for (const qDef of queueDefinitions) {
    const queue = await prisma.queue.upsert({
      where: {
        projectId_slug: {
          projectId: sanyrProject.id,
          slug: qDef.slug,
        },
      },
      update: {},
      create: {
        projectId: sanyrProject.id,
        name: qDef.name,
        slug: qDef.slug,
        description: qDef.description,
        concurrency: qDef.concurrency,
        maxAttempts: qDef.maxAttempts,
        initialDelayMs: 2000,
        backoffMult: 2.0,
        maxDelayMs: 60000,
        status: qDef.status,
      },
    });
    createdQueues.push(queue);
  }

  const existingJobsCount = await prisma.job.count({
    where: { queue: { projectId: sanyrProject.id } },
  });

  if (existingJobsCount === 0 && createdQueues.length >= 5) {
    const [emailQ, whatsappQ, paymentQ, orderQ, customerQ] = createdQueues;
    const now = Date.now();

    const completedJob = await prisma.job.create({
      data: {
        queueId: emailQ!.id,
        name: "send-order-confirmation",
        payload: { orderId: "ord_9481", to: "cliente@exemplo.com.br", total: 149.9 },
        status: "COMPLETED",
        priority: 5,
        attempts: 1,
        maxAttempts: 5,
        idempotencyKey: "email:ord_9481",
        correlationId: randomUUID(),
        result: { delivered: true, provider: "smtp" },
        durationMs: 284,
        processedAt: new Date(now - 120000),
        completedAt: new Date(now - 119716),
      },
    });

    await prisma.jobAttempt.create({
      data: {
        jobId: completedJob.id,
        attemptNum: 1,
        status: "COMPLETED",
        durationMs: 284,
        startedAt: new Date(now - 120000),
        finishedAt: new Date(now - 119716),
      },
    });

    await prisma.job.createMany({
      data: [
        {
          queueId: paymentQ!.id,
          name: "process-payment-webhook",
          payload: { event: "payment.completed", orderId: "ord_9482", amount: 199.9 },
          status: "ACTIVE",
          priority: 1,
          attempts: 1,
          maxAttempts: 5,
          idempotencyKey: "pay:ord_9482",
          correlationId: randomUUID(),
          processedAt: new Date(now - 45000),
        },
        {
          queueId: whatsappQ!.id,
          name: "send-whatsapp-status",
          payload: { phone: "+5598999990000", template: "order_dispatched" },
          status: "WAITING",
          priority: 10,
          attempts: 0,
          maxAttempts: 5,
          correlationId: randomUUID(),
        },
        {
          queueId: orderQ!.id,
          name: "sync-inventory-batch",
          payload: { sku: "SKU-4412", delta: -2 },
          status: "COMPLETED",
          priority: 10,
          attempts: 2,
          maxAttempts: 4,
          correlationId: randomUUID(),
          durationMs: 612,
          result: { synced: true },
          processedAt: new Date(now - 600000),
          completedAt: new Date(now - 599388),
        },
      ],
    });

    const failedJob = await prisma.job.create({
      data: {
        queueId: customerQ!.id,
        name: "notify-external-crm",
        payload: { customerId: "cus_771", event: "customer.upgraded" },
        status: "FAILED",
        priority: 10,
        attempts: 3,
        maxAttempts: 3,
        correlationId: randomUUID(),
        errorMessage: "Timeout na API externa após 5000ms",
        durationMs: 5004,
        processedAt: new Date(now - 900000),
      },
    });

    await prisma.jobAttempt.createMany({
      data: [
        {
          jobId: failedJob.id,
          attemptNum: 1,
          status: "FAILED",
          durationMs: 5002,
          errorMessage: "Timeout na API externa após 5000ms",
        },
        {
          jobId: failedJob.id,
          attemptNum: 2,
          status: "FAILED",
          durationMs: 5005,
          errorMessage: "Timeout na API externa após 5000ms",
        },
        {
          jobId: failedJob.id,
          attemptNum: 3,
          status: "FAILED",
          durationMs: 5004,
          errorMessage: "Timeout na API externa após 5000ms",
        },
      ],
    });

    await prisma.deadLetterJob.create({
      data: {
        queueId: customerQ!.id,
        originalJobId: failedJob.id,
        name: failedJob.name,
        payload: failedJob.payload as object,
        attempts: 3,
        failureReason: "Timeout: API externa não respondeu em 5000ms",
        attemptLogs: [
          { attemptNum: 1, error: "Timeout 5000ms" },
          { attemptNum: 2, error: "Timeout 5000ms" },
          { attemptNum: 3, error: "Timeout 5000ms — encaminhado para DLQ" },
        ],
      },
    });
  }

  const existingEndpoints = await prisma.webhookEndpoint.count({
    where: { projectId: sanyrProject.id },
  });

  if (existingEndpoints === 0) {
    const rawSecret = "whsec_demo_pulsequeue_secret_2026";
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        projectId: sanyrProject.id,
        url: "https://api.exemplo.com.br/webhooks/pulsequeue",
        description: "Endpoint principal de eventos de pagamento e pedidos",
        events: ["payment.confirmed", "order.created", "job.failed"],
        secretHash: sha256Hex(rawSecret),
        secretEnc: encryptSecret(rawSecret, webhookEncKey),
        timeoutMs: 5000,
      },
    });

    const event = await prisma.webhookEvent.create({
      data: {
        projectId: sanyrProject.id,
        eventType: "payment.confirmed",
        payload: { orderId: "ord_9481", amount: 149.9 },
        correlationId: randomUUID(),
      },
    });

    await prisma.webhookDelivery.createMany({
      data: [
        {
          endpointId: endpoint.id,
          eventId: event.id,
          status: "SUCCESS",
          attempt: 1,
          httpStatus: 200,
          responseBody: '{"received":true}',
          durationMs: 142,
          deliveredAt: new Date(),
        },
        {
          endpointId: endpoint.id,
          eventId: event.id,
          status: "FAILED",
          attempt: 3,
          httpStatus: 502,
          responseBody: "Bad Gateway",
          errorMessage: "HTTP 502",
          durationMs: 890,
        },
      ],
    });
  }

  const existingLogs = await prisma.auditLog.count({
    where: { projectId: sanyrProject.id },
  });

  if (existingLogs === 0) {
    await prisma.auditLog.createMany({
      data: [
        {
          organizationId: org.id,
          projectId: sanyrProject.id,
          actorId: user.id,
          action: "project.seeded",
          resource: "project",
          resourceId: sanyrProject.id,
          correlationId: randomUUID(),
          details: { queues: 5, demo: true },
        },
        {
          organizationId: org.id,
          projectId: sanyrProject.id,
          actorId: user.id,
          action: "job.completed",
          resource: "job",
          correlationId: randomUUID(),
          details: { queue: "email-notifications", durationMs: 284 },
        },
        {
          organizationId: org.id,
          projectId: sanyrProject.id,
          actorId: user.id,
          action: "dlq.routed",
          resource: "dead_letter_job",
          correlationId: randomUUID(),
          details: { queue: "customer-events", reason: "Timeout 5000ms" },
        },
      ],
    });
  }

  console.log(`Seed de demonstração concluído com sucesso para ${demoEmail}.`);
}

seed()
  .catch((err) => {
    console.error("Erro ao executar seed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
