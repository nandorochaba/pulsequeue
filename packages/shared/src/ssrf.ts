import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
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

const ALLOWED_PORTS = new Set([80, 443]);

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

function expandIpv6ToBigInt(ipRaw: string): bigint | null {
  let normalized = ipRaw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  // Remove zone index (ex.: fe80::1%eth0)
  const zoneIdx = normalized.indexOf("%");
  if (zoneIdx !== -1) {
    normalized = normalized.slice(0, zoneIdx);
  }

  // Converte sufixo IPv4 embutido (ex.: ::ffff:127.0.0.1 ou 64:ff9b::169.254.169.254)
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const v4Int = ipv4ToInt(normalized.slice(lastColon + 1));
    if (v4Int < 0) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0) return null;

  const groups =
    halves.length === 2 ? [...left, ...Array<string>(missing).fill("0"), ...right] : left;
  if (groups.length !== 8) return null;

  let acc = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    acc = (acc << 16n) + BigInt(parseInt(g, 16));
  }
  return acc;
}

function inCidr6(ipVal: bigint, baseIp: string, prefix: number): boolean {
  const baseVal = expandIpv6ToBigInt(baseIp);
  if (baseVal === null) return true;
  if (prefix === 0) return true;
  const shift = BigInt(128 - prefix);
  return (ipVal >> shift) === (baseVal >> shift);
}

function intToIpv4(num: number): string {
  return [
    (num >>> 24) & 0xff,
    (num >>> 16) & 0xff,
    (num >>> 8) & 0xff,
    num & 0xff,
  ].join(".");
}

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const cleanIp = ip.includes("%") ? ip.slice(0, ip.indexOf("%")) : ip;
  const version = net.isIP(cleanIp);

  if (version === 4) {
    const num = ipv4ToInt(cleanIp);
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
    const val = expandIpv6ToBigInt(cleanIp);
    if (val === null) return true;

    // IPv4-mapped (::ffff:0:0/96): valida os 32 bits inferiores contra todas as faixas IPv4
    if (inCidr6(val, "::ffff:0:0", 96)) {
      const embeddedV4 = intToIpv4(Number(val & 0xffffffffn));
      return isPrivateOrReservedIp(embeddedV4);
    }

    const reservedV6Ranges: Array<[string, number]> = [
      ["::", 96],              // Unspecified, ::1 loopback e IPv4-compatible deprecated
      ["::ffff:0:0:0", 96],    // IPv4-translated (RFC 2765)
      ["64:ff9b::", 96],       // NAT64 well-known prefix (RFC 6052)
      ["64:ff9b:1::", 48],     // NAT64 local-use prefix (RFC 8215)
      ["100::", 64],           // Discard-Only (RFC 6666)
      ["2001::", 32],          // Teredo tunneling
      ["2001:10::", 28],       // ORCHID
      ["2001:20::", 28],       // ORCHIDv2
      ["2001:db8::", 32],      // Documentation
      ["2002::", 16],          // 6to4 tunneling (pode embutir IPv4 privado)
      ["fc00::", 7],           // Unique Local Address (ULA)
      ["fe80::", 10],          // Link-Local
      ["fec0::", 10],          // Site-Local (deprecated)
      ["ff00::", 8],           // Multicast
    ];

    return reservedV6Ranges.some(([base, prefix]) => inCidr6(val, base, prefix));
  }

  // Se não é um IP reconhecido, bloqueia por segurança
  return true;
}

export interface SafeUrlValidationOptions {
  allowCustomPorts?: boolean;
  dnsLookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export function assertSyntacticallySafeWebhookUrl(
  rawUrl: string,
  options: { allowCustomPorts?: boolean } = {}
): URL {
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
  if (!options.allowCustomPorts && !ALLOWED_PORTS.has(port)) {
    throw new Error(`Porta ${port} não permitida para entrega de webhooks.`);
  }

  return parsed;
}

export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: SafeUrlValidationOptions = {}
): Promise<{ url: URL; resolvedAddresses: Array<{ address: string; family: 4 | 6 }> }> {
  const parsed = assertSyntacticallySafeWebhookUrl(rawUrl, {
    allowCustomPorts: options.allowCustomPorts,
  });
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  const directVersion = net.isIP(host);
  if (directVersion !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error("Endereço IP bloqueado por política anti-SSRF.");
    }
    return {
      url: parsed,
      resolvedAddresses: [{ address: host, family: directVersion as 4 | 6 }],
    };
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

  const addresses: Array<{ address: string; family: 4 | 6 }> = [];
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(
        `Resolução DNS retornou endereço privado ou reservado (${record.address}), bloqueado por proteção anti-SSRF.`
      );
    }
    const family = net.isIP(record.address);
    if (family !== 4 && family !== 6) {
      throw new Error("Endereço IP inválido retornado na resolução DNS.");
    }
    addresses.push({ address: record.address, family });
  }

  return { url: parsed, resolvedAddresses: addresses };
}

export interface PinnedHttpRequestInput {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  dnsLookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface PinnedHttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  bodyText: string;
}

/**
 * Executa requisição HTTP/HTTPS fixando (IP pinning) no socket TCP o endereço
 * já validado por assertSafeOutboundUrl, eliminando DNS Rebinding (TOCTOU) e
 * bloqueando redirecionamentos automáticos.
 */
export async function safePinnedHttpRequest(
  input: PinnedHttpRequestInput
): Promise<PinnedHttpResponse> {
  const { url: parsed, resolvedAddresses } = await assertSafeOutboundUrl(input.url, {
    dnsLookupFn: input.dnsLookupFn,
  });

  const pinned = resolvedAddresses[0]!;
  const isHttps = parsed.protocol === "https:";
  const timeoutMs = Math.min(Math.max(500, input.timeoutMs ?? 5000), 15_000);
  const maxBytes = input.maxResponseBytes ?? 65_536;

  return new Promise<PinnedHttpResponse>((resolve, reject) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    const requestHeaders: Record<string, string> = {
      ...(input.headers ?? {}),
    };
    if (input.body !== undefined && !requestHeaders["Content-Length"] && !requestHeaders["content-length"]) {
      requestHeaders["Content-Length"] = String(Buffer.byteLength(input.body, "utf8"));
    }

    const pinnedLookup = (
      _hostname: string,
      options: { all?: boolean } | ((err: NodeJS.ErrnoException | null, address: string, family: number) => void),
      callback?: (err: NodeJS.ErrnoException | null, address: unknown, family?: number) => void
    ) => {
      if (typeof options === "function") {
        options(null, pinned.address, pinned.family);
        return;
      }
      if (callback) {
        if (options?.all) {
          callback(null, [{ address: pinned.address, family: pinned.family }]);
        } else {
          callback(null, pinned.address, pinned.family);
        }
      }
    };

    const reqOptions: https.RequestOptions = {
      protocol: parsed.protocol,
      hostname: parsed.hostname.replace(/^\[|\]$/g, ""),
      port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
      path: `${parsed.pathname}${parsed.search}`,
      method: input.method ?? "POST",
      headers: requestHeaders,
      signal: controller.signal,
      lookup: pinnedLookup as unknown as https.RequestOptions["lookup"],
      ...(isHttps ? { servername: parsed.hostname.replace(/^\[|\]$/g, "") } : {}),
    };

    const transport = isHttps ? https : http;
    const req = transport.request(reqOptions, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        clearTimeout(timer);
        res.destroy();
        resolve({
          status,
          headers: res.headers,
          bodyText: "",
        });
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;
      let truncated = false;

      res.on("data", (chunk: Buffer) => {
        if (truncated) return;
        const remaining = maxBytes - total;
        if (remaining <= 0) {
          truncated = true;
          res.destroy();
          return;
        }
        if (chunk.byteLength > remaining) {
          chunks.push(chunk.subarray(0, remaining));
          total += remaining;
          truncated = true;
          res.destroy();
          return;
        }
        chunks.push(chunk);
        total += chunk.byteLength;
      });

      const finalize = () => {
        clearTimeout(timer);
        resolve({
          status,
          headers: res.headers,
          bodyText: Buffer.concat(chunks).toString("utf8"),
        });
      };

      res.on("end", finalize);
      res.on("close", () => {
        if (truncated) finalize();
      });
      res.on("error", (err) => {
        if (truncated) {
          finalize();
          return;
        }
        clearTimeout(timer);
        reject(err);
      });
    });

    req.on("error", (err) => {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        const abortErr = new Error(`Timeout após ${timeoutMs}ms`);
        abortErr.name = "AbortError";
        reject(abortErr);
        return;
      }
      reject(err);
    });

    if (input.body !== undefined) {
      req.write(input.body, "utf8");
    }
    req.end();
  });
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
