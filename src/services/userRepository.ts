import {
  createInitialSpacedState,
  scheduleNextReview,
  classifyMistakeCategory,
  normalizeSpacedState,
  sortByReviewPriority,
  isDueForReview,
  type MistakeCategory,
  type SpacedRepetitionState,
} from '../utils/spacedRepetition.ts';
import type {
  DailyActivityStats,
  DailyCompletionRecord,
  UserDataSnapshot,
} from '../utils/userDataMerge.ts';

export type BlunderSource = 'coach' | 'free-board' | 'pgn' | 'lichess';

export interface UserBlunderRecord extends SpacedRepetitionState {
  id: string;
  userId: string;
  fen: string;
  historyMoves: string[];
  playedSan: string;
  bestMoveSan: string;
  cpLoss?: number;
  openingName: string;
  explanation: string;
  category: MistakeCategory;
  source: BlunderSource;
  /** Distinct analyzed game IDs that triggered this mistake record (idempotent re-analysis guard) */
  sourceGameIds: string[];
  /** Number of times this exact mistake recurred across sessions/games */
  occurrenceCount: number;
  createdAt: number;
  lastOccurredAt: number;
}

export interface SaveBlunderInput {
  fen: string;
  historyMoves: string[];
  playedSan: string;
  bestMoveSan: string;
  cpLoss?: number;
  openingName: string;
  explanation: string;
  category?: MistakeCategory;
  source?: BlunderSource;
  gameId?: string;
}

export interface AnalyzedGameSummary {
  id: string;
  userId: string;
  source: 'live' | 'pgn' | 'lichess';
  externalGameId?: string;
  playedAt: number;
  analyzedAt: number;
  playerColor: 'white' | 'black';
  opponentName?: string;
  openingName: string;
  eco?: string;
  result?: 'win' | 'draw' | 'loss' | 'unknown';
  accuracyPercent: number | null;
  totalMoves: number;
  blunderCount: number;
  mistakeCount: number;
  categoryCounts: Record<MistakeCategory, number>;
}

export type RepositorySlice = 'blunders' | 'games' | 'profile';
export type RepositoryMutationHandler = (slice: RepositorySlice, userId: string) => void;

/**
 * Storage-agnostic repository contract designed for drop-in cloud sync (Firebase Auth + Firestore)
 * without changing UI components or training logic.
 */
export interface UserRepository {
  getActiveUserId(): string;
  setActiveUser(userId: string): void;
  setMutationHandler(handler: RepositoryMutationHandler | null): void;

  getBlunders(): UserBlunderRecord[];
  saveBlunder(input: SaveBlunderInput, now?: number): UserBlunderRecord;
  recordBlunderAttempt(
    id: string,
    success: boolean,
    solveMs?: number,
    now?: number
  ): UserBlunderRecord | null;
  deleteBlunder(id: string): void;
  clearBlunders(): void;

  getFavoriteOpeningIds(): string[];
  toggleFavoriteOpeningId(openingId: string): string[];

  getAnalyzedGames(): AnalyzedGameSummary[];
  saveAnalyzedGame(game: Omit<AnalyzedGameSummary, 'userId'>): AnalyzedGameSummary;
  clearAnalyzedGames(): void;

  getDailyCompletedSteps(dateKey: string): string[];
  setDailyCompletedSteps(dateKey: string, stepIds: string[]): void;

  getActivityDates(): string[];
  getDailyActivity(dateKey: string): DailyActivityStats;
  recordPracticeSession(now?: number): void;

  getLichessUsername(): string;
  setLichessUsername(username: string): void;

  exportSnapshot(userId?: string): UserDataSnapshot;
  replaceSnapshot(snapshot: UserDataSnapshot, userId?: string): void;
  clearSnapshot(userId?: string): void;
  hasAnyData(userId?: string): boolean;
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function getLocalDateKey(now: number = Date.now()): string {
  const d = new Date(now);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export const DEFAULT_GUEST_USER_ID = 'local-guest';
const LEGACY_KEYS = {
  blunders: 'satranc_blunder_records',
  favorites: 'satranc_favorite_openings_v1',
  games: 'satranc_analyzed_games_v1',
  daily: 'satranc_daily_completed_v1',
  activity: 'satranc_activity_v1',
  lichess: 'satranc_last_lichess_user',
} as const;

function getScopedKeys(userId: string) {
  if (userId === DEFAULT_GUEST_USER_ID) {
    return LEGACY_KEYS;
  }
  return {
    blunders: `satranc_u_${userId}_blunders`,
    favorites: `satranc_u_${userId}_favorites`,
    games: `satranc_u_${userId}_games`,
    daily: `satranc_u_${userId}_daily`,
    activity: `satranc_u_${userId}_activity`,
    lichess: `satranc_u_${userId}_lichess`,
  };
}

function getBrowserStorage(): KeyValueStorage | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

function normalizeLegacyBlunder(raw: Record<string, unknown>, userId: string): UserBlunderRecord {
  const createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : Date.now();
  const historyMoves = Array.isArray(raw.historyMoves)
    ? raw.historyMoves.filter((m): m is string => typeof m === 'string')
    : [];
  const fen = typeof raw.fen === 'string' ? raw.fen : '';
  const spacedState = normalizeSpacedState(raw, createdAt);

  const validCategories: MistakeCategory[] = [
    'hanging-piece',
    'missed-tactic',
    'opening',
    'king-safety',
    'endgame',
    'positional',
  ];
  const rawCategory = raw.category as MistakeCategory | undefined;
  const category: MistakeCategory =
    rawCategory && validCategories.includes(rawCategory)
      ? rawCategory
      : classifyMistakeCategory({
          beforeFen: fen,
          ply: historyMoves.length + 1,
          cpLoss: typeof raw.cpLoss === 'number' ? raw.cpLoss : 200,
        });

  const sourceGameIds = Array.isArray(raw.sourceGameIds)
    ? Array.from(
        new Set(
          raw.sourceGameIds.filter(
            (id): id is string => typeof id === 'string' && id.trim().length > 0
          )
        )
      )
    : [];

  return {
    id: typeof raw.id === 'string' ? raw.id : `blunder_${createdAt}_${Math.random().toString(36).slice(2, 6)}`,
    userId: typeof raw.userId === 'string' ? raw.userId : userId,
    fen,
    historyMoves,
    playedSan: typeof raw.playedSan === 'string' ? raw.playedSan : '',
    bestMoveSan: typeof raw.bestMoveSan === 'string' ? raw.bestMoveSan : '',
    cpLoss: typeof raw.cpLoss === 'number' ? raw.cpLoss : undefined,
    openingName: typeof raw.openingName === 'string' ? raw.openingName : 'Açılış',
    explanation: typeof raw.explanation === 'string' ? raw.explanation : '',
    category,
    source:
      raw.source === 'coach' ||
      raw.source === 'free-board' ||
      raw.source === 'pgn' ||
      raw.source === 'lichess'
        ? raw.source
        : 'free-board',
    sourceGameIds,
    occurrenceCount:
      typeof raw.occurrenceCount === 'number' && raw.occurrenceCount >= 1
        ? raw.occurrenceCount
        : 1,
    createdAt,
    lastOccurredAt: typeof raw.lastOccurredAt === 'number' ? raw.lastOccurredAt : createdAt,
    ...spacedState,
  };
}

export class LocalUserRepository implements UserRepository {
  private storage: KeyValueStorage | null;
  private userId: string;
  private mutationHandler: RepositoryMutationHandler | null = null;

  constructor(storage?: KeyValueStorage | null, userId: string = DEFAULT_GUEST_USER_ID) {
    this.storage = storage === undefined ? getBrowserStorage() : storage;
    this.userId = userId;
  }

  getActiveUserId(): string {
    return this.userId;
  }

  setActiveUser(userId: string): void {
    this.userId = userId.trim() || DEFAULT_GUEST_USER_ID;
  }

  setMutationHandler(handler: RepositoryMutationHandler | null): void {
    this.mutationHandler = handler;
  }

  private notifyMutation(slice: RepositorySlice, targetUserId: string = this.userId): void {
    if (this.mutationHandler && targetUserId === this.userId) {
      this.mutationHandler(slice, targetUserId);
    }
  }

  private keys(userId: string = this.userId) {
    return getScopedKeys(userId);
  }

  private readJson<T>(key: string, fallback: T): T {
    if (!this.storage) return fallback;
    try {
      const raw = this.storage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  }

  private writeJson<T>(key: string, value: T): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(key, JSON.stringify(value));
    } catch (e) {
      console.warn(`Failed to persist ${key}:`, e);
    }
  }

  private readBlundersForUser(targetUserId: string): UserBlunderRecord[] {
    const rawList = this.readJson<unknown[]>(this.keys(targetUserId).blunders, []);
    if (!Array.isArray(rawList)) return [];
    const normalized = rawList
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => normalizeLegacyBlunder(item, targetUserId))
      .filter((b) => Boolean(b.fen && b.bestMoveSan && b.bestMoveSan !== '?'));
    return sortByReviewPriority(normalized);
  }

  getBlunders(): UserBlunderRecord[] {
    return this.readBlundersForUser(this.userId);
  }

  saveBlunder(input: SaveBlunderInput, now: number = Date.now()): UserBlunderRecord {
    const list = this.getBlunders();
    const blundersKey = this.keys().blunders;
    const gameId = input.gameId?.trim() || undefined;
    const existing = list.find(
      (b) => b.fen === input.fen && b.playedSan === input.playedSan
    );

    if (existing) {
      if (input.explanation) existing.explanation = input.explanation;
      if (input.cpLoss !== undefined) existing.cpLoss = input.cpLoss;
      if (input.bestMoveSan) existing.bestMoveSan = input.bestMoveSan;
      if (input.category) existing.category = input.category;

      if (gameId && existing.sourceGameIds.includes(gameId)) {
        // Idempotent re-analysis of the same game: do not inflate recurrence or reschedule SM-2.
        this.writeJson(blundersKey, list);
        return existing;
      }

      // Same blunder recurred in a new game or live session!
      existing.occurrenceCount += 1;
      existing.lastOccurredAt = now;
      existing.nextReviewAt = Math.min(existing.nextReviewAt, now);
      existing.isMastered = false;
      existing.streak = 0;
      if (gameId && !existing.sourceGameIds.includes(gameId)) {
        existing.sourceGameIds = [...existing.sourceGameIds, gameId];
      }
      this.writeJson(blundersKey, list);
      this.notifyMutation('blunders');
      return existing;
    }

    const category =
      input.category ??
      classifyMistakeCategory({
        beforeFen: input.fen,
        ply: input.historyMoves.length + 1,
        cpLoss: input.cpLoss,
      });

    const newRecord: UserBlunderRecord = {
      id: `blunder_${now}_${Math.random().toString(36).slice(2, 6)}`,
      userId: this.userId,
      fen: input.fen,
      historyMoves: input.historyMoves,
      playedSan: input.playedSan,
      bestMoveSan: input.bestMoveSan,
      cpLoss: input.cpLoss,
      openingName: input.openingName,
      explanation: input.explanation,
      category,
      source: input.source ?? 'free-board',
      sourceGameIds: gameId ? [gameId] : [],
      occurrenceCount: 1,
      createdAt: now,
      lastOccurredAt: now,
      ...createInitialSpacedState(now),
    };

    const nextList = [newRecord, ...list].slice(0, 150);
    this.writeJson(blundersKey, nextList);
    this.notifyMutation('blunders');
    return newRecord;
  }

  recordBlunderAttempt(
    id: string,
    success: boolean,
    solveMs?: number,
    now: number = Date.now()
  ): UserBlunderRecord | null {
    const list = this.getBlunders();
    const idx = list.findIndex((b) => b.id === id);
    if (idx === -1) return null;

    const updatedState = scheduleNextReview(list[idx], { success, solveMs, now });
    const updated: UserBlunderRecord = {
      ...list[idx],
      ...updatedState,
    };
    list[idx] = updated;
    this.writeJson(this.keys().blunders, list);
    if (success) {
      this.recordActivity('blunder-solved', now, false);
      this.notifyMutation('profile');
    }
    this.notifyMutation('blunders');
    return updated;
  }

  deleteBlunder(id: string): void {
    const nextList = this.getBlunders().filter((b) => b.id !== id);
    this.writeJson(this.keys().blunders, nextList);
    this.notifyMutation('blunders');
  }

  clearBlunders(): void {
    this.storage?.removeItem(this.keys().blunders);
    this.notifyMutation('blunders');
  }

  private readFavoritesForUser(targetUserId: string): string[] {
    const parsed = this.readJson<unknown[]>(this.keys(targetUserId).favorites, []);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : [];
  }

  getFavoriteOpeningIds(): string[] {
    return this.readFavoritesForUser(this.userId);
  }

  toggleFavoriteOpeningId(openingId: string): string[] {
    const current = this.getFavoriteOpeningIds();
    const exists = current.includes(openingId);
    const next = exists
      ? current.filter((id) => id !== openingId)
      : [openingId, ...current];
    this.writeJson(this.keys().favorites, next);
    this.notifyMutation('profile');
    return next;
  }

  private readGamesForUser(targetUserId: string): AnalyzedGameSummary[] {
    const raw = this.readJson<AnalyzedGameSummary[]>(this.keys(targetUserId).games, []);
    return Array.isArray(raw) ? raw.sort((a, b) => b.playedAt - a.playedAt) : [];
  }

  getAnalyzedGames(): AnalyzedGameSummary[] {
    return this.readGamesForUser(this.userId);
  }

  saveAnalyzedGame(game: Omit<AnalyzedGameSummary, 'userId'>): AnalyzedGameSummary {
    const list = this.getAnalyzedGames();
    const full: AnalyzedGameSummary = { ...game, userId: this.userId };
    const existingIdx = list.findIndex(
      (g) => g.id === full.id || (full.externalGameId && g.externalGameId === full.externalGameId)
    );
    if (existingIdx !== -1) {
      list[existingIdx] = full;
    } else {
      list.unshift(full);
    }
    this.writeJson(this.keys().games, list.slice(0, 50));
    this.recordActivity('game-analyzed', full.analyzedAt || Date.now(), false);
    this.notifyMutation('profile');
    this.notifyMutation('games');
    return full;
  }

  clearAnalyzedGames(): void {
    this.storage?.removeItem(this.keys().games);
    this.notifyMutation('games');
  }

  private readDailyRecordForUser(targetUserId: string): DailyCompletionRecord | null {
    const raw = this.readJson<{ dateKey?: unknown; stepIds?: unknown } | null>(
      this.keys(targetUserId).daily,
      null
    );
    if (!raw || typeof raw.dateKey !== 'string' || !Array.isArray(raw.stepIds)) {
      return null;
    }
    return {
      dateKey: raw.dateKey,
      stepIds: raw.stepIds.filter((s): s is string => typeof s === 'string'),
    };
  }

  getDailyCompletedSteps(dateKey: string): string[] {
    const rec = this.readDailyRecordForUser(this.userId);
    if (!rec || rec.dateKey !== dateKey) return [];
    return rec.stepIds;
  }

  setDailyCompletedSteps(dateKey: string, stepIds: string[]): void {
    const deduped = Array.from(new Set(stepIds.filter((s) => typeof s === 'string')));
    const prev = this.readDailyRecordForUser(this.userId);
    const unchanged =
      prev &&
      prev.dateKey === dateKey &&
      prev.stepIds.length === deduped.length &&
      prev.stepIds.every((v, idx) => v === deduped[idx]);
    if (unchanged) return;

    this.writeJson<DailyCompletionRecord>(this.keys().daily, {
      dateKey,
      stepIds: deduped,
    });
    if (deduped.length > 0) {
      this.recordActivity('step-done', Date.now(), false);
    }
    this.notifyMutation('profile');
  }

  private readActivityStateForUser(targetUserId: string): {
    activityDates: string[];
    dailyActivity: DailyActivityStats | null;
  } {
    const raw = this.readJson<{
      activityDates?: unknown;
      dailyActivity?: unknown;
    } | null>(this.keys(targetUserId).activity, null);

    const activityDates = Array.isArray(raw?.activityDates)
      ? Array.from(
          new Set(
            raw.activityDates.filter((d): d is string => typeof d === 'string' && d.length >= 10)
          )
        )
          .sort()
          .slice(-90)
      : [];

    let dailyActivity: DailyActivityStats | null = null;
    if (raw?.dailyActivity && typeof raw.dailyActivity === 'object') {
      const da = raw.dailyActivity as Record<string, unknown>;
      if (typeof da.dateKey === 'string') {
        dailyActivity = {
          dateKey: da.dateKey,
          blundersSolved: typeof da.blundersSolved === 'number' ? da.blundersSolved : 0,
          gamesAnalyzed: typeof da.gamesAnalyzed === 'number' ? da.gamesAnalyzed : 0,
          practiceGamesPlayed:
            typeof da.practiceGamesPlayed === 'number' ? da.practiceGamesPlayed : 0,
        };
      }
    }

    return { activityDates, dailyActivity };
  }

  private recordActivity(
    kind: 'blunder-solved' | 'game-analyzed' | 'practice-game' | 'step-done',
    now: number = Date.now(),
    emitProfileMutation: boolean = true
  ): void {
    const dateKey = getLocalDateKey(now);
    const state = this.readActivityStateForUser(this.userId);
    const nextDates = Array.from(new Set([...state.activityDates, dateKey]))
      .sort()
      .slice(-90);

    const prevDaily =
      state.dailyActivity && state.dailyActivity.dateKey === dateKey
        ? state.dailyActivity
        : {
            dateKey,
            blundersSolved: 0,
            gamesAnalyzed: 0,
            practiceGamesPlayed: 0,
          };

    const nextDaily: DailyActivityStats = {
      dateKey,
      blundersSolved: prevDaily.blundersSolved + (kind === 'blunder-solved' ? 1 : 0),
      gamesAnalyzed: prevDaily.gamesAnalyzed + (kind === 'game-analyzed' ? 1 : 0),
      practiceGamesPlayed: prevDaily.practiceGamesPlayed + (kind === 'practice-game' ? 1 : 0),
    };

    this.writeJson(this.keys().activity, {
      activityDates: nextDates,
      dailyActivity: nextDaily,
    });

    if (emitProfileMutation) {
      this.notifyMutation('profile');
    }
  }

  getActivityDates(): string[] {
    return this.readActivityStateForUser(this.userId).activityDates;
  }

  getDailyActivity(dateKey: string): DailyActivityStats {
    const { dailyActivity } = this.readActivityStateForUser(this.userId);
    if (dailyActivity && dailyActivity.dateKey === dateKey) {
      return dailyActivity;
    }
    return {
      dateKey,
      blundersSolved: 0,
      gamesAnalyzed: 0,
      practiceGamesPlayed: 0,
    };
  }

  recordPracticeSession(now: number = Date.now()): void {
    this.recordActivity('practice-game', now, true);
  }

  private readLichessForUser(targetUserId: string): string {
    if (!this.storage) return '';
    return (this.storage.getItem(this.keys(targetUserId).lichess) || '').trim();
  }

  getLichessUsername(): string {
    return this.readLichessForUser(this.userId);
  }

  setLichessUsername(username: string): void {
    const clean = username.trim();
    const key = this.keys().lichess;
    if (clean === this.getLichessUsername()) return;
    if (clean) {
      this.storage?.setItem(key, clean);
    } else {
      this.storage?.removeItem(key);
    }
    this.notifyMutation('profile');
  }

  exportSnapshot(userId: string = this.userId): UserDataSnapshot {
    const activity = this.readActivityStateForUser(userId);
    const lichess = this.readLichessForUser(userId);
    return {
      blunders: this.readBlundersForUser(userId),
      games: this.readGamesForUser(userId),
      favoriteOpeningIds: this.readFavoritesForUser(userId),
      dailyCompleted: this.readDailyRecordForUser(userId),
      activityDates: activity.activityDates,
      dailyActivity: activity.dailyActivity,
      lichessUsername: lichess || null,
    };
  }

  replaceSnapshot(snapshot: UserDataSnapshot, userId: string = this.userId): void {
    const keys = this.keys(userId);
    this.writeJson(keys.blunders, snapshot.blunders.slice(0, 150));
    this.writeJson(keys.games, snapshot.games.slice(0, 50));
    this.writeJson(keys.favorites, snapshot.favoriteOpeningIds);
    if (snapshot.dailyCompleted) {
      this.writeJson(keys.daily, snapshot.dailyCompleted);
    } else {
      this.storage?.removeItem(keys.daily);
    }
    const activityDates = snapshot.activityDates || [];
    const dailyActivity = snapshot.dailyActivity ?? null;
    if (activityDates.length > 0 || dailyActivity) {
      this.writeJson(keys.activity, { activityDates, dailyActivity });
    } else {
      this.storage?.removeItem(keys.activity);
    }
    const lichess = snapshot.lichessUsername?.trim();
    if (lichess) {
      this.storage?.setItem(keys.lichess, lichess);
    } else {
      this.storage?.removeItem(keys.lichess);
    }
  }

  clearSnapshot(userId: string = this.userId): void {
    const keys = this.keys(userId);
    this.storage?.removeItem(keys.blunders);
    this.storage?.removeItem(keys.games);
    this.storage?.removeItem(keys.favorites);
    this.storage?.removeItem(keys.daily);
    this.storage?.removeItem(keys.activity);
    this.storage?.removeItem(keys.lichess);
  }

  hasAnyData(userId: string = this.userId): boolean {
    const snap = this.exportSnapshot(userId);
    return (
      snap.blunders.length > 0 ||
      snap.games.length > 0 ||
      snap.favoriteOpeningIds.length > 0 ||
      Boolean(snap.dailyCompleted && snap.dailyCompleted.stepIds.length > 0) ||
      Boolean(snap.activityDates && snap.activityDates.length > 0) ||
      Boolean(snap.lichessUsername)
    );
  }

  getDueBlunders(now: number = Date.now()): UserBlunderRecord[] {
    return this.getBlunders().filter((b) => isDueForReview(b, now));
  }
}

export const userRepository = new LocalUserRepository();
