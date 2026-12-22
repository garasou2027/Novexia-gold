import crypto from 'node:crypto';
import path from 'node:path';

export const MAX_APK_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB
const FORBIDDEN_EXTENSIONS = ['.exe', '.msi', '.bat', '.cmd', '.sh', '.ps1', '.js', '.mjs', '.php', '.html', '.htm', '.dll'];
const DISALLOWED_CONTENT_TYPES = ['text/html', 'text/plain', 'application/json', 'application/javascript', 'text/javascript'];

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) {
    return true;
  }
  const v4MappedDotted = h.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4MappedDotted) {
    return isPrivateOrLoopbackHost(v4MappedDotted[1]);
  }
  const v4MappedHex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    return isPrivateOrLoopbackHost(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
  }
  // IPv4 literal check
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a >= 224) return true;
  }
  return false;
}

export function validateOfficialSiteUrl(raw: string): { valid: boolean; normalized: string; reason?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, normalized: '' };
  if (trimmed.length > 500) {
    return { valid: false, normalized: '', reason: 'URL trop longue (maximum 500 caractères).' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', reason: 'Format d’URL invalide. Exemple : https://votresite.com' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, normalized: '', reason: 'L’URL officielle doit obligatoirement utiliser HTTPS (https://).' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, normalized: '', reason: 'Les identifiants intégrés dans l’URL ne sont pas autorisés.' };
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return { valid: false, normalized: '', reason: 'Les adresses locales ou privées ne sont pas autorisées comme URL publique.' };
  }
  return { valid: true, normalized: parsed.toString() };
}

export function validateExternalApkUrl(raw: string): { valid: boolean; normalized: string; fileName: string; reason?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, normalized: '', fileName: '' };
  if (trimmed.length > 500) {
    return { valid: false, normalized: '', fileName: '', reason: 'URL APK trop longue (maximum 500 caractères).' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', fileName: '', reason: 'Format d’URL APK invalide.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, normalized: '', fileName: '', reason: 'L’URL de téléchargement APK doit obligatoirement utiliser HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, normalized: '', fileName: '', reason: 'Les identifiants dans l’URL APK sont interdits.' };
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return { valid: false, normalized: '', fileName: '', reason: 'Les adresses privées ou locales ne sont pas autorisées (sécurité anti-SSRF).' };
  }
  const lowerPath = parsed.pathname.toLowerCase();
  if (FORBIDDEN_EXTENSIONS.some((ext) => lowerPath.endsWith(ext))) {
    return { valid: false, normalized: '', fileName: '', reason: 'Type de fichier exécutable interdit. Seuls les fichiers .apk officiels sont acceptés.' };
  }
  if (!lowerPath.endsWith('.apk')) {
    return { valid: false, normalized: '', fileName: '', reason: 'L’URL doit pointer directement vers un fichier officiel se terminant par .apk.' };
  }
  const rawName = path.basename(parsed.pathname);
  return { valid: true, normalized: parsed.toString(), fileName: sanitizeApkFilename(rawName) };
}

export function sanitizeApkFilename(raw: string): string {
  const base = path.basename(raw.trim()).replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!base || base === '.' || base === '..') {
    return 'novexia-gold-ia-official.apk';
  }
  const lower = base.toLowerCase();
  if (FORBIDDEN_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return 'novexia-gold-ia-official.apk';
  }
  const withExt = lower.endsWith('.apk') ? base : `${base}.apk`;
  return withExt.slice(0, 120);
}

export function isValidApkExtension(raw: string): boolean {
  const base = path.basename(raw.trim()).toLowerCase();
  if (!base.endsWith('.apk')) return false;
  if (FORBIDDEN_EXTENSIONS.some((ext) => base.endsWith(ext))) return false;
  return true;
}

export function isValidApkMagicBytes(buf: Buffer): boolean {
  // Android APK files are signed ZIP archives starting with PK\x03\x04
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    buf[2] === 0x03 &&
    buf[3] === 0x04
  );
}

export function computeSha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

export interface RemoteApkVerification {
  ok: boolean;
  status: number;
  contentLength: number | null;
  contentType: string;
  sha256: string | null;
  summary: string;
}

export async function verifyRemoteApkExists(
  rawUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<RemoteApkVerification> {
  const check = validateExternalApkUrl(rawUrl);
  if (!check.valid || !check.normalized) {
    return {
      ok: false,
      status: 0,
      contentLength: null,
      contentType: '',
      sha256: null,
      summary: check.reason || 'URL APK manquante ou invalide.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    let resp = await fetcher(check.normalized, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
    });

    if (resp.url) {
      const finalParsed = new URL(resp.url);
      if (finalParsed.protocol !== 'https:' || isPrivateOrLoopbackHost(finalParsed.hostname)) {
        return {
          ok: false,
          status: resp.status,
          contentLength: null,
          contentType: '',
          sha256: null,
          summary: 'Redirection non autorisée (doit rester en HTTPS public).',
        };
      }
    }

    // Fallback to tiny Range GET if server refuses HEAD
    let magicValid = true;
    if (resp.status === 405 || resp.status === 501) {
      resp = await fetcher(check.normalized, {
        method: 'GET',
        headers: { Range: 'bytes=0-3' },
        redirect: 'follow',
        signal: controller.signal,
      });
      if (resp.url) {
        const finalParsed = new URL(resp.url);
        if (finalParsed.protocol !== 'https:' || isPrivateOrLoopbackHost(finalParsed.hostname)) {
          return {
            ok: false,
            status: resp.status,
            contentLength: null,
            contentType: '',
            sha256: null,
            summary: 'Redirection non autorisée (doit rester en HTTPS public).',
          };
        }
      }
      if (resp.ok || resp.status === 206) {
        const arr = Buffer.from(await resp.arrayBuffer());
        magicValid = isValidApkMagicBytes(arr);
      }
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    const contentRange = resp.headers.get('content-range') || '';
    const rangeTotalMatch = contentRange.match(/\/(\d+)$/);
    const lenHeader = resp.headers.get('content-length');
    const contentLength = rangeTotalMatch
      ? Number(rangeTotalMatch[1])
      : resp.status === 206
        ? null
        : lenHeader && /^\d+$/.test(lenHeader)
          ? Number(lenHeader)
          : null;

    if (!resp.ok && resp.status !== 206) {
      return {
        ok: false,
        status: resp.status,
        contentLength,
        contentType,
        sha256: null,
        summary: `Fichier APK introuvable ou inaccessible (HTTP ${resp.status}).`,
      };
    }

    if (DISALLOWED_CONTENT_TYPES.some((t) => contentType.includes(t))) {
      return {
        ok: false,
        status: resp.status,
        contentLength,
        contentType,
        sha256: null,
        summary: `La réponse distante n’est pas un fichier APK (${contentType || 'type inconnu'}).`,
      };
    }

    if (!magicValid) {
      return {
        ok: false,
        status: resp.status,
        contentLength,
        contentType,
        sha256: null,
        summary: 'Le fichier distant ne correspond pas à une archive APK Android valide (en-tête ZIP/APK invalide).',
      };
    }

    return {
      ok: true,
      status: resp.status,
      contentLength,
      contentType: contentType || 'application/vnd.android.package-archive',
      sha256: null,
      summary: `Fichier APK vérifié en ligne (HTTP ${resp.status}${contentLength ? `, ${formatFileSize(contentLength)}` : ''}).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Erreur réseau';
    return {
      ok: false,
      status: 0,
      contentLength: null,
      contentType: '',
      sha256: null,
      summary: `Impossible de vérifier le fichier APK distant (${msg}).`,
    };
  } finally {
    clearTimeout(timer);
  }
}
