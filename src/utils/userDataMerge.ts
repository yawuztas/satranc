import { sortByReviewPriority } from './spacedRepetition.ts';
import type { AnalyzedGameSummary, UserBlunderRecord } from '../services/userRepository.ts';

export interface DailyCompletionRecord {
  dateKey: string;
  stepIds: string[];
}

export interface DailyActivityStats {
  dateKey: string;
  blundersSolved: number;
  gamesAnalyzed: number;
  practiceGamesPlayed: number;
}

export interface UserDataSnapshot {
  blunders: UserBlunderRecord[];
  games: AnalyzedGameSummary[];
  favoriteOpeningIds: string[];
  dailyCompleted: DailyCompletionRecord | null;
  activityDates?: string[];
  dailyActivity?: DailyActivityStats | null;
  lichessUsername?: string | null;
}

export function createEmptySnapshot(): UserDataSnapshot {
  return {
    blunders: [],
    games: [],
    favoriteOpeningIds: [],
    dailyCompleted: null,
    activityDates: [],
    dailyActivity: null,
    lichessUsername: null,
  };
}

/**
 * Recursively strips keys whose values are `undefined` from plain objects so
 * Firestore `setDoc` never rejects nested payloads while keeping `0`, `false`, and `null`.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }

  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const cleaned: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
        if (val !== undefined) {
          cleaned[key] = stripUndefinedDeep(val);
        }
      }
      return cleaned as T;
    }
  }

  return value;
}

function hasHigherSm2Progress(candidate: UserBlunderRecord, current: UserBlunderRecord): boolean {
  const candAttempts = candidate.solveCount + candidate.failCount;
  const currAttempts = current.solveCount + current.failCount;
  if (candAttempts !== currAttempts) {
    return candAttempts > currAttempts;
  }
  const candReviewed = candidate.lastPracticedAt ?? 0;
  const currReviewed = current.lastPracticedAt ?? 0;
  if (candReviewed !== currReviewed) {
    return candReviewed > currReviewed;
  }
  if (candidate.streak !== current.streak) {
    return candidate.streak > current.streak;
  }
  return candidate.lastOccurredAt > current.lastOccurredAt;
}

function mergeTwoBlunders(
  primary: UserBlunderRecord,
  secondary: UserBlunderRecord,
  targetUserId: string
): UserBlunderRecord {
  const sm2Winner = hasHigherSm2Progress(secondary, primary) ? secondary : primary;
  const newerOccurrence =
    secondary.lastOccurredAt > primary.lastOccurredAt ? secondary : primary;
  const olderOccurrence = newerOccurrence === secondary ? primary : secondary;

  const sourceGameIds = Array.from(
    new Set([...(primary.sourceGameIds || []), ...(secondary.sourceGameIds || [])])
  );

  const occurrenceCount = Math.max(
    primary.occurrenceCount || 1,
    secondary.occurrenceCount || 1,
    sourceGameIds.length
  );

  return {
    ...primary,
    id: primary.id || secondary.id,
    userId: targetUserId,
    bestMoveSan: newerOccurrence.bestMoveSan || olderOccurrence.bestMoveSan,
    explanation: newerOccurrence.explanation || olderOccurrence.explanation,
    cpLoss: newerOccurrence.cpLoss ?? olderOccurrence.cpLoss,
    category: newerOccurrence.category || olderOccurrence.category,
    sourceGameIds,
    occurrenceCount,
    createdAt: Math.min(primary.createdAt, secondary.createdAt),
    lastOccurredAt: Math.max(primary.lastOccurredAt, secondary.lastOccurredAt),
    streak: sm2Winner.streak,
    intervalDays: sm2Winner.intervalDays,
    easeFactor: sm2Winner.easeFactor,
    nextReviewAt: sm2Winner.nextReviewAt,
    isMastered: sm2Winner.isMastered,
    solveCount: sm2Winner.solveCount,
    failCount: sm2Winner.failCount,
    lastPracticedAt: sm2Winner.lastPracticedAt,
    lastSolveMs: sm2Winner.lastSolveMs,
  };
}

/**
 * Idempotently merges a cloud snapshot with a local snapshot (e.g., offline cache
 * or guest-mode work imported at login) without inflating occurrenceCount or losing SM-2 progress.
 */
export function mergeUserDataSnapshots(
  cloud: UserDataSnapshot,
  local: UserDataSnapshot,
  targetUserId: string
): UserDataSnapshot {
  // 1. Merge blunders by (fen, playedSan)
  const blunderMap = new Map<string, UserBlunderRecord>();
  for (const item of [...cloud.blunders, ...local.blunders]) {
    if (!item.fen || !item.bestMoveSan || item.bestMoveSan === '?') continue;
    const key = `${item.fen}::${item.playedSan}`;
    const normalizedItem: UserBlunderRecord = {
      ...item,
      userId: targetUserId,
      sourceGameIds: Array.isArray(item.sourceGameIds) ? [...item.sourceGameIds] : [],
    };
    const existing = blunderMap.get(key);
    if (!existing) {
      blunderMap.set(key, normalizedItem);
    } else {
      blunderMap.set(key, mergeTwoBlunders(existing, normalizedItem, targetUserId));
    }
  }
  const mergedBlunders = sortByReviewPriority(Array.from(blunderMap.values())).slice(0, 150);

  // 2. Merge analyzed games by id or externalGameId, keeping newer analyzedAt
  const mergedGamesList: AnalyzedGameSummary[] = [];
  for (const rawGame of [...cloud.games, ...local.games]) {
    const game: AnalyzedGameSummary = { ...rawGame, userId: targetUserId };
    const idx = mergedGamesList.findIndex(
      (g) => g.id === game.id || (game.externalGameId && g.externalGameId === game.externalGameId)
    );
    if (idx === -1) {
      mergedGamesList.push(game);
    } else if (game.analyzedAt > mergedGamesList[idx].analyzedAt) {
      mergedGamesList[idx] = game;
    }
  }
  mergedGamesList.sort((a, b) => b.playedAt - a.playedAt);
  const mergedGames = mergedGamesList.slice(0, 50);

  // 3. Merge favorite opening IDs
  const favoriteOpeningIds = Array.from(
    new Set([...cloud.favoriteOpeningIds, ...local.favoriteOpeningIds].filter(Boolean))
  );

  // 4. Merge daily checklist completion
  let dailyCompleted: DailyCompletionRecord | null = null;
  if (cloud.dailyCompleted && local.dailyCompleted) {
    if (cloud.dailyCompleted.dateKey === local.dailyCompleted.dateKey) {
      dailyCompleted = {
        dateKey: cloud.dailyCompleted.dateKey,
        stepIds: Array.from(
          new Set([...cloud.dailyCompleted.stepIds, ...local.dailyCompleted.stepIds])
        ),
      };
    } else {
      dailyCompleted =
        cloud.dailyCompleted.dateKey >= local.dailyCompleted.dateKey
          ? cloud.dailyCompleted
          : local.dailyCompleted;
    }
  } else {
    dailyCompleted = cloud.dailyCompleted ?? local.dailyCompleted ?? null;
  }

  // 5. Merge study activity dates (latest 90 distinct days)
  const activityDates = Array.from(
    new Set([...(cloud.activityDates || []), ...(local.activityDates || [])].filter(Boolean))
  )
    .sort()
    .slice(-90);

  // 6. Merge daily activity counters
  let dailyActivity: DailyActivityStats | null = null;
  if (cloud.dailyActivity && local.dailyActivity) {
    if (cloud.dailyActivity.dateKey === local.dailyActivity.dateKey) {
      dailyActivity = {
        dateKey: cloud.dailyActivity.dateKey,
        blundersSolved: Math.max(
          cloud.dailyActivity.blundersSolved || 0,
          local.dailyActivity.blundersSolved || 0
        ),
        gamesAnalyzed: Math.max(
          cloud.dailyActivity.gamesAnalyzed || 0,
          local.dailyActivity.gamesAnalyzed || 0
        ),
        practiceGamesPlayed: Math.max(
          cloud.dailyActivity.practiceGamesPlayed || 0,
          local.dailyActivity.practiceGamesPlayed || 0
        ),
      };
    } else {
      dailyActivity =
        cloud.dailyActivity.dateKey >= local.dailyActivity.dateKey
          ? cloud.dailyActivity
          : local.dailyActivity;
    }
  } else {
    dailyActivity = cloud.dailyActivity ?? local.dailyActivity ?? null;
  }

  const lichessUsername =
    local.lichessUsername?.trim() || cloud.lichessUsername?.trim() || null;

  return {
    blunders: mergedBlunders,
    games: mergedGames,
    favoriteOpeningIds,
    dailyCompleted,
    activityDates,
    dailyActivity,
    lichessUsername,
  };
}
