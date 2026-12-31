import { GoogleGenAI } from '@google/genai';
import type { BtcScanResult } from '../../src/btcRecovery/types.ts';

const GEMINI_BTC_MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash';
const REQUEST_TIMEOUT_MS = 14_000;
const MAX_QUESTION_CHARS = 1200;

export interface GeminiBtcExplainResult {
  ok: boolean;
  status: 'OK' | 'NOT_CONFIGURED' | 'SECRET_BLOCKED' | 'ERROR';
  reply: string;
  model: string;
  disclaimer: string;
  error?: string;
}

const DISCLAIMER_FR =
  'Analyse éducative et technique des données publiques Bitcoin uniquement. NOVEXIA ne demande ni ne stocke jamais de seed phrase ou clé privée, et ne tente aucun accès non autorisé.';

/**
 * Rejects messages that appear to contain sensitive recovery secrets
 * (BIP39 seed phrases, WIF private keys, extended private keys, or hex private keys).
 */
export function containsSensitiveSecret(input: string): string | null {
  const text = (input ?? '').trim();
  if (!text) return null;

  // Extended private keys
  if (/\b(xprv|yprv|zprv|tprv)[1-9A-HJ-NP-Za-km-z]{40,}\b/.test(text)) {
    return 'Clé privée étendue (xprv/yprv/zprv) détectée et bloquée.';
  }
  // WIF mainnet compressed/uncompressed private keys
  if (/\b(5[HJK][1-9A-HJ-NP-Za-km-z]{49}|[KL][1-9A-HJ-NP-Za-km-z]{51})\b/.test(text)) {
    return 'Clé privée WIF potentielle détectée et bloquée.';
  }
  // Raw 64-hex string accompanied by key-related keyword
  if (
    /(priv|secret|clé|cle|key|seed|wif)/i.test(text) &&
    /\b[0-9a-fA-F]{64}\b/.test(text)
  ) {
    return 'Clé hexadécimale privée potentielle détectée et bloquée.';
  }
  // Sequence of 12, 18, or 24 lowercase alphabetic words (typical BIP39 mnemonic)
  const words = text
    .toLowerCase()
    .split(/[\s,;]+/)
    .filter(Boolean);
  const allAlpha = words.every((w) => /^[a-z]{3,10}$/.test(w));
  if (allAlpha && (words.length === 12 || words.length === 15 || words.length === 18 || words.length === 21 || words.length === 24)) {
    return 'Séquence ressemblant à une phrase de récupération (12–24 mots) détectée et bloquée.';
  }
  return null;
}

function buildPublicContext(scan?: Partial<BtcScanResult> | null): string {
  if (!scan?.analysis) return 'Aucun scan public fourni pour cette question.';
  const a = scan.analysis;
  const cc = scan.crossCheck;
  return JSON.stringify({
    address: a.address,
    addressType: a.addressType,
    confirmedBalanceBtc: a.confirmedBalanceBtc,
    usdValue: a.usdValue,
    txCount: a.txCount,
    mempoolTxCount: a.mempoolTxCount,
    unspentUtxoCount: a.unspentUtxoCount,
    dustUtxoCount: a.dustUtxoCount,
    lastActivityUtc: a.lastActivityUtc,
    dormancyLabel: a.dormancyLabel,
    referenceYears: a.referenceYears,
    classification: a.classification,
    verification: cc?.verification ?? 'Unavailable',
    sourcesUsed: cc?.sourcesUsed ?? [],
    blockstreamHeight: cc?.blockstreamHeight ?? null,
    mempoolHeight: cc?.mempoolHeight ?? null,
  });
}

const SYSTEM_INSTRUCTION = `Tu es l'assistant expert blockchain Bitcoin intégré au laboratoire NOVEXIA BTC RECOVERY AI.
Ton rôle :
1. Expliquer clairement en français (ou dans la langue de l'utilisateur) l'activité publique d'une adresse Bitcoin (solde confirmé, UTXO, dust, transactions, dormance, cross-check Blockstream vs Mempool).
2. Aider un propriétaire légitime à identifier son logiciel de portefeuille (Bitcoin Core, Electrum, BlueWallet, Sparrow, Ledger, Trezor, Exodus, Trust Wallet, Coinomi, etc.) et expliquer les procédures officielles et hors-ligne de restauration.
3. Rappeler les limites de sécurité du navigateur (aucun accès aux fichiers système ni au déchiffrement sans mot de passe légitime).

RÈGLES ABSOLUES :
- Ne demande JAMAIS de seed phrase, de mots mnémotechniques, de clé privée, de WIF, de xprv ou de fichier wallet.dat.
- Ne propose JAMAIS de casser un portefeuille, de deviner une seed phrase ou d'accéder aux fonds d'un tiers.
- N'invente JAMAIS de solde, de date ou de transaction qui ne figure pas dans le contexte public fourni.
- Sois concis, structuré, technique mais accessible, avec des sections courtes.`;

export async function explainBitcoinAnalysisWithGemini(params: {
  question: string;
  scan?: Partial<BtcScanResult> | null;
}): Promise<GeminiBtcExplainResult> {
  const question = (params.question ?? '').trim().slice(0, MAX_QUESTION_CHARS);
  if (!question) {
    return {
      ok: false,
      status: 'ERROR',
      reply: '',
      model: GEMINI_BTC_MODEL,
      disclaimer: DISCLAIMER_FR,
      error: 'EMPTY_QUESTION',
    };
  }

  const secretHit = containsSensitiveSecret(question);
  if (secretHit) {
    return {
      ok: false,
      status: 'SECRET_BLOCKED',
      reply: '',
      model: GEMINI_BTC_MODEL,
      disclaimer: DISCLAIMER_FR,
      error: secretHit,
    };
  }

  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    return {
      ok: false,
      status: 'NOT_CONFIGURED',
      reply: '',
      model: GEMINI_BTC_MODEL,
      disclaimer: DISCLAIMER_FR,
      error: 'GEMINI_API_KEY non configurée sur le serveur. L’assistant IA est indisponible.',
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const input = [
    `PUBLIC_BLOCKCHAIN_CONTEXT:\n${buildPublicContext(params.scan)}`,
    `USER_QUESTION:\n${question}`,
  ].join('\n\n');

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const call = ai.interactions.create({
      model: GEMINI_BTC_MODEL,
      system_instruction: SYSTEM_INSTRUCTION,
      input,
      store: false,
    });

    const interaction = await Promise.race([
      call,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('GEMINI_BTC_TIMEOUT')), REQUEST_TIMEOUT_MS);
      }),
    ]);

    const reply = (interaction.output_text ?? '').trim();
    if (!reply) {
      return {
        ok: false,
        status: 'ERROR',
        reply: '',
        model: GEMINI_BTC_MODEL,
        disclaimer: DISCLAIMER_FR,
        error: 'Réponse vide du modèle Gemini.',
      };
    }

    return {
      ok: true,
      status: 'OK',
      reply,
      model: GEMINI_BTC_MODEL,
      disclaimer: DISCLAIMER_FR,
    };
  } catch (err) {
    return {
      ok: false,
      status: 'ERROR',
      reply: '',
      model: GEMINI_BTC_MODEL,
      disclaimer: DISCLAIMER_FR,
      error: err instanceof Error ? err.message : 'Erreur de communication avec Gemini API.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
