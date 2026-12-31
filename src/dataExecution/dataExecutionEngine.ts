import { sanitizeLiveAppConfigPatch } from './liveAppConfig.ts';

export const DATA_EXEC_LIMITS = {
  maxTitleLength: 160,
  maxRawInputLength: 100000,
  maxOutputLength: 100000,
  maxSummaryLength: 1000,
  maxErrorLength: 2000,
  maxFileNameLength: 256,
  maxActionLength: 80,
} as const;

export type DataInputType = 'TEXT' | 'JSON' | 'PARAMS' | 'INSTRUCTION' | 'FILE';
export type DataExecutionStatus = 'SAVED' | 'SUCCESS' | 'WARNING' | 'ERROR';

export interface DataExecutionInput {
  rawInput: string;
  inputType: DataInputType;
  sourceFileName?: string;
}

export interface DataExecutionHandlerResult {
  status: 'SUCCESS' | 'WARNING' | 'ERROR';
  summary: string;
  output: string;
  errorMessage?: string;
}

export interface DataExecutionHandler {
  id: string;
  label: string;
  description: string;
  builtIn: boolean;
  execute: (input: DataExecutionInput) => Promise<DataExecutionHandlerResult> | DataExecutionHandlerResult;
}

export interface DataExecutionOutcome {
  action: string;
  detectedType: DataInputType;
  status: 'SUCCESS' | 'WARNING' | 'ERROR';
  summary: string;
  output: string;
  errorMessage: string;
  durationMs: number;
}

function truncate(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, Math.max(0, maxLen - 3))}...`;
}

function measureJsonDepth(value: unknown, current = 0): number {
  if (current > 64 || value === null || typeof value !== 'object') return current;
  if (Array.isArray(value)) {
    let max = current + 1;
    for (const item of value) {
      const d = measureJsonDepth(item, current + 1);
      if (d > max) max = d;
    }
    return max;
  }
  let max = current + 1;
  for (const key of Object.keys(value as Record<string, unknown>)) {
    const d = measureJsonDepth((value as Record<string, unknown>)[key], current + 1);
    if (d > max) max = d;
  }
  return max;
}

function collectKeyPaths(value: unknown, prefix = '', out: Array<{ path: string; type: string }> = []): Array<{ path: string; type: string }> {
  if (out.length >= 500) return out;
  if (value === null) {
    out.push({ path: prefix || '$', type: 'null' });
    return out;
  }
  if (Array.isArray(value)) {
    out.push({ path: prefix || '$', type: `array(${value.length})` });
    if (value.length > 0) {
      collectKeyPaths(value[0], `${prefix || '$'}[0]`, out);
    }
    return out;
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (!prefix) {
      out.push({ path: '$', type: `object(${keys.length} clés)` });
    }
    for (const key of keys) {
      if (out.length >= 500) break;
      const nextPath = prefix ? `${prefix}.${key}` : key;
      const v = rec[key];
      const vType = v === null ? 'null' : Array.isArray(v) ? `array(${v.length})` : typeof v;
      out.push({ path: nextPath, type: vType });
      if (v !== null && typeof v === 'object') {
        collectKeyPaths(v, nextPath, out);
      }
    }
    return out;
  }
  out.push({ path: prefix || '$', type: typeof value });
  return out;
}

function sortJsonKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonKeys);
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortJsonKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

function parseParamsText(raw: string): {
  params: Record<string, string>;
  duplicates: string[];
  invalidLines: Array<{ lineNumber: number; text: string }>;
  ignoredComments: number;
} {
  const params: Record<string, string> = {};
  const duplicates: string[] = [];
  const invalidLines: Array<{ lineNumber: number; text: string }> = [];
  let ignoredComments = 0;

  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith(';')) {
      ignoredComments += 1;
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    const colIdx = trimmed.indexOf(':');
    let sepIdx = -1;
    if (eqIdx > 0 && (colIdx < 0 || eqIdx < colIdx)) sepIdx = eqIdx;
    else if (colIdx > 0) sepIdx = colIdx;

    if (sepIdx <= 0) {
      invalidLines.push({ lineNumber: i + 1, text: truncate(trimmed, 120) });
      continue;
    }

    const key = trimmed.slice(0, sepIdx).trim();
    const val = trimmed.slice(sepIdx + 1).trim();
    if (!key) {
      invalidLines.push({ lineNumber: i + 1, text: truncate(trimmed, 120) });
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(params, key)) {
      duplicates.push(key);
    }
    params[key] = val;
  }

  return { params, duplicates, invalidLines, ignoredComments };
}

export function detectInputType(raw: string, sourceFileName?: string): DataInputType {
  if (sourceFileName && sourceFileName.trim().length > 0) return 'FILE';
  const trimmed = raw.trim();
  if (!trimmed) return 'TEXT';
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        typeof (parsed as Record<string, unknown>).operation === 'string'
      ) {
        return 'INSTRUCTION';
      }
      return 'JSON';
    } catch {
      return 'JSON';
    }
  }
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#') && !l.trim().startsWith('//'));
  const kvLines = lines.filter((l) => /^[a-zA-Z0-9_.\-]+\s*[=:]\s*.+/.test(l.trim()));
  if (lines.length > 0 && kvLines.length / lines.length >= 0.6) {
    return 'PARAMS';
  }
  return 'TEXT';
}

const handlerRegistry = new Map<string, DataExecutionHandler>();

/**
 * Registers a safe declarative execution handler so future NOVEXIA modules
 * can connect to the Data Execution Center without rewriting its UI or storage.
 */
export function registerExecutionHandler(handler: DataExecutionHandler): void {
  const id = handler.id.trim().toUpperCase().slice(0, DATA_EXEC_LIMITS.maxActionLength);
  if (!id) throw new Error('Identifiant de traitement invalide.');
  handlerRegistry.set(id, { ...handler, id });
}

export function getExecutionHandlers(): DataExecutionHandler[] {
  return Array.from(handlerRegistry.values());
}

// ── Built-in Safe, Deterministic Handlers (NO eval / NO Function / NO shell) ──

registerExecutionHandler({
  id: 'VALIDATE_JSON',
  label: 'Valider JSON',
  description: 'Vérifie la syntaxe JSON, calcule le nombre de clés, la profondeur et les types.',
  builtIn: true,
  execute: ({ rawInput }) => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return {
        status: 'ERROR',
        summary: 'Aucune donnée JSON fournie.',
        output: '',
        errorMessage: 'La zone de saisie est vide.',
      };
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const isArray = Array.isArray(parsed);
      const isObject = parsed !== null && typeof parsed === 'object' && !isArray;
      const topKeys = isObject ? Object.keys(parsed as Record<string, unknown>) : [];
      const depth = measureJsonDepth(parsed);
      const report = {
        valid: true,
        rootType: isArray ? 'array' : isObject ? 'object' : parsed === null ? 'null' : typeof parsed,
        topLevelCount: isArray ? parsed.length : topKeys.length,
        topLevelKeys: topKeys.slice(0, 100),
        maxDepth: depth,
        bytesUtf8: new TextEncoder().encode(trimmed).length,
      };
      return {
        status: 'SUCCESS',
        summary: `JSON valide (${report.rootType}, profondeur ${depth}, ${report.topLevelCount} élément(s) racine).`,
        output: JSON.stringify(report, null, 2),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        status: 'ERROR',
        summary: 'Syntaxe JSON invalide.',
        output: '',
        errorMessage: msg,
      };
    }
  },
});

registerExecutionHandler({
  id: 'FORMAT_JSON',
  label: 'Formater & trier JSON',
  description: 'Normalise un objet/tableau JSON avec indentation propre et clés triées.',
  builtIn: true,
  execute: ({ rawInput }) => {
    try {
      const parsed = JSON.parse(rawInput.trim()) as unknown;
      const formatted = JSON.stringify(sortJsonKeys(parsed), null, 2);
      return {
        status: 'SUCCESS',
        summary: `JSON formaté avec succès (${formatted.split('\n').length} lignes).`,
        output: formatted,
      };
    } catch (err) {
      return {
        status: 'ERROR',
        summary: 'Impossible de formater : JSON invalide.',
        output: '',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  },
});

registerExecutionHandler({
  id: 'EXTRACT_KEYS',
  label: 'Extraire la structure JSON',
  description: 'Liste tous les chemins de clés et types de données (limité à 500 entrées).',
  builtIn: true,
  execute: ({ rawInput }) => {
    try {
      const parsed = JSON.parse(rawInput.trim()) as unknown;
      const paths = collectKeyPaths(parsed);
      return {
        status: 'SUCCESS',
        summary: `${paths.length} chemin(s) de données extrait(s).`,
        output: paths.map((p) => `${p.path} : ${p.type}`).join('\n'),
      };
    } catch (err) {
      return {
        status: 'ERROR',
        summary: 'Extraction impossible : JSON invalide.',
        output: '',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  },
});

registerExecutionHandler({
  id: 'PARSE_PARAMS',
  label: 'Analyser paramètres (clé=valeur)',
  description: 'Convertit des lignes clé=valeur ou clé:valeur en JSON structuré et signale les anomalies.',
  builtIn: true,
  execute: ({ rawInput }) => {
    const result = parseParamsText(rawInput);
    const keyCount = Object.keys(result.params).length;
    if (keyCount === 0 && result.invalidLines.length > 0) {
      return {
        status: 'ERROR',
        summary: 'Aucun paramètre valide détecté.',
        output: JSON.stringify(result, null, 2),
        errorMessage: `${result.invalidLines.length} ligne(s) invalide(s). Utilisez le format cle=valeur ou cle: valeur.`,
      };
    }
    const hasWarnings = result.duplicates.length > 0 || result.invalidLines.length > 0;
    return {
      status: hasWarnings ? 'WARNING' : 'SUCCESS',
      summary: `${keyCount} paramètre(s) extrait(s)${
        hasWarnings
          ? ` (${result.duplicates.length} doublon(s), ${result.invalidLines.length} ligne(s) ignorée(s))`
          : ''
      }.`,
      output: JSON.stringify(result, null, 2),
    };
  },
});

registerExecutionHandler({
  id: 'ANALYZE_TEXT',
  label: 'Analyser texte / fichier',
  description: 'Calcule les statistiques détaillées (lignes, mots, octets, URLs, blocs numériques).',
  builtIn: true,
  execute: ({ rawInput, sourceFileName }) => {
    const lines = rawInput.length === 0 ? [] : rawInput.split(/\r?\n/);
    const nonEmptyLines = lines.filter((l) => l.trim().length > 0).length;
    const words = rawInput.trim() ? rawInput.trim().split(/\s+/).length : 0;
    const bytesUtf8 = new TextEncoder().encode(rawInput).length;
    const urls = rawInput.match(/https?:\/\/[^\s"'<>]+/g) ?? [];
    const numbers = rawInput.match(/\b\d+(?:[.,]\d+)?\b/g) ?? [];
    const emails = rawInput.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) ?? [];
    const report = {
      sourceFileName: sourceFileName ?? null,
      characters: rawInput.length,
      bytesUtf8,
      totalLines: lines.length,
      nonEmptyLines,
      wordCount: words,
      detectedUrls: urls.length,
      detectedNumbers: numbers.length,
      detectedEmails: emails.length,
      preview: truncate(rawInput.trim(), 280),
    };
    return {
      status: 'SUCCESS',
      summary: `Analyse terminée : ${words} mot(s), ${lines.length} ligne(s), ${bytesUtf8} octet(s).`,
      output: JSON.stringify(report, null, 2),
    };
  },
});

registerExecutionHandler({
  id: 'STRUCTURED_INSTRUCTION',
  label: 'Exécuter instruction structurée',
  description: 'Exécute une commande JSON déclarative { "operation": "<HANDLER>", "payload": ... } via la liste blanche.',
  builtIn: true,
  execute: async (input) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(input.rawInput.trim());
    } catch (err) {
      return {
        status: 'ERROR',
        summary: 'Instruction structurée invalide (JSON attendu).',
        output: '',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        status: 'ERROR',
        summary: 'Format d’instruction invalide.',
        output: '',
        errorMessage: 'Attendu : objet JSON { "operation": "VALIDATE_JSON", "payload": ... }.',
      };
    }

    const obj = parsed as Record<string, unknown>;
    const targetOp = typeof obj.operation === 'string' ? obj.operation.trim().toUpperCase() : '';
    if (!targetOp || targetOp === 'STRUCTURED_INSTRUCTION' || targetOp === 'AUTO_DETECT') {
      return {
        status: 'ERROR',
        summary: 'Opération non autorisée ou manquante.',
        output: '',
        errorMessage: `Opération "${targetOp || 'vide'}" refusée. Utilisez un handler enregistré.`,
      };
    }

    const targetHandler = handlerRegistry.get(targetOp);
    if (!targetHandler) {
      const available = getExecutionHandlers()
        .map((h) => h.id)
        .filter((id) => id !== 'AUTO_DETECT' && id !== 'STRUCTURED_INSTRUCTION')
        .join(', ');
      return {
        status: 'ERROR',
        summary: `Handler inconnu : ${targetOp}.`,
        output: '',
        errorMessage: `Opérations autorisées : ${available}.`,
      };
    }

    const payloadRaw =
      typeof obj.payload === 'string'
        ? obj.payload
        : obj.payload !== undefined
          ? JSON.stringify(obj.payload, null, 2)
          : '';
    const subResult = await targetHandler.execute({
      rawInput: payloadRaw,
      inputType: input.inputType,
      sourceFileName: input.sourceFileName,
    });
    return {
      ...subResult,
      summary: `[${targetOp}] ${subResult.summary}`,
    };
  },
});

registerExecutionHandler({
  id: 'READ_APP_CONFIG',
  label: 'Lire la config live (Firebase)',
  description: 'Lit la configuration globale active (app_config/global) depuis Firebase en JSON éditable.',
  builtIn: true,
  execute: async () => {
    const { loadPublicAppConfigFromFirestore } = await import('../services/firestoreSync.ts');
    const cfg = await loadPublicAppConfigFromFirestore(6000);
    if (!cfg) {
      return {
        status: 'WARNING',
        summary: 'Aucune configuration cloud trouvée dans app_config/global.',
        output: JSON.stringify(
          {
            paymentsEnabled: true,
            siteSettings: {},
            featureFlags: {},
            pageConfig: {},
          },
          null,
          2,
        ),
      };
    }
    const clean = {
      paymentsEnabled: cfg.paymentsEnabled,
      siteSettings: cfg.siteSettings ?? {},
      featureFlags: cfg.featureFlags ?? {},
      pageConfig: cfg.pageConfig ?? {},
      appSettings: cfg.appSettings ?? {},
    };
    return {
      status: 'SUCCESS',
      summary: `Configuration live chargée (mise à jour par ${cfg.updatedBy}).`,
      output: JSON.stringify(clean, null, 2),
    };
  },
});

registerExecutionHandler({
  id: 'APPLY_APP_CONFIG',
  label: 'Appliquer modifs live (Firebase)',
  description: 'Valide et applique immédiatement des changements (bannière, thème, modules, maintenance, mode gratuit/payant) dans Firebase app_config/global.',
  builtIn: true,
  execute: async ({ rawInput }) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawInput.trim());
    } catch (err) {
      return {
        status: 'ERROR',
        summary: 'Configuration JSON invalide.',
        output: '',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const validation = sanitizeLiveAppConfigPatch(parsed);
    if (!validation.valid) {
      return {
        status: 'ERROR',
        summary: 'Validation refusée — aucune modification appliquée.',
        output: JSON.stringify({ errors: validation.errors, warnings: validation.warnings }, null, 2),
        errorMessage: validation.errors.join('\n'),
      };
    }

    const { saveAdminAppConfigToFirestore } = await import('../services/firestoreSync.ts');
    const saved = await saveAdminAppConfigToFirestore(validation.patch);
    if (!saved.synced) {
      return {
        status: 'ERROR',
        summary: 'Impossible d’enregistrer dans Firebase app_config/global.',
        output: JSON.stringify({ appliedKeys: validation.appliedKeys, warnings: validation.warnings }, null, 2),
        errorMessage: saved.userMessageFr || saved.reason || 'Erreur Firestore.',
      };
    }

    return {
      status: validation.warnings.length > 0 ? 'WARNING' : 'SUCCESS',
      summary: `Modifications appliquées EN DIRECT dans Firebase (${validation.appliedKeys.length} paramètre(s)).`,
      output: JSON.stringify(
        {
          verifiedByServerReadback: Boolean(saved.verified),
          appliedKeys: validation.appliedKeys,
          warnings: validation.warnings,
          savedPatch: validation.patch,
        },
        null,
        2,
      ),
    };
  },
});

registerExecutionHandler({
  id: 'AUTO_DETECT',
  label: 'Auto-détection intelligente',
  description: 'Détecte automatiquement JSON, instruction structurée, paramètres ou texte et applique le traitement sûr adapté.',
  builtIn: true,
  execute: async (input) => {
    const detected = detectInputType(input.rawInput, undefined);
    if (detected === 'INSTRUCTION') {
      return handlerRegistry.get('STRUCTURED_INSTRUCTION')!.execute(input);
    }
    if (detected === 'JSON') {
      return handlerRegistry.get('VALIDATE_JSON')!.execute(input);
    }
    if (detected === 'PARAMS') {
      return handlerRegistry.get('PARSE_PARAMS')!.execute(input);
    }
    return handlerRegistry.get('ANALYZE_TEXT')!.execute(input);
  },
});

export async function executeDataOperation(
  actionId: string,
  input: DataExecutionInput,
): Promise<DataExecutionOutcome> {
  const startedAt = performance.now();
  const normalizedAction = actionId.trim().toUpperCase().slice(0, DATA_EXEC_LIMITS.maxActionLength) || 'AUTO_DETECT';
  const detectedType = detectInputType(input.rawInput, input.sourceFileName);

  if (input.rawInput.length > DATA_EXEC_LIMITS.maxRawInputLength) {
    return {
      action: normalizedAction,
      detectedType,
      status: 'ERROR',
      summary: 'Volume de données dépassant la limite autorisée.',
      output: '',
      errorMessage: `Limite maximale : ${DATA_EXEC_LIMITS.maxRawInputLength.toLocaleString('fr-FR')} caractères.`,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  }

  const handler = handlerRegistry.get(normalizedAction);
  if (!handler) {
    return {
      action: normalizedAction,
      detectedType,
      status: 'ERROR',
      summary: `Traitement inconnu : ${normalizedAction}`,
      output: '',
      errorMessage: 'Ce traitement n’est pas enregistré dans le registre sécurisé.',
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  }

  try {
    const result = await handler.execute({
      rawInput: input.rawInput,
      inputType: input.inputType === 'FILE' ? 'FILE' : detectedType,
      sourceFileName: input.sourceFileName,
    });
    const durationMs = Math.min(300000, Math.max(0, Math.round(performance.now() - startedAt)));
    return {
      action: normalizedAction,
      detectedType: input.inputType === 'FILE' ? 'FILE' : detectedType,
      status: result.status,
      summary: truncate(result.summary || '', DATA_EXEC_LIMITS.maxSummaryLength),
      output: truncate(result.output || '', DATA_EXEC_LIMITS.maxOutputLength),
      errorMessage: truncate(result.errorMessage || '', DATA_EXEC_LIMITS.maxErrorLength),
      durationMs,
    };
  } catch (err) {
    const durationMs = Math.min(300000, Math.max(0, Math.round(performance.now() - startedAt)));
    return {
      action: normalizedAction,
      detectedType,
      status: 'ERROR',
      summary: 'Erreur inattendue lors du traitement.',
      output: '',
      errorMessage: truncate(err instanceof Error ? err.message : String(err), DATA_EXEC_LIMITS.maxErrorLength),
      durationMs,
    };
  }
}
