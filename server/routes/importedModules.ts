import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response, type Router } from 'express';
import { requireAdmin } from '../saas/authMiddleware.ts';

export interface ImportedModuleMeta {
  id: string;
  fileName: string;
  extension: string;
  exists: boolean;
  readable: boolean;
  isBinary: boolean;
  sizeBytes: number | null;
  lineCount: number | null;
  sha256: string | null;
  updatedAtIso: string | null;
  note: string;
}

interface WhitelistedModule {
  id: string;
  fileName: string;
  isBinary: boolean;
  note: string;
}

// Strict read-only allowlist — never accepts arbitrary paths from requests.
const IMPORTED_MODULES_ALLOWLIST: readonly WhitelistedModule[] = [
  {
    id: 'gen-tsx',
    fileName: 'Gen.tsx',
    isBinary: false,
    note: 'Fichier texte UTF-8 accessible en lecture seule (aucune exécution ni modification).',
  },
  {
    id: 'generateur-ts-1-txt',
    fileName: 'générateur.ts-1.txt',
    isBinary: false,
    note: 'Fichier texte UTF-8 accessible en lecture seule (aucune exécution ni modification).',
  },
  {
    id: 'generateur-ts-doc',
    fileName: 'générateur.ts.doc',
    isBinary: true,
    note: 'Document binaire Word/WPS (.doc) — affichage des métadonnées uniquement, sans exécution ni conversion.',
  },
  {
    id: 'generateur-ts-txt',
    fileName: 'générateur.ts.txt',
    isBinary: false,
    note: 'Fichier texte UTF-8 accessible en lecture seule (aucune exécution ni modification).',
  },
];

const ALLOWLIST_BY_ID = new Map<string, WhitelistedModule>(
  IMPORTED_MODULES_ALLOWLIST.map((entry) => [entry.id, entry]),
);

function buildModuleMeta(rootDir: string, entry: WhitelistedModule): ImportedModuleMeta {
  const fullPath = path.resolve(rootDir, entry.fileName);
  const extension = path.extname(entry.fileName) || '';
  if (!fullPath.startsWith(rootDir + path.sep)) {
    return {
      id: entry.id,
      fileName: entry.fileName,
      extension,
      exists: false,
      readable: false,
      isBinary: entry.isBinary,
      sizeBytes: null,
      lineCount: null,
      sha256: null,
      updatedAtIso: null,
      note: 'Chemin invalide refusé par la politique de sécurité.',
    };
  }

  try {
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) {
      return {
        id: entry.id,
        fileName: entry.fileName,
        extension,
        exists: false,
        readable: false,
        isBinary: entry.isBinary,
        sizeBytes: null,
        lineCount: null,
        sha256: null,
        updatedAtIso: null,
        note: 'Entrée présente mais ce n’est pas un fichier standard.',
      };
    }

    const buf = fs.readFileSync(fullPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const lineCount = entry.isBinary ? null : buf.toString('utf8').split(/\r?\n/).length;

    return {
      id: entry.id,
      fileName: entry.fileName,
      extension,
      exists: true,
      readable: true,
      isBinary: entry.isBinary,
      sizeBytes: stat.size,
      lineCount,
      sha256,
      updatedAtIso: stat.mtime.toISOString(),
      note: entry.note,
    };
  } catch {
    return {
      id: entry.id,
      fileName: entry.fileName,
      extension,
      exists: false,
      readable: false,
      isBinary: entry.isBinary,
      sizeBytes: null,
      lineCount: null,
      sha256: null,
      updatedAtIso: null,
      note: 'Fichier introuvable ou inaccessible à la racine du projet.',
    };
  }
}

/**
 * Standalone read-only Express router exposing presence metadata and original
 * read-only text content for the four whitelisted imported files.
 * Not mounted automatically so server.ts remains untouched until approved.
 */
export function createImportedModulesRouter(rootDir: string = process.cwd()): Router {
  const router = express.Router();
  const safeRoot = path.resolve(rootDir);

  router.get('/', requireAdmin, (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const files = IMPORTED_MODULES_ALLOWLIST.map((entry) => buildModuleMeta(safeRoot, entry));
    res.json({
      ok: true,
      readOnly: true,
      integrationActive: false,
      files,
    });
  });

  router.get('/:id/content', requireAdmin, (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const id = String(req.params.id ?? '');
    const entry = ALLOWLIST_BY_ID.get(id);
    if (!entry) {
      res.status(404).json({ ok: false, error: 'Fichier non autorisé ou inconnu.' });
      return;
    }

    const meta = buildModuleMeta(safeRoot, entry);
    if (!meta.exists || !meta.readable) {
      res.status(404).json({ ok: false, error: 'Fichier introuvable ou illisible.', meta });
      return;
    }

    if (entry.isBinary) {
      res.json({
        ok: true,
        readOnly: true,
        meta,
        content: null,
        binaryMessage:
          'Ce fichier est un document binaire Microsoft Word / WPS Office (.doc). Son contenu brut n’est pas affiché ni exécuté dans le navigateur.',
      });
      return;
    }

    try {
      const fullPath = path.resolve(safeRoot, entry.fileName);
      const rawContent = fs.readFileSync(fullPath, 'utf8').replace(/^\uFEFF/, '');
      res.json({
        ok: true,
        readOnly: true,
        meta,
        content: rawContent,
        binaryMessage: null,
      });
    } catch {
      res.status(500).json({ ok: false, error: 'Impossible de lire le fichier en lecture seule.', meta });
    }
  });

  return router;
}
