export type MistakeCategory =
  | 'hanging-piece'
  | 'missed-tactic'
  | 'opening'
  | 'king-safety'
  | 'endgame'
  | 'positional';

export interface MistakeCategoryMeta {
  id: MistakeCategory;
  label: string;
  shortLabel: string;
  badgeClass: string;
  academyTab: 'endgame' | 'middlegame' | 'strategy' | 'traps' | 'coach';
  drillSuggestion: string;
}

export const MISTAKE_CATEGORY_META: Record<MistakeCategory, MistakeCategoryMeta> = {
  'hanging-piece': {
    id: 'hanging-piece',
    label: 'Boşta Taş Bırakma',
    shortLabel: 'Boşta Taş',
    badgeClass: 'bg-rose-500/20 text-rose-200 border-rose-500/40',
    academyTab: 'traps',
    drillSuggestion: 'Hamle öncesi rakibin alış ve şah çekişlerini tarama pratiği (Tuzaklar & Taktik).',
  },
  'missed-tactic': {
    id: 'missed-tactic',
    label: 'Kaçırılan Taktik',
    shortLabel: 'Taktik',
    badgeClass: 'bg-orange-500/20 text-orange-200 border-orange-500/40',
    academyTab: 'traps',
    drillSuggestion: 'Çatal, açmaz ve saptırma motifleri için taktik/tuzak çalışması.',
  },
  opening: {
    id: 'opening',
    label: 'Açılış Hatası',
    shortLabel: 'Açılış',
    badgeClass: 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40',
    academyTab: 'coach',
    drillSuggestion: 'Açılış ağacında bu varyantın ana devam yollarını önizleme ile pekiştir.',
  },
  'king-safety': {
    id: 'king-safety',
    label: 'Şah Güvenliği / Mat',
    shortLabel: 'Şah Güvenliği',
    badgeClass: 'bg-red-500/25 text-red-200 border-red-500/50',
    academyTab: 'middlegame',
    drillSuggestion: 'Rok güvenliği ve şah kanadı savunma senaryolarını çalış (Oyun Ortası).',
  },
  endgame: {
    id: 'endgame',
    label: 'Oyunsonu Tekniği',
    shortLabel: 'Oyunsonu',
    badgeClass: 'bg-amber-500/20 text-amber-200 border-amber-500/40',
    academyTab: 'endgame',
    drillSuggestion: 'Opozisyon, kare kuralı ve kale sonları derslerini uygula (Oyunsonu Akademisi).',
  },
  positional: {
    id: 'positional',
    label: 'Plan / Konumsal Hata',
    shortLabel: 'Konumsal',
    badgeClass: 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40',
    academyTab: 'strategy',
    drillSuggestion: 'En kötü taşı iyileştirme ve piyon yapıları rehberini incele (Strateji Rehberi).',
  },
};

export const ALL_MISTAKE_CATEGORIES: MistakeCategory[] = [
  'hanging-piece',
  'missed-tactic',
  'opening',
  'king-safety',
  'endgame',
  'positional',
];

const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_SOON_MS = 10 * 60 * 1000; // 10 minutes on wrong answer

export interface SpacedRepetitionState {
  nextReviewAt: number;
  intervalDays: number;
  easeFactor: number;
  streak: number;
  solveCount: number;
  failCount: number;
  lastPracticedAt?: number;
  lastSolveMs?: number;
  isMastered: boolean;
}

export function createInitialSpacedState(now: number = Date.now()): SpacedRepetitionState {
  return {
    nextReviewAt: now,
    intervalDays: 0,
    easeFactor: 2.5,
    streak: 0,
    solveCount: 0,
    failCount: 0,
    isMastered: false,
  };
}

/**
 * Pure SM-2 spaced repetition scheduler tuned for chess blunder mastery.
 * - Failure resets streak to 0, tightens easeFactor, and schedules review in 10 minutes.
 * - Fast clean solves (<= 12s) accelerate interval expansion; slow solves (> 35s) grow conservatively.
 * - True mastery requires at least 3 consecutive clean solves AND intervalDays >= 7.
 */
export function scheduleNextReview(
  current: SpacedRepetitionState,
  attempt: { success: boolean; solveMs?: number; now?: number }
): SpacedRepetitionState {
  const now = attempt.now ?? Date.now();
  const baseEase = current.easeFactor > 0 ? current.easeFactor : 2.5;

  if (!attempt.success) {
    const nextEase = Math.max(1.3, Number((baseEase - 0.2).toFixed(2)));
    return {
      ...current,
      nextReviewAt: now + RETRY_SOON_MS,
      intervalDays: 0,
      easeFactor: nextEase,
      streak: 0,
      failCount: current.failCount + 1,
      lastPracticedAt: now,
      lastSolveMs: attempt.solveMs,
      isMastered: false,
    };
  }

  // Quality score (3 = slow/hesitant, 4 = normal, 5 = fast & confident)
  const solveMs = attempt.solveMs;
  const quality =
    solveMs !== undefined && solveMs <= 12_000
      ? 5
      : solveMs !== undefined && solveMs > 35_000
      ? 3
      : 4;

  const easeDelta = quality === 5 ? 0.1 : quality === 3 ? -0.08 : 0;
  const nextEase = Math.min(2.7, Math.max(1.3, Number((baseEase + easeDelta).toFixed(2))));
  const nextStreak = current.streak + 1;

  let nextIntervalDays: number;
  if (nextStreak === 1) {
    nextIntervalDays = 1;
  } else if (nextStreak === 2) {
    nextIntervalDays = quality === 5 ? 4 : 3;
  } else {
    const prevBase = Math.max(3, current.intervalDays || 3);
    const speedMult = quality === 5 ? 1.15 : quality === 3 ? 0.85 : 1;
    nextIntervalDays = Math.min(60, Math.max(prevBase + 2, Math.round(prevBase * nextEase * speedMult)));
  }

  const isMastered = nextStreak >= 3 && nextIntervalDays >= 7;

  return {
    ...current,
    nextReviewAt: now + nextIntervalDays * DAY_MS,
    intervalDays: nextIntervalDays,
    easeFactor: nextEase,
    streak: nextStreak,
    solveCount: current.solveCount + 1,
    lastPracticedAt: now,
    lastSolveMs: solveMs,
    isMastered,
  };
}

export function isDueForReview(
  item: Pick<SpacedRepetitionState, 'nextReviewAt'>,
  now: number = Date.now()
): boolean {
  return item.nextReviewAt <= now;
}

export function formatDueStatusTr(
  item: Pick<SpacedRepetitionState, 'nextReviewAt' | 'intervalDays' | 'isMastered'>,
  now: number = Date.now()
): string {
  const diffMs = item.nextReviewAt - now;
  if (diffMs <= 0) {
    return 'Şimdi Tekrar';
  }
  const diffMin = Math.ceil(diffMs / 60_000);
  if (diffMin < 60) {
    return `${diffMin} dk sonra`;
  }
  const diffHours = Math.ceil(diffMs / 3_600_000);
  if (diffHours < 24) {
    return `${diffHours} sa sonra`;
  }
  const diffDays = Math.max(1, Math.round(diffMs / DAY_MS));
  if (diffDays === 1) {
    return 'Yarın';
  }
  return item.isMastered ? `Pekiştirildi • ${diffDays} gün` : `${diffDays} gün sonra`;
}

export function sortByReviewPriority<
  T extends Pick<SpacedRepetitionState, 'nextReviewAt' | 'failCount'> & { occurrenceCount?: number }
>(items: T[], now: number = Date.now()): T[] {
  return [...items].sort((a, b) => {
    const aDue = a.nextReviewAt <= now;
    const bDue = b.nextReviewAt <= now;
    if (aDue !== bDue) return aDue ? -1 : 1;

    if (aDue && bDue) {
      // Among due items: recurring mistakes & failed items first, then most overdue
      const occDiff = (b.occurrenceCount ?? 1) - (a.occurrenceCount ?? 1);
      if (occDiff !== 0) return occDiff;
      const failDiff = b.failCount - a.failCount;
      if (failDiff !== 0) return failDiff;
      return a.nextReviewAt - b.nextReviewAt;
    }

    return a.nextReviewAt - b.nextReviewAt;
  });
}

/**
 * Counts total pieces (including pawns & kings) directly from the board part of a FEN string.
 */
export function countFenPieces(fen: string): number {
  const board = fen.split(' ')[0] || '';
  let count = 0;
  for (const ch of board) {
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
      count += 1;
    }
  }
  return count;
}

/**
 * Classifies a chess mistake into an actionable training motif for spaced repetition & diagnosis.
 * Only genuine forced mate threats (`isMateAgainstMover: true`) map to 'king-safety';
 * large non-mate material losses (e.g. 900 cp hanging Queen) route to 'hanging-piece' or 'missed-tactic'.
 */
export function classifyMistakeCategory(params: {
  beforeFen: string;
  ply: number;
  cpLoss?: number;
  isMateAgainstMover?: boolean;
  leftPieceHanging?: boolean;
}): MistakeCategory {
  const { beforeFen, ply, cpLoss = 0, isMateAgainstMover, leftPieceHanging } = params;

  if (isMateAgainstMover) {
    return 'king-safety';
  }

  const pieceCount = countFenPieces(beforeFen);
  if (pieceCount <= 12) {
    return 'endgame';
  }

  if (leftPieceHanging) {
    return 'hanging-piece';
  }

  if (ply <= 14) {
    return 'opening';
  }

  if (cpLoss >= 180) {
    return 'missed-tactic';
  }

  return 'positional';
}

/**
 * Normalizes a persisted spaced-repetition payload (including legacy pre-SM-2 records).
 * Legacy records that lack proven `streak` and `intervalDays` NEVER inherit `isMastered = true`;
 * their mastery & scheduling state is reset so they earn retention under the real SM-2 contract.
 */
export function normalizeSpacedState(
  raw: Record<string, unknown>,
  fallbackNow: number
): SpacedRepetitionState {
  const initial = createInitialSpacedState(fallbackNow);
  const solveCount = typeof raw.solveCount === 'number' && raw.solveCount >= 0 ? raw.solveCount : 0;
  const failCount = typeof raw.failCount === 'number' && raw.failCount >= 0 ? raw.failCount : 0;
  const lastPracticedAt =
    typeof raw.lastPracticedAt === 'number' ? raw.lastPracticedAt : undefined;
  const lastSolveMs = typeof raw.lastSolveMs === 'number' ? raw.lastSolveMs : undefined;

  const hasProvenSm2Schedule =
    typeof raw.streak === 'number' &&
    typeof raw.intervalDays === 'number' &&
    typeof raw.nextReviewAt === 'number';

  if (!hasProvenSm2Schedule) {
    // Legacy pre-SM-2 record: preserve solve/fail counters, but reset unproven mastery & due schedule
    return {
      nextReviewAt: fallbackNow,
      intervalDays: 0,
      easeFactor: initial.easeFactor,
      streak: 0,
      solveCount,
      failCount,
      lastPracticedAt,
      lastSolveMs,
      isMastered: false,
    };
  }

  const streak = Math.max(0, raw.streak as number);
  const intervalDays = Math.max(0, raw.intervalDays as number);
  const nextReviewAt = raw.nextReviewAt as number;
  const easeFactor =
    typeof raw.easeFactor === 'number' && raw.easeFactor >= 1.3 && raw.easeFactor <= 2.7
      ? raw.easeFactor
      : initial.easeFactor;

  return {
    nextReviewAt,
    intervalDays,
    easeFactor,
    streak,
    solveCount,
    failCount,
    lastPracticedAt,
    lastSolveMs,
    isMastered: Boolean(raw.isMastered) && streak >= 3 && intervalDays >= 7,
  };
}
