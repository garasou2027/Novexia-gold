import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const ADMIN_APP_NAME = 'novexia-id-token-verifier';

function getVerifierApp() {
  const existing = getApps().find((a) => a.name === ADMIN_APP_NAME);
  if (existing) return existing;
  return initializeApp(
    {
      projectId: firebaseConfig.projectId,
    },
    ADMIN_APP_NAME,
  );
}

export interface VerifiedFirebaseIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  signInProvider: string;
  decoded: DecodedIdToken;
}

/**
 * Cryptographically verifies a Firebase ID token (RS256 signature, issuer, audience, expiry)
 * using firebase-admin/auth without requiring IAM roles or service account keys.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
): Promise<VerifiedFirebaseIdentity | null> {
  const token = (idToken ?? '').trim();
  if (token.length < 40 || token.length > 8192) return null;
  try {
    const app = getVerifierApp();
    const decoded = await getAuth(app).verifyIdToken(token);
    if (!decoded.uid) return null;
    return {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email.toLowerCase() : '',
      emailVerified: Boolean(decoded.email_verified),
      name: typeof decoded.name === 'string' ? decoded.name : '',
      signInProvider: decoded.firebase?.sign_in_provider ?? 'unknown',
      decoded,
    };
  } catch {
    return null;
  }
}
