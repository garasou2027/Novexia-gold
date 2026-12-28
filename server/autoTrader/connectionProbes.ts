import dns from 'node:dns/promises';
import net from 'node:net';
import type { ConnectionTestResultDto } from '../../src/autoTrader/types.ts';

function isIpv4PrivateOrReserved(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast/reserved
  return false;
}

function isIpv6PrivateOrReserved(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
  if (lower.startsWith('fe80:')) return true; // link-local
  if (lower.startsWith('::ffff:')) {
    return isIpv4PrivateOrReserved(lower.slice(7));
  }
  return false;
}

export function isPrivateOrBlockedIp(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return isIpv4PrivateOrReserved(ip);
  if (kind === 6) return isIpv6PrivateOrReserved(ip);
  return true;
}

export function isAllowedHostString(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (!h || h.length > 253) return false;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === 'metadata.google.internal'
  ) {
    return false;
  }
  if (net.isIP(h) !== 0) {
    return !isPrivateOrBlockedIp(h);
  }
  return /^[a-z0-9.-]+$/.test(h) && !h.startsWith('.') && !h.endsWith('.') && !h.includes('..');
}

async function resolvePublicAddress(host: string): Promise<{ ok: true; address: string } | { ok: false; reason: string }> {
  if (!isAllowedHostString(host)) {
    return {
      ok: false,
      reason: 'Hôte bloqué par la politique de sécurité (adresses locales/privées/internes interdites).',
    };
  }
  if (net.isIP(host) !== 0) {
    return { ok: true, address: host };
  }
  try {
    const resolved = await dns.lookup(host, { verbatim: true });
    if (isPrivateOrBlockedIp(resolved.address)) {
      return {
        ok: false,
        reason: 'L’adresse résolue pointe vers un réseau privé ou réservé (connexion refusée).',
      };
    }
    return { ok: true, address: resolved.address };
  } catch {
    return { ok: false, reason: 'Impossible de résoudre le nom de domaine / serveur DNS.' };
  }
}

/**
 * Real TCP connectivity check to the configured Windows VPS IP & port (default RDP 3389).
 * Uses strict SSRF protection and never fakes success.
 */
export async function probeVpsTcp(ipOrHost: string, port: number): Promise<ConnectionTestResultDto> {
  const checkedAtUtc = new Date().toISOString();
  const host = ipOrHost.trim();
  if (!host) {
    return {
      target: 'VPS',
      ok: false,
      checkedAtUtc,
      latencyMs: null,
      statusLabel: 'EN ATTENTE',
      message: 'Aucune adresse IP VPS renseignée. Configurez le fournisseur et l’IP du VPS avant de tester.',
    };
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      target: 'VPS',
      ok: false,
      checkedAtUtc,
      latencyMs: null,
      statusLabel: 'DÉCONNECTÉ',
      message: 'Port de connexion VPS invalide (attendu : 1 à 65535).',
    };
  }

  const resolved = await resolvePublicAddress(host);
  if (!resolved.ok) {
    return {
      target: 'VPS',
      ok: false,
      checkedAtUtc,
      latencyMs: null,
      statusLabel: 'DÉCONNECTÉ',
      message: resolved.reason,
    };
  }

  const start = Date.now();
  return new Promise<ConnectionTestResultDto>((resolve) => {
    let settled = false;
    const finish = (ok: boolean, statusLabel: string, message: string) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // Ignore destroy errors
      }
      resolve({
        target: 'VPS',
        ok,
        checkedAtUtc,
        latencyMs: ok ? Date.now() - start : null,
        statusLabel,
        message,
      });
    };

    const socket = new net.Socket();
    socket.setTimeout(5000);
    socket.once('connect', () => {
      finish(
        true,
        'CONNECTÉ',
        `Connexion TCP vérifiée vers ${host}:${port} (${Date.now() - start} ms).`,
      );
    });
    socket.once('timeout', () => {
      finish(
        false,
        'DÉCONNECTÉ',
        `Délai expiré (5 s) en joignant ${host}:${port}. Vérifiez que le VPS est allumé et que le port est ouvert.`,
      );
    });
    socket.once('error', (err) => {
      finish(
        false,
        'DÉCONNECTÉ',
        `Échec réel de connexion TCP vers ${host}:${port} (${err.message}).`,
      );
    });
    socket.connect(port, resolved.address);
  });
}

/**
 * Real HTTPS connectivity check to the configured NOVEXIA API endpoint.
 * Blocks HTTP, private/loopback hosts, and redirects; never fakes success.
 */
export async function probeHttpsApi(
  targetUrl: string,
  bearerKey: string | null,
): Promise<ConnectionTestResultDto> {
  const checkedAtUtc = new Date().toISOString();
  const raw = targetUrl.trim();
  if (!raw) {
    return {
      target: 'API',
      ok: false,
      checkedAtUtc,
      latencyMs: null,
      statusLabel: 'EN ATTENTE DE CONFIGURATION',
      message: 'Aucune URL API renseignée. Saisissez une URL HTTPS valide puis enregistrez.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return {
      target: 'API',
      ok: false,
      checkedAtUtc,
      latencyMs: null,
      statusLabel: 'ERREUR',
      message: 'URL API invalide.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      target: 'API',
      ok: false,
      checkedAtUtc,
      latencyMs: null,
      statusLabel: 'ERREUR',
      message: 'Protocole HTTPS strictement requis pour tester l’API.',
    };
  }

  const resolved = await resolvePublicAddress(parsed.hostname);
  if (!resolved.ok) {
    return {
      target: 'API',
      ok: false,
      checkedAtUtc,
      latencyMs: null,
      statusLabel: 'ERREUR',
      message: resolved.reason,
    };
  }

  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (bearerKey) {
      headers.Authorization = `Bearer ${bearerKey}`;
    }
    const res = await fetch(parsed.toString(), {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;
    if (res.status >= 200 && res.status < 300) {
      return {
        target: 'API',
        ok: true,
        checkedAtUtc,
        latencyMs,
        statusLabel: 'CONNECTÉ',
        message: `Réponse HTTPS réelle HTTP ${res.status} en ${latencyMs} ms.`,
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        target: 'API',
        ok: false,
        checkedAtUtc,
        latencyMs,
        statusLabel: 'ERREUR',
        message: `Serveur joint (HTTP ${res.status}) mais clé API refusée ou manquante.`,
      };
    }
    return {
      target: 'API',
      ok: false,
      checkedAtUtc,
      latencyMs,
      statusLabel: 'ERREUR',
      message: `Le serveur a répondu avec HTTP ${res.status} (vérification non validée).`,
    };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Délai expiré (5 s) lors de la vérification HTTPS.'
        : `Échec réseau HTTPS : ${err instanceof Error ? err.message : 'Erreur inconnue'}.`;
    return {
      target: 'API',
      ok: false,
      checkedAtUtc,
      latencyMs: null,
      statusLabel: 'ERREUR',
      message: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}
