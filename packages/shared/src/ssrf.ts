import { lookup } from "node:dns/promises";
import net from "node:net";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "postgres",
  "redis",
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  ".local",
  ".internal",
  ".localhost",
  ".home.arpa",
  ".svc.cluster.local",
];

const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return -1;
  }
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

function inCidr4(ipInt: number, baseIp: string, prefix: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  if (ipInt < 0 || baseInt < 0) return true;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const version = net.isIP(ip);

  if (version === 4) {
    const num = ipv4ToInt(ip);
    const reservedRanges: Array<[string, number]> = [
      ["0.0.0.0", 8],          // "This network"
      ["10.0.0.0", 8],         // RFC1918
      ["100.64.0.0", 10],      // CGNAT RFC6598
      ["127.0.0.0", 8],        // Loopback
      ["169.254.0.0", 16],     // Link-local & Cloud Metadata (AWS/GCP/Azure)
      ["172.16.0.0", 12],      // RFC1918
      ["192.0.0.0", 24],       // IETF Protocol Assignments
      ["192.0.2.0", 24],       // TEST-NET-1
      ["192.168.0.0", 16],     // RFC1918
      ["198.18.0.0", 15],      // Benchmarking
      ["198.51.100.0", 24],    // TEST-NET-2
      ["203.0.113.0", 24],     // TEST-NET-3
      ["224.0.0.0", 4],        // Multicast
      ["240.0.0.0", 4],        // Reserved / Broadcast
    ];
    return reservedRanges.some(([base, prefix]) => inCidr4(num, base, prefix));
  }

  if (version === 6) {
    // IPv4-mapped IPv6 (ex.: ::ffff:127.0.0.1 ou ::ffff:169.254.169.254)
    if (ip.startsWith("::ffff:")) {
      const mapped = ip.slice(7);
      if (net.isIP(mapped) === 4) {
        return isPrivateOrReservedIp(mapped);
      }
      return true;
    }

    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // Unique local (fc00::/7)
    if (/^fe[89ab]/.test(ip)) return true; // Link-local (fe80::/10)
    if (ip.startsWith("ff")) return true; // Multicast (ff00::/8)
    if (ip.startsWith("2001:db8:")) return true; // Documentation
    return false;
  }

  // Se não é um IP reconhecido, bloqueia por segurança
  return true;
}

export interface SafeUrlValidationOptions {
  allowCustomPorts?: boolean;
  dnsLookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export function assertSyntacticallySafeWebhookUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("URL de destino inválida.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Apenas protocolos HTTP e HTTPS são permitidos.");
  }

  if (parsed.username || parsed.password) {
    throw new Error("URLs com credenciais embutidas não são permitidas.");
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) {
    throw new Error("Hostname de destino ausente.");
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new Error("Destinos internos ou locais são bloqueados por proteção contra SSRF.");
  }

  if (net.isIP(host) !== 0 && isPrivateOrReservedIp(host)) {
    throw new Error("Endereços IP privados, loopback ou reservados são bloqueados (SSRF).");
  }

  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (!ALLOWED_PORTS.has(port)) {
    throw new Error(`Porta ${port} não permitida para entrega de webhooks.`);
  }

  return parsed;
}

export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: SafeUrlValidationOptions = {}
): Promise<{ url: URL; resolvedAddresses: string[] }> {
  const parsed = assertSyntacticallySafeWebhookUrl(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error("Endereço IP bloqueado por política anti-SSRF.");
    }
    return { url: parsed, resolvedAddresses: [host] };
  }

  const resolver =
    options.dnsLookupFn ??
    (async (h: string) => {
      const entries = await lookup(h, { all: true, verbatim: true });
      return entries.map((e) => ({ address: e.address, family: e.family }));
    });

  const records = await resolver(host).catch(() => {
    throw new Error("Falha ao resolver DNS do endpoint de destino.");
  });

  if (!records || records.length === 0) {
    throw new Error("Nenhum endereço IP resolvido para o endpoint de destino.");
  }

  const addresses: string[] = [];
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(
        `Resolução DNS retornou endereço privado ou reservado (${record.address}), bloqueado por proteção anti-SSRF.`
      );
    }
    addresses.push(record.address);
  }

  return { url: parsed, resolvedAddresses: addresses };
}

export async function readBoundedResponseText(
  response: Response,
  maxBytes = 65_536
): Promise<string> {
  if (!response.body) {
    const text = await response.text().catch(() => "");
    return text.slice(0, maxBytes);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const remaining = maxBytes - total;
        if (remaining <= 0) {
          await reader.cancel().catch(() => {});
          break;
        }
        chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
        total += Math.min(value.byteLength, remaining);
      }
    }
  } catch {
    // Ignora abort/fechamento após atingir o teto seguro
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}
