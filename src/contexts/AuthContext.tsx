import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import { firebaseAuth, googleProvider, isFirebaseConfigured } from '../services/firebaseConfig';
import {
  DEFAULT_GUEST_USER_ID,
  userRepository,
  type RepositorySlice,
} from '../services/userRepository';
import {
  loadCloudSnapshot,
  saveCloudSlice,
  saveFullCloudSnapshot,
  type ProfileCloudMeta,
} from '../services/firebaseSyncService';
import { createEmptySnapshot, mergeUserDataSnapshots } from '../utils/userDataMerge';

export type CloudSyncStatus = 'guest' | 'syncing' | 'synced' | 'error';

export interface AuthContextValue {
  user: FirebaseUser | null;
  loading: boolean;
  isConfigured: boolean;
  syncStatus: CloudSyncStatus;
  syncError: string | null;
  dataRevision: number;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (name: string, email: string, password: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  logout: () => Promise<void>;
  syncNow: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function mapFirebaseErrorTr(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';

  switch (code) {
    case 'auth/invalid-email':
      return 'Geçerli bir e-posta adresi girin.';
    case 'auth/user-disabled':
      return 'Bu hesap devre dışı bırakılmış.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'E-posta adresi veya şifre hatalı.';
    case 'auth/email-already-in-use':
      return 'Bu e-posta adresiyle zaten bir hesap kayıtlı.';
    case 'auth/weak-password':
      return 'Şifre en az 6 karakter olmalıdır.';
    case 'auth/too-many-requests':
      return 'Çok fazla deneme yapıldı. Lütfen biraz bekleyip tekrar deneyin.';
    case 'auth/network-request-failed':
      return 'İnternet bağlantısı kurulamadı.';
    case 'auth/popup-closed-by-user':
      return 'Google giriş penceresi kapatıldı.';
    case 'auth/popup-blocked':
      return 'Tarayıcı açılır pencereyi engelledi. Lütfen izin verip tekrar deneyin.';
    default:
      return err instanceof Error ? err.message : 'Kimlik doğrulama sırasında bir hata oluştu.';
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [loading, setLoading] = useState<boolean>(isFirebaseConfigured);
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>('guest');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [dataRevision, setDataRevision] = useState<number>(0);

  const activeUidRef = useRef<string | null>(null);
  const hydrationSeqRef = useRef<number>(0);

  const persistSlice = useCallback(
    async (uid: string, slice: RepositorySlice, meta: ProfileCloudMeta) => {
      setSyncStatus('syncing');
      setSyncError(null);
      try {
        const snapshot = userRepository.exportSnapshot(uid);
        await saveCloudSlice(uid, slice, snapshot, meta);
        if (activeUidRef.current === uid) {
          setSyncStatus('synced');
        }
      } catch (err) {
        if (activeUidRef.current === uid) {
          setSyncStatus('error');
          setSyncError(
            err instanceof Error
              ? err.message
              : 'Bulut senkronizasyonu başarısız; değişiklik yerel olarak korundu.'
          );
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!isFirebaseConfigured || !firebaseAuth) {
      userRepository.setActiveUser(DEFAULT_GUEST_USER_ID);
      userRepository.setMutationHandler(null);
      setLoading(false);
      setSyncStatus('guest');
      return;
    }

    const unsubscribe = onAuthStateChanged(firebaseAuth, async (nextUser) => {
      const seq = ++hydrationSeqRef.current;

      if (!nextUser) {
        const prevUid = activeUidRef.current;
        activeUidRef.current = null;
        userRepository.setMutationHandler(null);
        if (prevUid) {
          // Shared-PC privacy: clear cached personal data of signed-out account
          userRepository.clearSnapshot(prevUid);
        }
        userRepository.setActiveUser(DEFAULT_GUEST_USER_ID);
        setUser(null);
        setSyncStatus('guest');
        setSyncError(null);
        setDataRevision((r) => r + 1);
        setLoading(false);
        return;
      }

      activeUidRef.current = nextUser.uid;
      setUser(nextUser);
      setSyncStatus('syncing');
      setSyncError(null);

      const guestHadData = userRepository.hasAnyData(DEFAULT_GUEST_USER_ID);
      const guestSnap = guestHadData
        ? userRepository.exportSnapshot(DEFAULT_GUEST_USER_ID)
        : createEmptySnapshot();
      const userLocalSnap = userRepository.exportSnapshot(nextUser.uid);
      const combinedLocal = guestHadData
        ? mergeUserDataSnapshots(userLocalSnap, guestSnap, nextUser.uid)
        : userLocalSnap;

      // Immediately scope local writes to this authenticated uid while cloud loads
      userRepository.setActiveUser(nextUser.uid);

      try {
        const cloudSnap = await loadCloudSnapshot(nextUser.uid);
        if (seq !== hydrationSeqRef.current) return;

        const merged = mergeUserDataSnapshots(cloudSnap, combinedLocal, nextUser.uid);
        userRepository.replaceSnapshot(merged, nextUser.uid);

        const localHadAdditions =
          guestHadData ||
          userLocalSnap.blunders.length > 0 ||
          userLocalSnap.games.length > 0 ||
          userLocalSnap.favoriteOpeningIds.length > 0 ||
          Boolean(userLocalSnap.dailyCompleted);

        const cloudWasEmpty =
          cloudSnap.blunders.length === 0 &&
          cloudSnap.games.length === 0 &&
          cloudSnap.favoriteOpeningIds.length === 0 &&
          !cloudSnap.dailyCompleted;

        if (localHadAdditions || cloudWasEmpty) {
          await saveFullCloudSnapshot(nextUser.uid, merged, {
            displayName: nextUser.displayName,
            email: nextUser.email,
          });
          if (seq !== hydrationSeqRef.current) return;

          // Clear guest storage ONLY after merged snapshot safely reached Firestore
          if (guestHadData) {
            userRepository.clearSnapshot(DEFAULT_GUEST_USER_ID);
          }
        }

        userRepository.setMutationHandler((slice, mutatedUid) => {
          if (mutatedUid !== nextUser.uid) return;
          void persistSlice(mutatedUid, slice, {
            displayName: nextUser.displayName,
            email: nextUser.email,
          });
        });

        setSyncStatus('synced');
      } catch (err) {
        if (seq !== hydrationSeqRef.current) return;

        // Keep merged data locally for this UID and do NOT wipe guest storage on failure
        userRepository.replaceSnapshot(combinedLocal, nextUser.uid);
        userRepository.setMutationHandler((slice, mutatedUid) => {
          if (mutatedUid !== nextUser.uid) return;
          void persistSlice(mutatedUid, slice, {
            displayName: nextUser.displayName,
            email: nextUser.email,
          });
        });
        setSyncStatus('error');
        setSyncError(
          err instanceof Error
            ? `Bulut senkronizasyon hatası: ${err.message}`
            : 'Bulut verileri yüklenemedi; çevrimdışı kopya kullanılıyor.'
        );
      } finally {
        if (seq === hydrationSeqRef.current) {
          setDataRevision((r) => r + 1);
          setLoading(false);
        }
      }
    });

    return () => {
      unsubscribe();
      userRepository.setMutationHandler(null);
    };
  }, [persistSlice]);

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    if (!firebaseAuth) {
      throw new Error('Firebase yapılandırması eksik (.env.local gerekli).');
    }
    try {
      await signInWithEmailAndPassword(firebaseAuth, email.trim(), password);
    } catch (err) {
      throw new Error(mapFirebaseErrorTr(err));
    }
  }, []);

  const signUpWithEmail = useCallback(
    async (name: string, email: string, password: string) => {
      if (!firebaseAuth) {
        throw new Error('Firebase yapılandırması eksik (.env.local gerekli).');
      }
      try {
        const cred = await createUserWithEmailAndPassword(
          firebaseAuth,
          email.trim(),
          password
        );
        const trimmedName = name.trim();
        if (trimmedName) {
          await updateProfile(cred.user, { displayName: trimmedName });
          await saveCloudSlice(
            cred.user.uid,
            'profile',
            userRepository.exportSnapshot(cred.user.uid),
            { displayName: trimmedName, email: cred.user.email }
          ).catch(() => {});
          setUser(firebaseAuth.currentUser);
        }
        // Best-effort verification email (Spark tier included free)
        sendEmailVerification(cred.user).catch(() => {});
      } catch (err) {
        throw new Error(mapFirebaseErrorTr(err));
      }
    },
    []
  );

  const signInWithGoogle = useCallback(async () => {
    if (!firebaseAuth || !googleProvider) {
      throw new Error('Firebase yapılandırması eksik (.env.local gerekli).');
    }
    try {
      await signInWithPopup(firebaseAuth, googleProvider);
    } catch (err) {
      throw new Error(mapFirebaseErrorTr(err));
    }
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    if (!firebaseAuth) {
      throw new Error('Firebase yapılandırması eksik (.env.local gerekli).');
    }
    try {
      await sendPasswordResetEmail(firebaseAuth, email.trim());
    } catch (err) {
      // Do not leak whether non-rate-limited account exists on password reset
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'auth/user-not-found') {
        return;
      }
      throw new Error(mapFirebaseErrorTr(err));
    }
  }, []);

  const logout = useCallback(async () => {
    if (!firebaseAuth) return;
    await signOut(firebaseAuth);
  }, []);

  const syncNow = useCallback(async () => {
    if (!user) return;
    setSyncStatus('syncing');
    setSyncError(null);
    try {
      const cloudSnap = await loadCloudSnapshot(user.uid);
      const localSnap = userRepository.exportSnapshot(user.uid);
      const merged = mergeUserDataSnapshots(cloudSnap, localSnap, user.uid);
      userRepository.replaceSnapshot(merged, user.uid);
      await saveFullCloudSnapshot(user.uid, merged, {
        displayName: user.displayName,
        email: user.email,
      });
      setSyncStatus('synced');
      setDataRevision((r) => r + 1);
    } catch (err) {
      setSyncStatus('error');
      setSyncError(
        err instanceof Error ? err.message : 'Senkronizasyon sırasında hata oluştu.'
      );
    }
  }, [user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isConfigured: isFirebaseConfigured,
        syncStatus,
        syncError,
        dataRevision,
        signInWithEmail,
        signUpWithEmail,
        signInWithGoogle,
        sendPasswordReset,
        logout,
        syncNow,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
