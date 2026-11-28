import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';

const env: Record<string, string | undefined> =
  typeof import.meta !== 'undefined' && import.meta.env
    ? (import.meta.env as unknown as Record<string, string | undefined>)
    : {};

// Firebase web config PUBLIC bilgidir (gizli anahtar degildir); guvenlik
// Firebase Auth + Firestore kurallarindan gelir. Yine de istenirse
// VITE_FIREBASE_* env degiskenleriyle override edilebilir.
const firebaseConfig = {
  apiKey: String(env.VITE_FIREBASE_API_KEY || 'AIzaSyA08xp9NuBg8sfGFrD141SuRbww2QOgCVU').trim(),
  authDomain: String(env.VITE_FIREBASE_AUTH_DOMAIN || 'satranc-b81cc.firebaseapp.com').trim(),
  projectId: String(env.VITE_FIREBASE_PROJECT_ID || 'satranc-b81cc').trim(),
  storageBucket: String(env.VITE_FIREBASE_STORAGE_BUCKET || 'satranc-b81cc.firebasestorage.app').trim(),
  messagingSenderId: String(env.VITE_FIREBASE_MESSAGING_SENDER_ID || '55033186485').trim(),
  appId: String(env.VITE_FIREBASE_APP_ID || '1:55033186485:web:cd8cdf560b2661aceb96fc').trim(),
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId &&
    firebaseConfig.appId
);

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;
let googleProviderInstance: GoogleAuthProvider | null = null;

if (isFirebaseConfigured) {
  appInstance = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  authInstance = getAuth(appInstance);
  dbInstance = getFirestore(appInstance);
  googleProviderInstance = new GoogleAuthProvider();
  googleProviderInstance.setCustomParameters({ prompt: 'select_account' });
}

export const firebaseAuth = authInstance;
export const firebaseDb = dbInstance;
export const googleProvider = googleProviderInstance;
