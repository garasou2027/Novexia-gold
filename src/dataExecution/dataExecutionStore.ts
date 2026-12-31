import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import { isFirebaseAdminSignedIn } from '../services/firestoreSync.ts';
import {
  DATA_EXEC_LIMITS,
  type DataExecutionStatus,
  type DataInputType,
} from './dataExecutionEngine.ts';

export const DATA_EXEC_COLLECTION = 'data_execution_records';

export interface DataExecutionRecordDto {
  id: string;
  title: string;
  inputType: DataInputType;
  action: string;
  rawInput: string;
  sourceFileName?: string;
  status: DataExecutionStatus;
  resultSummary: string;
  resultOutput: string;
  errorMessage: string;
  durationMs: number;
  createdByUid: string;
  createdByEmail: string;
  createdAtIso: string;
}

export interface PersistDataExecutionInput {
  title: string;
  inputType: DataInputType;
  action: string;
  rawInput: string;
  sourceFileName?: string;
  status: DataExecutionStatus;
  resultSummary: string;
  resultOutput: string;
  errorMessage: string;
  durationMs: number;
}

function generateRecordId(): string {
  const ts = Date.now().toString(36);
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `dec_${ts}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
}

function clampString(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return value.slice(0, maxLen);
}

function assertFirebaseAdminReady(): { uid: string; email: string } {
  const user = auth.currentUser;
  if (!user || !user.email || !isFirebaseAdminSignedIn()) {
    throw new Error(
      'Session Firebase Administrateur requise (connectez-vous via Google avec le compte administrateur pour enregistrer dans Firestore).',
    );
  }
  return { uid: user.uid, email: user.email };
}

export async function saveDataExecutionRecordToFirestore(
  input: PersistDataExecutionInput,
): Promise<DataExecutionRecordDto> {
  const admin = assertFirebaseAdminReady();
  const id = generateRecordId();
  const createdAtIso = new Date().toISOString();

  const title = clampString(input.title.trim() || `Opération ${input.action}`, DATA_EXEC_LIMITS.maxTitleLength);
  const action = clampString(input.action.trim() || 'SAVE_ONLY', DATA_EXEC_LIMITS.maxActionLength);
  const rawInput = clampString(input.rawInput, DATA_EXEC_LIMITS.maxRawInputLength);
  const resultSummary = clampString(input.resultSummary, DATA_EXEC_LIMITS.maxSummaryLength);
  const resultOutput = clampString(input.resultOutput, DATA_EXEC_LIMITS.maxOutputLength);
  const errorMessage = clampString(input.errorMessage, DATA_EXEC_LIMITS.maxErrorLength);
  const durationMs = Math.min(300000, Math.max(0, Math.round(Number(input.durationMs) || 0)));

  const payload: Record<string, unknown> = {
    id,
    title,
    inputType: input.inputType,
    action,
    rawInput,
    status: input.status,
    resultSummary,
    resultOutput,
    errorMessage,
    durationMs,
    createdByUid: admin.uid,
    createdByEmail: admin.email,
    createdAtIso,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (input.sourceFileName && input.sourceFileName.trim().length > 0) {
    payload.sourceFileName = clampString(input.sourceFileName.trim(), DATA_EXEC_LIMITS.maxFileNameLength);
  }

  const path = `${DATA_EXEC_COLLECTION}/${id}`;
  try {
    await setDoc(doc(db, DATA_EXEC_COLLECTION, id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  return {
    id,
    title,
    inputType: input.inputType,
    action,
    rawInput,
    ...(payload.sourceFileName ? { sourceFileName: String(payload.sourceFileName) } : {}),
    status: input.status,
    resultSummary,
    resultOutput,
    errorMessage,
    durationMs,
    createdByUid: admin.uid,
    createdByEmail: admin.email,
    createdAtIso,
  };
}

export async function listDataExecutionHistoryFromFirestore(
  maxItems = 50,
): Promise<DataExecutionRecordDto[]> {
  assertFirebaseAdminReady();
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(maxItems)));
  const q = query(
    collection(db, DATA_EXEC_COLLECTION),
    orderBy('createdAt', 'desc'),
    limit(safeLimit),
  );

  try {
    const snap = await getDocs(q);
    return snap.docs.map((docSnap) => {
      const d = docSnap.data() as Record<string, unknown>;
      return {
        id: String(d.id ?? docSnap.id),
        title: String(d.title ?? 'Sans titre'),
        inputType: (['TEXT', 'JSON', 'PARAMS', 'INSTRUCTION', 'FILE'].includes(String(d.inputType))
          ? String(d.inputType)
          : 'TEXT') as DataInputType,
        action: String(d.action ?? 'UNKNOWN'),
        rawInput: String(d.rawInput ?? ''),
        ...(typeof d.sourceFileName === 'string' && d.sourceFileName.length > 0
          ? { sourceFileName: d.sourceFileName }
          : {}),
        status: (['SAVED', 'SUCCESS', 'WARNING', 'ERROR'].includes(String(d.status))
          ? String(d.status)
          : 'SAVED') as DataExecutionStatus,
        resultSummary: String(d.resultSummary ?? ''),
        resultOutput: String(d.resultOutput ?? ''),
        errorMessage: String(d.errorMessage ?? ''),
        durationMs: Number(d.durationMs ?? 0),
        createdByUid: String(d.createdByUid ?? ''),
        createdByEmail: String(d.createdByEmail ?? ''),
        createdAtIso: String(d.createdAtIso ?? ''),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, DATA_EXEC_COLLECTION);
  }
}

export async function deleteDataExecutionRecordFromFirestore(recordId: string): Promise<void> {
  assertFirebaseAdminReady();
  const safeId = recordId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  if (!safeId) throw new Error('Identifiant invalide.');
  const path = `${DATA_EXEC_COLLECTION}/${safeId}`;
  try {
    await deleteDoc(doc(db, DATA_EXEC_COLLECTION, safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
