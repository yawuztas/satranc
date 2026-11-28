import { Chess } from 'chess.js';
import {
  parsePgnGames,
  resolvePlayerColor,
  resolveGameResultForPlayer,
  type ParsedMoveStep,
  type ParsedPgnGame,
} from '../utils/gameDiagnosis';
import { findOpeningByMoves, getBranchDirectory } from '../data/openingsDatabase';
import {
  classifyMove,
  computeAccuracySummary,
  type MoveClassification,
} from '../utils/moveClassifier';
import { extractBoardFeatures } from '../utils/boardFeatureExtractor';
import {
  ALL_MISTAKE_CATEGORIES,
  classifyMistakeCategory,
  type MistakeCategory,
} from '../utils/spacedRepetition';
import {
  userRepository,
  type AnalyzedGameSummary,
  type UserBlunderRecord,
} from './userRepository';
import { stockfishService } from './stockfishService';

interface QuickEvalPoint {
  score: number; // White perspective centipawns
  isMate: boolean;
  mateIn?: number; // White perspective
  bestMoveUci?: string;
  bestMoveSan?: string;
  depth: number;
}

export interface AnalysisProgress {
  gameIndex: number; // 1-based
  totalGames: number;
  ply: number;
  totalPlies: number;
  stage: 'fetching' | 'pass1' | 'pass2' | 'saving';
  message: string;
}

export interface GameAnalysisBatchResult {
  analyzedGames: AnalyzedGameSummary[];
  savedBlunders: UserBlunderRecord[];
  skippedCachedCount: number;
  cancelled: boolean;
}

function uciToSanSafe(fen: string, uci?: string): string | undefined {
  if (!uci || uci.length < 4 || uci === '(none)') return undefined;
  try {
    const c = new Chess(fen);
    const m = c.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined,
    });
    return m?.san;
  } catch {
    return undefined;
  }
}

/**
 * Stockfish runner dedicated to batch PGN/Lichess diagnosis.
 * Reuses the warmed-up singleton Stockfish worker (no duplicate WASM cold-start contention)
 * and falls back cleanly to a standalone `/stockfish/stockfish.js` worker if needed.
 */
class BatchStockfishRunner {
  private mode: 'singleton' | 'fallback' | null = null;
  private worker: Worker | null = null;
  private readyPromise: Promise<void> | null = null;

  private ensureFallbackWorker(): Promise<void> {
    if (this.worker && this.readyPromise) return this.readyPromise;
    if (typeof window === 'undefined') {
      return Promise.reject(new Error('Tarayıcı ortamı gerekli.'));
    }

    this.readyPromise = new Promise<void>((resolve, reject) => {
      try {
        const w = new Worker('/stockfish/stockfish.js');
        this.worker = w;

        const timeout = window.setTimeout(() => {
          this.readyPromise = null;
          this.worker = null;
          try {
            w.terminate();
          } catch {
            // ignore
          }
          reject(new Error('Stockfish analiz motoru başlatılamadı (zaman aşımı).'));
        }, 12000);

        w.onmessage = (ev: MessageEvent) => {
          const line = typeof ev.data === 'string' ? ev.data : '';
          if (line === 'readyok') {
            window.clearTimeout(timeout);
            resolve();
          }
        };

        w.onerror = () => {
          window.clearTimeout(timeout);
          this.readyPromise = null;
          this.worker = null;
          try {
            w.terminate();
          } catch {
            // ignore
          }
          reject(new Error('Stockfish motoru yüklenemedi.'));
        };

        w.postMessage('uci');
        w.postMessage('setoption name Threads value 1');
        w.postMessage('setoption name Hash value 16');
        w.postMessage('setoption name MultiPV value 1');
        w.postMessage('isready');
      } catch (err) {
        this.readyPromise = null;
        this.worker = null;
        reject(err);
      }
    });

    return this.readyPromise;
  }

  async evaluateFen(
    fen: string,
    depth: number,
    signal?: AbortSignal
  ): Promise<QuickEvalPoint | null> {
    if (signal?.aborted) return null;

    if (this.mode === null) {
      const ready = await stockfishService.waitUntilReady(4000);
      if (signal?.aborted) return null;
      this.mode = ready ? 'singleton' : 'fallback';
    }

    if (this.mode === 'singleton') {
      const ev = await stockfishService.evaluatePositionOnce(fen, depth, signal, 6000);
      if (signal?.aborted) return null;
      if (ev) {
        return {
          score: ev.score,
          isMate: ev.isMate,
          mateIn: ev.mateIn,
          bestMoveUci: ev.bestMove,
          bestMoveSan: ev.bestMoveSan ?? uciToSanSafe(fen, ev.bestMove),
          depth: ev.depth,
        };
      }
      // Singleton unavailable or stopped mid-flight -> fall back to standalone stockfish.js
      this.mode = 'fallback';
    }

    await this.ensureFallbackWorker();
    if (signal?.aborted || !this.worker) return null;

    const w = this.worker;
    const isBlackToMove = fen.split(' ')[1] === 'b';

    return new Promise<QuickEvalPoint | null>((resolve) => {
      let latestScore = 0;
      let latestIsMate = false;
      let latestMateIn: number | undefined;
      let latestDepth = 0;
      let latestPvBest: string | undefined;
      let settled = false;

      const finish = (result: QuickEvalPoint | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(safetyTimer);
        signal?.removeEventListener('abort', onAbort);
        w.onmessage = null;
        resolve(result);
      };

      const onAbort = () => {
        try {
          w.postMessage('stop');
        } catch {
          // ignore
        }
        finish(null);
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      const safetyTimer = window.setTimeout(() => {
        try {
          w.postMessage('stop');
        } catch {
          // ignore
        }
        finish({
          score: latestScore,
          isMate: latestIsMate,
          mateIn: latestMateIn,
          bestMoveUci: latestPvBest,
          bestMoveSan: uciToSanSafe(fen, latestPvBest),
          depth: latestDepth,
        });
      }, 6000);

      w.onmessage = (ev: MessageEvent) => {
        const line = typeof ev.data === 'string' ? ev.data : '';
        if (
          line.startsWith('info') &&
          line.includes('score') &&
          !line.includes('upperbound') &&
          !line.includes('lowerbound')
        ) {
          const depthMatch = line.match(/\bdepth\s+(\d+)/);
          const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
          const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
          const pvMatch = line.match(/\bpv\s+([a-h1-8qrbn]+)/);

          if (depthMatch) latestDepth = parseInt(depthMatch[1], 10);
          if (mateMatch) {
            const rawMate = parseInt(mateMatch[1], 10);
            latestIsMate = true;
            latestMateIn = isBlackToMove ? -rawMate : rawMate;
            latestScore = latestMateIn > 0 ? 10000 : -10000;
          } else if (cpMatch) {
            const rawCp = parseInt(cpMatch[1], 10);
            latestIsMate = false;
            latestMateIn = undefined;
            latestScore = isBlackToMove ? -rawCp : rawCp;
          }
          if (pvMatch) {
            latestPvBest = pvMatch[1];
          }
          return;
        }

        if (line.startsWith('bestmove')) {
          const uci = line.split(' ')[1];
          const bestUci = uci && uci !== '(none)' ? uci : latestPvBest;
          finish({
            score: latestScore,
            isMate: latestIsMate,
            mateIn: latestMateIn,
            bestMoveUci: bestUci,
            bestMoveSan: uciToSanSafe(fen, bestUci),
            depth: Math.max(latestDepth, depth),
          });
        }
      };

      w.postMessage(`position fen ${fen}`);
      w.postMessage(`go depth ${depth}`);
    });
  }

  terminate() {
    if (this.mode === 'singleton') {
      stockfishService.stop();
    }
    if (this.worker) {
      try {
        this.worker.postMessage('quit');
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
      this.readyPromise = null;
    }
  }
}

/**
 * Fetches recent public games from Lichess (no OAuth token required for public accounts).
 */
export async function fetchLichessRecentGames(
  username: string,
  count: number = 5,
  signal?: AbortSignal
): Promise<ParsedPgnGame[]> {
  const cleanUser = username.trim();
  if (!cleanUser) {
    throw new Error('Lütfen geçerli bir Lichess kullanıcı adı girin.');
  }

  const clampedCount = Math.min(5, Math.max(1, count));
  const url = `https://lichess.org/api/games/user/${encodeURIComponent(
    cleanUser
  )}?max=${clampedCount}&pgnInJson=false&clocks=false&evals=false&opening=true&perfType=blitz,rapid,classical,bullet`;

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: 'application/x-chess-pgn' },
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw new Error('İptal edildi.');
    throw new Error(
      `Lichess sunucusuna bağlanılamadı (${err instanceof Error ? err.message : 'ağ hatası'}).`
    );
  }

  if (res.status === 404) {
    throw new Error(`"${cleanUser}" adlı Lichess kullanıcısı bulunamadı.`);
  }
  if (res.status === 429) {
    throw new Error('Lichess istek sınırı doldu; lütfen 1 dakika sonra tekrar deneyin.');
  }
  if (!res.ok) {
    throw new Error(`Lichess API hatası (HTTP ${res.status}).`);
  }

  const pgnText = await res.text();
  const parsed = parsePgnGames(pgnText, clampedCount);
  if (parsed.length === 0) {
    throw new Error(
      `"${cleanUser}" hesabında analiz edilebilir standart satranç maçı bulunamadı.`
    );
  }
  return parsed;
}

/**
 * Two-pass fast browser analyzer:
 *  - Skips book moves (0 ms)
 *  - Pass 1: depth 8 scan across non-book player moves
 *  - Pass 2: depth 11 verification ONLY on turning points (cpLoss >= 115 or mate)
 *  - Saves top confirmed mistakes directly to SM-2 Blunder Book & caches game summaries
 */
export async function analyzeParsedGames(
  games: ParsedPgnGame[],
  options: {
    source: 'pgn' | 'lichess';
    username?: string;
    fallbackColor?: 'white' | 'black';
    forceReanalyze?: boolean;
    onProgress?: (progress: AnalysisProgress) => void;
    signal?: AbortSignal;
  }
): Promise<GameAnalysisBatchResult> {
  const runner = new BatchStockfishRunner();
  const existingGames = userRepository.getAnalyzedGames();
  const analyzedGames: AnalyzedGameSummary[] = [];
  const savedBlunders: UserBlunderRecord[] = [];
  let skippedCachedCount = 0;

  try {
    for (let gIdx = 0; gIdx < games.length; gIdx++) {
      if (options.signal?.aborted) {
        return { analyzedGames, savedBlunders, skippedCachedCount, cancelled: true };
      }

      const game = games[gIdx];
      const playerColor = resolvePlayerColor(game, options.username, options.fallbackColor ?? 'white');
      const cached = existingGames.find(
        (eg) =>
          eg.id === game.id ||
          (game.externalGameId && eg.externalGameId === game.externalGameId)
      );
      if (cached && !options.forceReanalyze && cached.playerColor === playerColor) {
        analyzedGames.push(cached);
        skippedCachedCount += 1;
        continue;
      }

      const opponentName = playerColor === 'white' ? game.black : game.white;
      const allSans = game.moves.map((m) => m.san);
      const detectedOpening = findOpeningByMoves(allSans);
      const openingName = detectedOpening?.name || game.openingName || 'Standart Oyun';
      const eco = detectedOpening?.eco || game.eco;

      // Determine book status for each ply (fast, pure in-memory ECO check)
      const bookFlags: boolean[] = [];
      const bookSim = new Chess();
      const seenSans: string[] = [];
      for (const mv of game.moves) {
        const branches = getBranchDirectory(seenSans, bookSim, 'all', 50, false).branches;
        const isBook = branches.some((b) => b.san === mv.san);
        bookFlags.push(isBook);
        try {
          bookSim.move(mv.san);
        } catch {
          break;
        }
        seenSans.push(mv.san);
      }

      // Pass 1: Fast depth-8 evaluation cache per FEN
      const pass1Cache = new Map<string, QuickEvalPoint>();
      const playerMoves = game.moves.filter((m) => m.mover === playerColor);
      const turningPointIndices: number[] = [];

      const classifications: Array<{
        step: ParsedMoveStep;
        cls: MoveClassification;
        preBestSan?: string;
      }> = [];

      for (let i = 0; i < playerMoves.length; i++) {
        if (options.signal?.aborted) {
          return { analyzedGames, savedBlunders, skippedCachedCount, cancelled: true };
        }

        const step = playerMoves[i];
        const moveIdx = step.ply - 1;

        options.onProgress?.({
          gameIndex: gIdx + 1,
          totalGames: games.length,
          ply: step.ply,
          totalPlies: game.moves.length,
          stage: 'pass1',
          message: `Maç ${gIdx + 1}/${games.length} • Hızlı tarama (Hamle ${Math.ceil(step.ply / 2)})`,
        });

        if (bookFlags[moveIdx]) {
          classifications.push({
            step,
            cls: classifyMove({ san: step.san, mover: step.mover, wasBook: true }),
          });
          continue;
        }

        let preEval = pass1Cache.get(step.beforeFen);
        if (!preEval) {
          const ev = await runner.evaluateFen(step.beforeFen, 8, options.signal);
          if (!ev) return { analyzedGames, savedBlunders, skippedCachedCount, cancelled: true };
          preEval = ev;
          pass1Cache.set(step.beforeFen, ev);
        }

        let postEval = pass1Cache.get(step.afterFen);
        if (!postEval) {
          const ev = await runner.evaluateFen(step.afterFen, 8, options.signal);
          if (!ev) return { analyzedGames, savedBlunders, skippedCachedCount, cancelled: true };
          postEval = ev;
          pass1Cache.set(step.afterFen, ev);
        }

        const cls = classifyMove({
          san: step.san,
          mover: step.mover,
          wasBook: false,
          preBestSan: preEval.bestMoveSan,
          preScoreWhiteCp: preEval.score,
          postScoreWhiteCp: postEval.score,
          postIsMate: postEval.isMate,
          postMateIn: postEval.mateIn,
        });

        classifications.push({ step, cls, preBestSan: preEval.bestMoveSan });

        if (cls.cpLoss >= 115 || cls.isMateBlunder) {
          turningPointIndices.push(classifications.length - 1);
        }
      }

      // Pass 2: Deep depth-11 verification ONLY on candidate turning points
      const verifiedMistakes: Array<{
        step: (typeof playerMoves)[number];
        bestMoveSan: string;
        cpLoss: number;
        isMateBlunder: boolean;
        summary: string;
        category: MistakeCategory;
        quality: 'mistake' | 'blunder';
      }> = [];

      for (let t = 0; t < turningPointIndices.length; t++) {
        if (options.signal?.aborted) {
          return { analyzedGames, savedBlunders, skippedCachedCount, cancelled: true };
        }

        const cIdx = turningPointIndices[t];
        const entry = classifications[cIdx];
        const step = entry.step;

        options.onProgress?.({
          gameIndex: gIdx + 1,
          totalGames: games.length,
          ply: step.ply,
          totalPlies: game.moves.length,
          stage: 'pass2',
          message: `Maç ${gIdx + 1}/${games.length} • Kritik konum doğrulanıyor (${t + 1}/${turningPointIndices.length})`,
        });

        const deepPre = await runner.evaluateFen(step.beforeFen, 11, options.signal);
        if (!deepPre) return { analyzedGames, savedBlunders, skippedCachedCount, cancelled: true };
        const deepPost = await runner.evaluateFen(step.afterFen, 11, options.signal);
        if (!deepPost) return { analyzedGames, savedBlunders, skippedCachedCount, cancelled: true };

        const refined = classifyMove({
          san: step.san,
          mover: step.mover,
          wasBook: false,
          preBestSan: deepPre.bestMoveSan,
          preScoreWhiteCp: deepPre.score,
          postScoreWhiteCp: deepPost.score,
          postIsMate: deepPost.isMate,
          postMateIn: deepPost.mateIn,
        });

        classifications[cIdx] = {
          step,
          cls: refined,
          preBestSan: deepPre.bestMoveSan,
        };

        if (
          (refined.quality === 'mistake' || refined.quality === 'blunder') &&
          deepPre.bestMoveSan &&
          deepPre.bestMoveSan !== step.san
        ) {
          const afterFeatures = extractBoardFeatures(step.afterFen, step.mover);
          const category = classifyMistakeCategory({
            beforeFen: step.beforeFen,
            ply: step.ply,
            cpLoss: refined.cpLoss,
            isMateAgainstMover: Boolean(refined.isMateBlunder),
            leftPieceHanging: afterFeatures.friendlyHanging.length > 0,
          });

          verifiedMistakes.push({
            step,
            bestMoveSan: deepPre.bestMoveSan,
            cpLoss: refined.cpLoss,
            isMateBlunder: Boolean(refined.isMateBlunder),
            summary: refined.summary,
            category,
            quality: refined.quality,
          });
        }
      }

      // Compute game category counts & accuracy
      const categoryCounts = {} as Record<MistakeCategory, number>;
      for (const cat of ALL_MISTAKE_CATEGORIES) categoryCounts[cat] = 0;
      for (const m of verifiedMistakes) {
        categoryCounts[m.category] = (categoryCounts[m.category] || 0) + 1;
      }

      const acc = computeAccuracySummary(classifications.map((c) => c.cls));

      options.onProgress?.({
        gameIndex: gIdx + 1,
        totalGames: games.length,
        ply: game.moves.length,
        totalPlies: game.moves.length,
        stage: 'saving',
        message: `Maç ${gIdx + 1}/${games.length} kaydediliyor...`,
      });

      // Save top 4 worst verified mistakes per game to SM-2 Blunder Book
      const topMistakes = [...verifiedMistakes]
        .sort((a, b) => Number(b.isMateBlunder) - Number(a.isMateBlunder) || b.cpLoss - a.cpLoss)
        .slice(0, 4);

      for (const m of topMistakes) {
        const saved = userRepository.saveBlunder({
          fen: m.step.beforeFen,
          historyMoves: allSans.slice(0, m.step.ply - 1),
          playedSan: m.step.san,
          bestMoveSan: m.bestMoveSan,
          cpLoss: m.cpLoss,
          openingName,
          explanation: m.summary,
          category: m.category,
          source: options.source,
          gameId: game.externalGameId || game.id,
        });
        savedBlunders.push(saved);
      }

      const summary = userRepository.saveAnalyzedGame({
        id: game.id,
        externalGameId: game.externalGameId,
        source: options.source,
        playedAt: game.playedAt,
        analyzedAt: Date.now(),
        playerColor,
        opponentName,
        openingName,
        eco,
        result: resolveGameResultForPlayer(game.result, playerColor),
        accuracyPercent: acc.accuracyPercent,
        totalMoves: playerMoves.length,
        blunderCount: verifiedMistakes.filter((m) => m.quality === 'blunder').length,
        mistakeCount: verifiedMistakes.filter((m) => m.quality === 'mistake').length,
        categoryCounts,
      });
      analyzedGames.push(summary);
    }

    return { analyzedGames, savedBlunders, skippedCachedCount, cancelled: false };
  } finally {
    runner.terminate();
  }
}
