import {
  createInitialSpacedState,
  scheduleNextReview,
  classifyMistakeCategory,
  sortByReviewPriority,
  isDueForReview,
  type MistakeCategory,
  type SpacedRepetitionState,
} from '../utils/spacedRepetition';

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

/**
 * Storage-agnostic repository contract designed for drop-in Supabase (Auth + Postgres)
 * replacement later without changing UI components or training logic.
 */
export interface UserRepository {
  getActiveUserId(): string;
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
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const DEFAULT_USER_ID = 'local-guest';
const BLUNDERS_KEY = 'satranc_blunder_records';
const FAVORITES_KEY = 'satranc_favorite_openings_v1';
const GAMES_KEY = 'satranc_analyzed_games_v1';

function getBrowserStorage(): KeyValueStorage | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

function normalizeLegacyBlunder(raw: Record<string, unknown>, userId: string): UserBlunderRecord {
  const createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : Date.now();
  const initial = createInitialSpacedState(createdAt);
  const historyMoves = Array.isArray(raw.historyMoves)
    ? raw.historyMoves.filter((m): m is string => typeof m === 'string')
    : [];
  const fen = typeof raw.fen === 'string' ? raw.fen : '';
  const solveCount = typeof raw.solveCount === 'number' ? raw.solveCount : 0;
  const failCount = typeof raw.failCount === 'number' ? raw.failCount : 0;
  const legacyMastered = Boolean(raw.isMastered);
  const streak =
    typeof raw.streak === 'number' ? raw.streak : legacyMastered ? Math.max(3, solveCount) : solveCount;
  const intervalDays =
    typeof raw.intervalDays === 'number'
      ? raw.intervalDays
      : legacyMastered
      ? 7
      : solveCount > 0
      ? 1
      : 0;
  const lastPracticedAt =
    typeof raw.lastPracticedAt === 'number' ? raw.lastPracticedAt : undefined;
  const nextReviewAt =
    typeof raw.nextReviewAt === 'number'
      ? raw.nextReviewAt
      : lastPracticedAt && intervalDays > 0
      ? lastPracticedAt + intervalDays * 24 * 60 * 60 * 1000
      : createdAt;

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
    occurrenceCount:
      typeof raw.occurrenceCount === 'number' && raw.occurrenceCount >= 1
        ? raw.occurrenceCount
        : 1,
    createdAt,
    lastOccurredAt: typeof raw.lastOccurredAt === 'number' ? raw.lastOccurredAt : createdAt,
    nextReviewAt,
    intervalDays,
    easeFactor: typeof raw.easeFactor === 'number' ? raw.easeFactor : initial.easeFactor,
    streak,
    solveCount,
    failCount,
    lastPracticedAt,
    lastSolveMs: typeof raw.lastSolveMs === 'number' ? raw.lastSolveMs : undefined,
    isMastered: Boolean(raw.isMastered && streak >= 3 && intervalDays >= 7),
  };
}

export class LocalUserRepository implements UserRepository {
  private storage: KeyValueStorage | null;
  private userId: string;

  constructor(storage?: KeyValueStorage | null, userId: string = DEFAULT_USER_ID) {
    this.storage = storage === undefined ? getBrowserStorage() : storage;
    this.userId = userId;
  }

  getActiveUserId(): string {
    return this.userId;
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

  getBlunders(): UserBlunderRecord[] {
    const rawList = this.readJson<unknown[]>(BLUNDERS_KEY, []);
    if (!Array.isArray(rawList)) return [];
    const normalized = rawList
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => normalizeLegacyBlunder(item, this.userId))
      .filter((b) => Boolean(b.fen && b.bestMoveSan && b.bestMoveSan !== '?'));
    return sortByReviewPriority(normalized);
  }

  saveBlunder(input: SaveBlunderInput, now: number = Date.now()): UserBlunderRecord {
    const list = this.getBlunders();
    const existing = list.find(
      (b) => b.fen === input.fen && b.playedSan === input.playedSan
    );

    if (existing) {
      // Same blunder recurred! Increment recurrence count and bring back for immediate review.
      existing.occurrenceCount += 1;
      existing.lastOccurredAt = now;
      existing.nextReviewAt = Math.min(existing.nextReviewAt, now);
      existing.isMastered = false;
      existing.streak = 0;
      if (input.explanation) existing.explanation = input.explanation;
      if (input.cpLoss !== undefined) existing.cpLoss = input.cpLoss;
      this.writeJson(BLUNDERS_KEY, list);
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
      occurrenceCount: 1,
      createdAt: now,
      lastOccurredAt: now,
      ...createInitialSpacedState(now),
    };

    const nextList = [newRecord, ...list].slice(0, 150);
    this.writeJson(BLUNDERS_KEY, nextList);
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
    this.writeJson(BLUNDERS_KEY, list);
    return updated;
  }

  deleteBlunder(id: string): void {
    const nextList = this.getBlunders().filter((b) => b.id !== id);
    this.writeJson(BLUNDERS_KEY, nextList);
  }

  clearBlunders(): void {
    this.storage?.removeItem(BLUNDERS_KEY);
  }

  getFavoriteOpeningIds(): string[] {
    const parsed = this.readJson<unknown[]>(FAVORITES_KEY, []);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : [];
  }

  toggleFavoriteOpeningId(openingId: string): string[] {
    const current = this.getFavoriteOpeningIds();
    const exists = current.includes(openingId);
    const next = exists
      ? current.filter((id) => id !== openingId)
      : [openingId, ...current];
    this.writeJson(FAVORITES_KEY, next);
    return next;
  }

  getAnalyzedGames(): AnalyzedGameSummary[] {
    const raw = this.readJson<AnalyzedGameSummary[]>(GAMES_KEY, []);
    return Array.isArray(raw) ? raw.sort((a, b) => b.playedAt - a.playedAt) : [];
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
    this.writeJson(GAMES_KEY, list.slice(0, 50));
    return full;
  }

  clearAnalyzedGames(): void {
    this.storage?.removeItem(GAMES_KEY);
  }

  getDueBlunders(now: number = Date.now()): UserBlunderRecord[] {
    return this.getBlunders().filter((b) => isDueForReview(b, now));
  }
}

export const userRepository = new LocalUserRepository();
