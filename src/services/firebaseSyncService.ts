import { doc, getDoc, setDoc } from 'firebase/firestore';
import { firebaseDb } from './firebaseConfig';
import type {
  AnalyzedGameSummary,
  RepositorySlice,
  UserBlunderRecord,
} from './userRepository';
import {
  createEmptySnapshot,
  stripUndefinedDeep,
  type DailyActivityStats,
  type DailyCompletionRecord,
  type UserDataSnapshot,
} from '../utils/userDataMerge';

export interface ProfileCloudMeta {
  displayName?: string | null;
  email?: string | null;
}

function stateDocRef(uid: string, slice: RepositorySlice) {
  if (!firebaseDb) {
    throw new Error('Firebase Firestore yapılandırılmamış.');
  }
  return doc(firebaseDb, 'users', uid, 'state', slice);
}

/**
 * Loads the authenticated user's cloud snapshot using 3 fixed document reads
 * (`blunders`, `games`, `profile`) so Firestore Spark quotas stay minimal.
 */
export async function loadCloudSnapshot(uid: string): Promise<UserDataSnapshot> {
  if (!firebaseDb) return createEmptySnapshot();

  const [blundersSnap, gamesSnap, profileSnap] = await Promise.all([
    getDoc(stateDocRef(uid, 'blunders')),
    getDoc(stateDocRef(uid, 'games')),
    getDoc(stateDocRef(uid, 'profile')),
  ]);

  const blundersRaw = blundersSnap.exists() ? blundersSnap.data()?.items : [];
  const gamesRaw = gamesSnap.exists() ? gamesSnap.data()?.items : [];
  const profileData = profileSnap.exists() ? profileSnap.data() : undefined;

  const blunders: UserBlunderRecord[] = Array.isArray(blundersRaw)
    ? (blundersRaw as UserBlunderRecord[])
    : [];
  const games: AnalyzedGameSummary[] = Array.isArray(gamesRaw)
    ? (gamesRaw as AnalyzedGameSummary[])
    : [];
  const favoriteOpeningIds: string[] = Array.isArray(profileData?.favoriteOpeningIds)
    ? profileData.favoriteOpeningIds.filter((id: unknown): id is string => typeof id === 'string')
    : [];

  let dailyCompleted: DailyCompletionRecord | null = null;
  if (
    profileData?.dailyCompleted &&
    typeof profileData.dailyCompleted.dateKey === 'string' &&
    Array.isArray(profileData.dailyCompleted.stepIds)
  ) {
    dailyCompleted = {
      dateKey: profileData.dailyCompleted.dateKey,
      stepIds: profileData.dailyCompleted.stepIds.filter(
        (s: unknown): s is string => typeof s === 'string'
      ),
    };
  }

  const activityDates: string[] = Array.isArray(profileData?.activityDates)
    ? profileData.activityDates.filter((d: unknown): d is string => typeof d === 'string')
    : [];

  let dailyActivity: DailyActivityStats | null = null;
  if (
    profileData?.dailyActivity &&
    typeof profileData.dailyActivity.dateKey === 'string'
  ) {
    dailyActivity = {
      dateKey: profileData.dailyActivity.dateKey,
      blundersSolved:
        typeof profileData.dailyActivity.blundersSolved === 'number'
          ? profileData.dailyActivity.blundersSolved
          : 0,
      gamesAnalyzed:
        typeof profileData.dailyActivity.gamesAnalyzed === 'number'
          ? profileData.dailyActivity.gamesAnalyzed
          : 0,
      practiceGamesPlayed:
        typeof profileData.dailyActivity.practiceGamesPlayed === 'number'
          ? profileData.dailyActivity.practiceGamesPlayed
          : 0,
    };
  }

  const lichessUsername =
    typeof profileData?.lichessUsername === 'string' && profileData.lichessUsername.trim()
      ? profileData.lichessUsername.trim()
      : null;

  return {
    blunders,
    games,
    favoriteOpeningIds,
    dailyCompleted,
    activityDates,
    dailyActivity,
    lichessUsername,
  };
}

export async function saveCloudSlice(
  uid: string,
  slice: RepositorySlice,
  snapshot: UserDataSnapshot,
  profileMeta?: ProfileCloudMeta
): Promise<void> {
  if (!firebaseDb) return;

  const updatedAt = Date.now();
  let payload: Record<string, unknown>;

  if (slice === 'blunders') {
    payload = {
      items: stripUndefinedDeep(snapshot.blunders.slice(0, 150)),
      updatedAt,
    };
  } else if (slice === 'games') {
    payload = {
      items: stripUndefinedDeep(snapshot.games.slice(0, 50)),
      updatedAt,
    };
  } else {
    payload = {
      favoriteOpeningIds: snapshot.favoriteOpeningIds,
      dailyCompleted: stripUndefinedDeep(snapshot.dailyCompleted),
      activityDates: snapshot.activityDates || [],
      dailyActivity: stripUndefinedDeep(snapshot.dailyActivity ?? null),
      lichessUsername: snapshot.lichessUsername ?? null,
      displayName: profileMeta?.displayName ?? null,
      email: profileMeta?.email ?? null,
      updatedAt,
    };
  }

  await setDoc(stateDocRef(uid, slice), stripUndefinedDeep(payload), { merge: true });
}

export async function saveFullCloudSnapshot(
  uid: string,
  snapshot: UserDataSnapshot,
  profileMeta?: ProfileCloudMeta
): Promise<void> {
  if (!firebaseDb) return;
  await Promise.all([
    saveCloudSlice(uid, 'blunders', snapshot, profileMeta),
    saveCloudSlice(uid, 'games', snapshot, profileMeta),
    saveCloudSlice(uid, 'profile', snapshot, profileMeta),
  ]);
}
