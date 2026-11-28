import { Chess } from 'chess.js';
import {
  ALL_MISTAKE_CATEGORIES,
  MISTAKE_CATEGORY_META,
  type MistakeCategory,
  type MistakeCategoryMeta,
} from './spacedRepetition.ts';

export interface ParsedMoveStep {
  ply: number; // 1-based
  san: string;
  from: string;
  to: string;
  mover: 'white' | 'black';
  beforeFen: string;
  afterFen: string;
}

export interface ParsedPgnGame {
  id: string;
  externalGameId?: string;
  white: string;
  black: string;
  result: 'white' | 'black' | 'draw' | 'unknown';
  playedAt: number;
  eco?: string;
  openingName?: string;
  moves: ParsedMoveStep[];
}

export interface GameSummaryForDiagnosis {
  id: string;
  playedAt: number;
  openingName: string;
  eco?: string;
  accuracyPercent: number | null;
  blunderCount: number;
  mistakeCount: number;
  categoryCounts: Record<MistakeCategory, number>;
}

export interface BlunderForDiagnosis {
  openingName: string;
  category: MistakeCategory;
  occurrenceCount: number;
  isMastered: boolean;
  nextReviewAt: number;
}

export type WeaknessTrend = 'improving' | 'worsening' | 'stable' | 'insufficient-data';

export interface WeaknessInsight {
  category: MistakeCategory;
  meta: MistakeCategoryMeta;
  totalCount: number;
  affectedGames: number;
  perGameRate: number;
  recentRate: number | null;
  previousRate: number | null;
  trend: WeaknessTrend;
  dueBlunderCount: number;
}

export interface OpeningProblemInsight {
  openingName: string;
  mistakeCount: number;
}

export interface PlayerDiagnosisProfile {
  analyzedGameCount: number;
  averageAccuracy: number | null;
  totalBlunders: number;
  totalMistakes: number;
  topWeaknesses: WeaknessInsight[];
  problemOpenings: OpeningProblemInsight[];
  overallTrend: WeaknessTrend;
}

/**
 * Strips PGN comments `{...}`, semicolon comments `;...`, NAG tokens `$12`,
 * and nested parenthesized variations `(...)` cleanly.
 */
function stripPgnAnnotations(moveText: string): string {
  // Remove {...} comments (can span lines)
  let cleaned = moveText.replace(/\{[^}]*\}/g, ' ');
  // Remove ; line comments
  cleaned = cleaned.replace(/;[^\n]*/g, ' ');
  // Iteratively strip nested (...) variations
  let prev = '';
  while (prev !== cleaned) {
    prev = cleaned;
    cleaned = cleaned.replace(/\([^()]*\)/g, ' ');
  }
  // Remove NAG annotations ($1, $2, etc.)
  cleaned = cleaned.replace(/\$\d+/g, ' ');
  return cleaned;
}

function parseHeaders(headerBlock: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const regex = /\[\s*([A-Za-z0-9_]+)\s+"([^"]*)"\s*\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(headerBlock)) !== null) {
    headers[match[1]] = match[2];
  }
  return headers;
}

function parseResultHeader(res?: string): 'white' | 'black' | 'draw' | 'unknown' {
  if (res === '1-0') return 'white';
  if (res === '0-1') return 'black';
  if (res === '1/2-1/2') return 'draw';
  return 'unknown';
}

function parsePlayedAt(headers: Record<string, string>, fallbackNow: number): number {
  const rawDate = headers.UTCDate || headers.Date;
  if (!rawDate || rawDate.includes('?')) return fallbackNow;
  const isoDate = rawDate.replace(/\./g, '-');
  const rawTime = headers.UTCTime && !headers.UTCTime.includes('?') ? headers.UTCTime : '12:00:00';
  const parsed = Date.parse(`${isoDate}T${rawTime}Z`);
  return Number.isNaN(parsed) ? fallbackNow : parsed;
}

function extractExternalId(headers: Record<string, string>): string | undefined {
  const site = headers.Site || headers.Link || '';
  const lichessMatch = site.match(/lichess\.org\/([A-Za-z0-9]{8})/);
  if (lichessMatch) return `lichess_${lichessMatch[1]}`;
  const chessComMatch = site.match(/chess\.com\/game\/(?:live|daily)\/(\d+)/);
  if (chessComMatch) return `chesscom_${chessComMatch[1]}`;
  return undefined;
}

function stableHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * Parses one or multiple PGN games (supports pasted raw move lists without headers,
 * Chess.com PGN exports, and Lichess PGN exports).
 */
export function parsePgnGames(
  rawPgn: string,
  maxGames: number = 5,
  fallbackNow: number = Date.now()
): ParsedPgnGame[] {
  const trimmed = rawPgn.trim();
  if (!trimmed) return [];

  // Split multi-game PGN on [Event "..."] boundaries (or keep single block if headerless)
  const rawChunks: string[] = [];
  if (/^\s*\[Event\s+"/m.test(trimmed)) {
    const parts = trimmed.split(/(?=^\s*\[Event\s+")/m).filter((p) => p.trim().length > 0);
    rawChunks.push(...parts);
  } else {
    rawChunks.push(trimmed);
  }

  const parsedGames: ParsedPgnGame[] = [];

  for (const chunk of rawChunks) {
    if (parsedGames.length >= maxGames) break;

    const headers = parseHeaders(chunk);
    // Remove header lines to isolate movetext
    const moveTextRaw = chunk.replace(/^\s*\[[^\]]+\]\s*$/gm, ' ');
    const moveText = stripPgnAnnotations(moveTextRaw);

    const tokens = moveText
      .replace(/\d+\.+/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0 && !['1-0', '0-1', '1/2-1/2', '*'].includes(t));

    if (tokens.length === 0) continue;

    const startFen = headers.SetUp === '1' && headers.FEN ? headers.FEN : undefined;
    let chess: Chess;
    try {
      chess = startFen ? new Chess(startFen) : new Chess();
    } catch {
      continue;
    }

    const moves: ParsedMoveStep[] = [];
    for (const rawToken of tokens) {
      // Strip trailing annotation glyphs like !, ?, !!, ?!, etc.
      const cleanSan = rawToken.replace(/[!?]+$/, '');
      if (!cleanSan) continue;
      const beforeFen = chess.fen();
      const mover: 'white' | 'black' = chess.turn() === 'w' ? 'white' : 'black';
      try {
        const mv = chess.move(cleanSan);
        if (!mv) break;
        moves.push({
          ply: moves.length + 1,
          san: mv.san,
          from: mv.from,
          to: mv.to,
          mover,
          beforeFen,
          afterFen: chess.fen(),
        });
      } catch {
        break;
      }
    }

    if (moves.length < 4) continue;

    const externalGameId = extractExternalId(headers);
    const id =
      externalGameId ||
      `pgn_${stableHash(`${headers.White || ''}|${headers.Black || ''}|${moves.map((m) => m.san).join(' ')}`)}`;

    parsedGames.push({
      id,
      externalGameId,
      white: headers.White || 'Beyaz',
      black: headers.Black || 'Siyah',
      result: parseResultHeader(headers.Result),
      playedAt: parsePlayedAt(headers, fallbackNow),
      eco: headers.ECO && headers.ECO !== '?' ? headers.ECO : undefined,
      openingName: headers.Opening && headers.Opening !== '?' ? headers.Opening : undefined,
      moves,
    });
  }

  return parsedGames;
}

/**
 * Determines which color the player played based on username match, or falls back to preferredColor.
 */
export function resolvePlayerColor(
  game: Pick<ParsedPgnGame, 'white' | 'black'>,
  username?: string,
  fallback: 'white' | 'black' = 'white'
): 'white' | 'black' {
  const q = username?.trim().toLowerCase();
  if (q) {
    if (game.white.toLowerCase() === q) return 'white';
    if (game.black.toLowerCase() === q) return 'black';
  }
  return fallback;
}

export function resolveGameResultForPlayer(
  result: ParsedPgnGame['result'],
  playerColor: 'white' | 'black'
): 'win' | 'draw' | 'loss' | 'unknown' {
  if (result === 'draw') return 'draw';
  if (result === 'unknown') return 'unknown';
  return result === playerColor ? 'win' : 'loss';
}

function computeRateTrend(
  recentRate: number | null,
  previousRate: number | null
): WeaknessTrend {
  if (recentRate === null || previousRate === null) return 'insufficient-data';
  const diff = recentRate - previousRate;
  if (diff <= -0.25) return 'improving';
  if (diff >= 0.25) return 'worsening';
  return 'stable';
}

/**
 * Builds the player's recurring weakness profile and recurrence trends across analyzed games
 * and Blunder Book entries. Measures whether mistakes are actually decreasing over time.
 */
export function buildDiagnosisProfile(
  games: GameSummaryForDiagnosis[],
  blunders: BlunderForDiagnosis[],
  now: number = Date.now()
): PlayerDiagnosisProfile {
  const sortedGames = [...games].sort((a, b) => b.playedAt - a.playedAt);
  const analyzedGameCount = sortedGames.length;

  const ratedAccuracies = sortedGames
    .map((g) => g.accuracyPercent)
    .filter((a): a is number => a !== null);
  const averageAccuracy =
    ratedAccuracies.length > 0
      ? Math.round(ratedAccuracies.reduce((s, a) => s + a, 0) / ratedAccuracies.length)
      : null;

  let totalBlunders = 0;
  let totalMistakes = 0;
  for (const g of sortedGames) {
    totalBlunders += g.blunderCount;
    totalMistakes += g.mistakeCount;
  }

  // Split games into recent half vs older half for genuine recurrence trend tracking (needs >= 4 games)
  const hasTrendWindow = sortedGames.length >= 4;
  const splitIdx = Math.min(5, Math.floor(sortedGames.length / 2));
  const recentWindow = hasTrendWindow ? sortedGames.slice(0, splitIdx) : [];
  const previousWindow = hasTrendWindow ? sortedGames.slice(splitIdx, splitIdx * 2) : [];

  const insights: WeaknessInsight[] = [];

  for (const cat of ALL_MISTAKE_CATEGORIES) {
    let totalCount = 0;
    let affectedGames = 0;

    for (const g of sortedGames) {
      const c = g.categoryCounts[cat] || 0;
      totalCount += c;
      if (c > 0) affectedGames += 1;
    }

    const catBlunders = blunders.filter((b) => b.category === cat);
    const dueBlunderCount = catBlunders.filter((b) => b.nextReviewAt <= now).length;

    // If no games analyzed yet, still synthesize from Blunder Book occurrences
    if (analyzedGameCount === 0) {
      totalCount = catBlunders.reduce((acc, b) => acc + b.occurrenceCount, 0);
    }

    if (totalCount === 0) continue;

    const perGameRate =
      analyzedGameCount > 0 ? Number((totalCount / analyzedGameCount).toFixed(2)) : totalCount;

    const recentRate =
      recentWindow.length > 0
        ? Number(
            (
              recentWindow.reduce((s, g) => s + (g.categoryCounts[cat] || 0), 0) /
              recentWindow.length
            ).toFixed(2)
          )
        : null;
    const previousRate =
      previousWindow.length > 0
        ? Number(
            (
              previousWindow.reduce((s, g) => s + (g.categoryCounts[cat] || 0), 0) /
              previousWindow.length
            ).toFixed(2)
          )
        : null;

    insights.push({
      category: cat,
      meta: MISTAKE_CATEGORY_META[cat],
      totalCount,
      affectedGames,
      perGameRate,
      recentRate,
      previousRate,
      trend: computeRateTrend(recentRate, previousRate),
      dueBlunderCount,
    });
  }

  insights.sort((a, b) => b.totalCount - a.totalCount || b.affectedGames - a.affectedGames);

  // Opening problem aggregation from blunders & games
  const openingMistakeMap = new Map<string, number>();
  for (const b of blunders) {
    if (b.category === 'opening' && b.openingName) {
      openingMistakeMap.set(
        b.openingName,
        (openingMistakeMap.get(b.openingName) || 0) + b.occurrenceCount
      );
    }
  }
  const problemOpenings: OpeningProblemInsight[] = Array.from(openingMistakeMap.entries())
    .map(([openingName, mistakeCount]) => ({ openingName, mistakeCount }))
    .sort((a, b) => b.mistakeCount - a.mistakeCount)
    .slice(0, 3);

  // Overall mistake-per-game trend across recent vs previous window
  let overallTrend: WeaknessTrend = 'insufficient-data';
  if (recentWindow.length > 0 && previousWindow.length > 0) {
    const recErr =
      recentWindow.reduce((s, g) => s + g.blunderCount + g.mistakeCount, 0) / recentWindow.length;
    const prevErr =
      previousWindow.reduce((s, g) => s + g.blunderCount + g.mistakeCount, 0) /
      previousWindow.length;
    overallTrend = computeRateTrend(recErr, prevErr);
  }

  return {
    analyzedGameCount,
    averageAccuracy,
    totalBlunders,
    totalMistakes,
    topWeaknesses: insights.slice(0, 3),
    problemOpenings,
    overallTrend,
  };
}
