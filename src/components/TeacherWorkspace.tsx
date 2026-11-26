import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Chess } from 'chess.js';
import type { Key } from 'chessground/types';
import type { DrawShape } from 'chessground/draw';
import { Chessboard } from './Chessboard';
import { EvaluationBar } from './EvaluationBar';
import { OpeningLibrary } from './OpeningLibrary';
import { stockfishService } from '../services/stockfishService';
import { nullMoveThreatService, type OpponentThreat } from '../services/nullMoveService';
import { classicEvalService, type EvalDeltaReason } from '../services/classicEvalService';
import { fetchOpeningStats, type OpeningStatsResponse } from '../services/lichessService';
import { favoritesService } from '../services/favoritesService';
import {
  extractBoardFeatures,
  extractMoveImpact,
  roleToTr,
  type BoardFeatures,
} from '../utils/boardFeatureExtractor';
import {
  findOpeningByMoves,
  getBranchDirectory,
  getPreviewLine,
  OPENING_CATALOG,
  type BookBranch,
  type BranchFilterMode,
  type PreviewMoveStep,
} from '../data/openingsDatabase';
import {
  classifyMove,
  computeAccuracySummary,
  type MoveClassification,
} from '../utils/moveClassifier';
import { convertPvToSan } from '../utils/tacticalSafety';
import { geminiCoachService } from '../services/geminiCoachService';
import { soundManager } from '../utils/sound';
import type { EngineEvaluation } from '../types/chess';
import {
  RotateCcw,
  Undo2,
  RefreshCw,
  Swords,
  Shield,
  Sparkles,
  Compass,
  Bot,
  Microscope,
  Key as KeyIcon,
  ArrowRight,
  GitBranch,
  Play,
  Pause,
  Flame,
  BookOpen,
  Star,
  ChevronDown,
  ChevronUp,
  Target,
  CheckCircle2,
  Repeat,
} from 'lucide-react';

interface MoveRecord {
  san: string;
  beforeFen: string;
  afterFen: string;
  from: Key;
  to: Key;
  mover: 'white' | 'black';
  wasBook: boolean;
  preBestSan?: string;
  preScoreWhiteCp?: number;
  classification?: MoveClassification;
}

interface PreviewState {
  title: string;
  eco?: string;
  isGambit: boolean;
  branchSan?: string;
  snapshotFen: string;
  snapshotRecords: MoveRecord[];
  movesToPlay: PreviewMoveStep[];
  currentStep: number;
  isPlaying: boolean;
}

export const TeacherWorkspace: React.FC = () => {
  const [workspaceTab, setWorkspaceTab] = useState<'coach' | 'library'>('coach');
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => favoritesService.getAll());

  const [game, setGame] = useState<Chess>(() => new Chess());
  const [records, setRecords] = useState<MoveRecord[]>([]);
  const [color, setColor] = useState<'white' | 'black'>('white');
  const [autoBotPlay, setAutoBotPlay] = useState<boolean>(true);
  const [botPausedOnce, setBotPausedOnce] = useState<boolean>(false);
  const [botThinking, setBotThinking] = useState<boolean>(false);
  const [hoveredBranch, setHoveredBranch] = useState<BookBranch | null>(null);

  // Opening Tree Controls & Auto-Play Preview Mode
  const [branchFilter, setBranchFilter] = useState<BranchFilterMode>('main');
  const [showAllBranches, setShowAllBranches] = useState<boolean>(false);
  const [previewState, setPreviewState] = useState<PreviewState | null>(null);

  // Engine, Threat & XAI States
  const [engineEval, setEngineEval] = useState<EngineEvaluation | null>(null);
  const [opponentThreat, setOpponentThreat] = useState<OpponentThreat | null>(null);
  const [boardFeatures, setBoardFeatures] = useState<BoardFeatures | null>(null);
  const [masterStats, setMasterStats] = useState<OpeningStatsResponse | null>(null);

  // DecodeChess Delta Explanations
  const [bestMoveReasons, setBestMoveReasons] = useState<string[]>([]);
  const [lastMoveDeltaReasons, setLastMoveDeltaReasons] = useState<string[]>([]);

  // Gemini Summary State
  const [geminiTip, setGeminiTip] = useState<string | null>(null);
  const [geminiLoading, setGeminiLoading] = useState<boolean>(false);
  const [showKeyInput, setShowKeyInput] = useState<boolean>(false);
  const [keyInput, setKeyInput] = useState<string>(() => geminiCoachService.getApiKey());
  const hasApiKey = geminiCoachService.hasApiKey();

  const historyMoves = useMemo(() => records.map((r) => r.san), [records]);
  const currentTurnColor = game.turn() === 'w' ? 'white' : 'black';
  const isPreviewing = previewState !== null;
  const isPlayerTurn =
    !isPreviewing && (!autoBotPlay || botPausedOnce || currentTurnColor === color);

  const gameRef = useRef(game);
  gameRef.current = game;
  const recordsRef = useRef(records);
  recordsRef.current = records;
  const engineEvalRef = useRef(engineEval);
  engineEvalRef.current = engineEval;
  const preEvalMapRef = useRef<Map<string, { score: number; bestMoveSan?: string }>>(new Map());
  const botTurnHandledRef = useRef<string>('');

  const handleToggleFavorite = useCallback((openingId: string) => {
    setFavoriteIds(favoritesService.toggle(openingId));
  }, []);

  // Unlimited, filterable Visual Opening Tree directory
  const branchDirectory = useMemo(
    () =>
      getBranchDirectory(
        historyMoves,
        game,
        branchFilter,
        branchFilter === 'all' || showAllBranches ? 40 : 4,
        true
      ),
    [historyMoves, game, branchFilter, showAllBranches]
  );

  // All main book branches for bot book play
  const botBookBranches = useMemo(
    () => getBranchDirectory(historyMoves, game, 'main', 6, false).branches,
    [historyMoves, game]
  );

  // 1. Single Move Execution (records pre-move eval, book status & immediate Move Classification)
  const executeMove = useCallback(
    (from: string, to: string, promotion: string = 'q'): boolean => {
      const current = gameRef.current;
      const beforeFen = current.fen();
      const mover: 'white' | 'black' = current.turn() === 'w' ? 'white' : 'black';
      const currentMoves = recordsRef.current.map((r) => r.san);
      const allBookHere = getBranchDirectory(currentMoves, current, 'all', 50, false).branches;

      const next = new Chess(beforeFen);
      let moveObj;
      try {
        moveObj = next.move({ from, to, promotion });
      } catch {
        return false;
      }
      if (!moveObj) return false;

      if (moveObj.captured) soundManager.playCapture();
      else soundManager.playMove();
      if (next.inCheck()) soundManager.playCheck();

      const wasBook = allBookHere.some((b) => b.san === moveObj.san);
      const cachedPre = preEvalMapRef.current.get(beforeFen);
      const prevEval =
        engineEvalRef.current?.fen === beforeFen ? engineEvalRef.current : null;
      const preBestSan = prevEval?.bestMoveSan || cachedPre?.bestMoveSan;
      const preScoreWhiteCp = prevEval?.score ?? cachedPre?.score;

      let initialClassification: MoveClassification | undefined;
      if (wasBook) {
        initialClassification = classifyMove({
          san: moveObj.san,
          mover,
          wasBook: true,
        });
      } else if (preBestSan && moveObj.san === preBestSan) {
        initialClassification = classifyMove({
          san: moveObj.san,
          mover,
          wasBook: false,
          preBestSan,
        });
      }

      const entry: MoveRecord = {
        san: moveObj.san,
        beforeFen,
        afterFen: next.fen(),
        from: from as Key,
        to: to as Key,
        mover,
        wasBook,
        preBestSan,
        preScoreWhiteCp,
        classification: initialClassification,
      };

      setBotPausedOnce(false);
      setShowAllBranches(false);
      setHoveredBranch(null);
      setRecords((prev) => [...prev, entry]);
      setGame(next);
      return true;
    },
    []
  );

  // 1B. Execute a 2-ply sequence atomically (for clickable 2nd-level sub-branches)
  const executeMoveSequence = useCallback(
    (steps: Array<{ from: string; to: string; promotion?: string }>) => {
      if (steps.length === 0) return;
      const sim = new Chess(gameRef.current.fen());
      const builtMoves = [...recordsRef.current.map((r) => r.san)];
      const addedRecords: MoveRecord[] = [];
      let lastWasCapture = false;

      for (const step of steps) {
        const beforeFen = sim.fen();
        const mover: 'white' | 'black' = sim.turn() === 'w' ? 'white' : 'black';
        let mv;
        try {
          mv = sim.move({ from: step.from, to: step.to, promotion: step.promotion || 'q' });
        } catch {
          break;
        }
        if (!mv) break;
        lastWasCapture = Boolean(mv.captured);
        builtMoves.push(mv.san);

        addedRecords.push({
          san: mv.san,
          beforeFen,
          afterFen: sim.fen(),
          from: mv.from as Key,
          to: mv.to as Key,
          mover,
          wasBook: true,
          classification: classifyMove({ san: mv.san, mover, wasBook: true }),
        });
      }

      if (addedRecords.length === 0) return;
      if (lastWasCapture) soundManager.playCapture();
      else soundManager.playMove();
      if (sim.inCheck()) soundManager.playCheck();

      botTurnHandledRef.current = '';
      setBotPausedOnce(false);
      setShowAllBranches(false);
      setHoveredBranch(null);
      setRecords((prev) => [...prev, ...addedRecords]);
      setGame(sim);
    },
    []
  );

  // 1C. Load any opening from the 3,820 Library straight into Live Coach
  const handleStudyOpening = useCallback((moves: string[]) => {
    stockfishService.stop();
    nullMoveThreatService.stop();
    setPreviewState(null);
    setHoveredBranch(null);
    setBotThinking(false);
    botTurnHandledRef.current = '';

    const sim = new Chess();
    const builtRecords: MoveRecord[] = [];
    for (const san of moves) {
      const beforeFen = sim.fen();
      const mover: 'white' | 'black' = sim.turn() === 'w' ? 'white' : 'black';
      try {
        const mv = sim.move(san);
        if (!mv) break;
        builtRecords.push({
          san: mv.san,
          beforeFen,
          afterFen: sim.fen(),
          from: mv.from as Key,
          to: mv.to as Key,
          mover,
          wasBook: true,
          classification: classifyMove({ san: mv.san, mover, wasBook: true }),
        });
      } catch {
        break;
      }
    }

    setRecords(builtRecords);
    setGame(sim);
    setBotPausedOnce(true);
    setBranchFilter('main');
    setShowAllBranches(false);
    setWorkspaceTab('coach');
    soundManager.playMove();
  }, []);

  // 1D. Auto-Play Preview Mode ("Açılışın Devamını İzle" <-> "İlk Haline Dön")
  const startPreview = useCallback(
    (branch?: BookBranch) => {
      const baseRecords = previewState ? previewState.snapshotRecords : recordsRef.current;
      const baseFen = previewState ? previewState.snapshotFen : gameRef.current.fen();
      const baseMoves = baseRecords.map((r) => r.san);

      const preferGambit = branchFilter === 'gambit' || Boolean(branch?.isGambit);
      const preview = getPreviewLine(baseMoves, branch?.san, 10, preferGambit);
      if (preview.movesToPlay.length === 0) return;

      stockfishService.stop();
      nullMoveThreatService.stop();
      setBotThinking(false);
      setHoveredBranch(null);
      setOpponentThreat(null);

      // Reset board to exact snapshot before stepping forward
      setRecords(baseRecords);
      setGame(new Chess(baseFen));

      setPreviewState({
        title: preview.finalOpening?.name || branch?.leadsTo || 'Açılış Önizlemesi',
        eco: preview.finalOpening?.eco || branch?.eco,
        isGambit: preview.isGambit,
        branchSan: branch?.san,
        snapshotFen: baseFen,
        snapshotRecords: baseRecords,
        movesToPlay: preview.movesToPlay,
        currentStep: 0,
        isPlaying: true,
      });
    },
    [previewState, branchFilter]
  );

  const restoreFromPreview = useCallback(() => {
    if (!previewState) return;
    setRecords(previewState.snapshotRecords);
    setGame(new Chess(previewState.snapshotFen));
    setPreviewState(null);
    setHoveredBranch(null);
    setBotPausedOnce(true);
    botTurnHandledRef.current = '';
    soundManager.playMove();
  }, [previewState]);

  const commitPreviewPosition = useCallback(() => {
    if (!previewState) return;
    setPreviewState(null);
    setHoveredBranch(null);
    setBotPausedOnce(true);
    botTurnHandledRef.current = '';
  }, [previewState]);

  const replayPreview = useCallback(() => {
    if (!previewState) return;
    setRecords(previewState.snapshotRecords);
    setGame(new Chess(previewState.snapshotFen));
    setPreviewState((prev) => (prev ? { ...prev, currentStep: 0, isPlaying: true } : null));
  }, [previewState]);

  // Step through Auto-Play Preview moves smoothly
  useEffect(() => {
    if (workspaceTab !== 'coach' || !previewState || !previewState.isPlaying) return;
    if (previewState.currentStep >= previewState.movesToPlay.length) {
      setPreviewState((prev) => (prev ? { ...prev, isPlaying: false } : null));
      return;
    }

    const delayMs = previewState.currentStep === 0 ? 220 : 650;
    const step = previewState.movesToPlay[previewState.currentStep];

    const timer = window.setTimeout(() => {
      const current = gameRef.current;
      const beforeFen = current.fen();
      const mover: 'white' | 'black' = current.turn() === 'w' ? 'white' : 'black';
      const next = new Chess(beforeFen);
      let mv;
      try {
        mv = next.move({ from: step.from, to: step.to, promotion: step.promotion || 'q' });
      } catch {
        setPreviewState((prev) => (prev ? { ...prev, isPlaying: false } : null));
        return;
      }
      if (!mv) {
        setPreviewState((prev) => (prev ? { ...prev, isPlaying: false } : null));
        return;
      }

      if (mv.captured) soundManager.playCapture();
      else soundManager.playMove();
      if (next.inCheck()) soundManager.playCheck();

      const rec: MoveRecord = {
        san: mv.san,
        beforeFen,
        afterFen: next.fen(),
        from: mv.from as Key,
        to: mv.to as Key,
        mover,
        wasBook: true,
        classification: classifyMove({ san: mv.san, mover, wasBook: true }),
      };

      setRecords((prev) => [...prev, rec]);
      setGame(next);
      setPreviewState((prev) => {
        if (!prev) return null;
        const nextStep = prev.currentStep + 1;
        return {
          ...prev,
          currentStep: nextStep,
          isPlaying: nextStep < prev.movesToPlay.length,
        };
      });
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [workspaceTab, previewState]);

  // 2. Fetch Lichess Master Explorer stats (gracefully cached + offline fallback)
  useEffect(() => {
    if (workspaceTab !== 'coach' || isPreviewing) return;
    let active = true;
    fetchOpeningStats(game.fen()).then((stats) => {
      if (active) setMasterStats(stats);
    });
    return () => {
      active = false;
    };
  }, [game.fen(), workspaceTab, isPreviewing]);

  // 3. Unified Engine Evaluation, Null-Move Threat & Book+Engine Bot Play
  useEffect(() => {
    if (workspaceTab !== 'coach' || isPreviewing) {
      stockfishService.stop();
      nullMoveThreatService.stop();
      setBotThinking(false);
      return;
    }

    const fen = game.fen();
    const isBotTurn = autoBotPlay && !botPausedOnce && currentTurnColor !== color;

    // A: Bitboard features
    setBoardFeatures(extractBoardFeatures(fen, color));

    // B: Stop playing bot if game over
    if (game.isGameOver()) {
      setBotThinking(false);
      setOpponentThreat(null);
      return;
    }

    // C: If Bot's turn in Practice mode
    if (isBotTurn) {
      setOpponentThreat(null);
      setBotThinking(true);
      const alreadyHandled = botTurnHandledRef.current === fen;

      // Prefer Opening Book moves while in theory!
      if (botBookBranches.length > 0 && !alreadyHandled) {
        botTurnHandledRef.current = fen;
        const topPool = botBookBranches.slice(0, 3);
        const totalW = topPool.reduce((acc, b) => acc + Math.max(1, b.weight), 0);
        let r = Math.random() * totalW;
        let chosen = topPool[0];
        for (const cand of topPool) {
          r -= Math.max(1, cand.weight);
          if (r <= 0) {
            chosen = cand;
            break;
          }
        }

        const timer = window.setTimeout(() => {
          if (gameRef.current.fen() !== fen) return;
          setBotThinking(false);
          executeMove(chosen.from, chosen.to, 'q');
        }, 450);

        return () => window.clearTimeout(timer);
      }

      // Out of Book -> Stockfish Engine Move (also scores the human move that led to `fen`!)
      stockfishService.evaluatePosition(fen, 10, (ev) => {
        setEngineEval(ev);
        if (!alreadyHandled && ev.bestMove && ev.bestMove.length >= 4) {
          botTurnHandledRef.current = fen;
          const uci = ev.bestMove;
          setTimeout(() => {
            if (gameRef.current.fen() !== fen) return;
            setBotThinking(false);
            executeMove(uci.slice(0, 2), uci.slice(2, 4), uci[4] || 'q');
          }, 400);
        }
      });

      return () => {
        stockfishService.stop();
      };
    }

    // D: Player / Explorer Analysis Turn
    setBotThinking(false);
    stockfishService.evaluatePosition(fen, 12, (ev) => {
      setEngineEval(ev);
    });

    nullMoveThreatService.detectThreat(fen, engineEvalRef.current?.score).then((threat) => {
      if (gameRef.current.fen() === fen) {
        setOpponentThreat(threat);
      }
    });

    return () => {
      stockfishService.stop();
      nullMoveThreatService.stop();
    };
  }, [
    game,
    color,
    currentTurnColor,
    autoBotPlay,
    botPausedOnce,
    botBookBranches,
    executeMove,
    workspaceTab,
    isPreviewing,
  ]);

  // 3B. Cache FEN evaluations & classify non-book moves accurately once engine evaluates afterFen
  useEffect(() => {
    if (!engineEval?.fen) return;
    if (engineEval.depth >= 6 || engineEval.isMate) {
      preEvalMapRef.current.set(engineEval.fen, {
        score: engineEval.score,
        bestMoveSan: engineEval.bestMoveSan,
      });
    }

    if (isPreviewing) return;
    if (engineEval.depth < 8 && !engineEval.isMate) return;

    setRecords((prev) => {
      let idx = -1;
      for (let i = prev.length - 1; i >= 0; i--) {
        if (prev[i].afterFen === engineEval.fen) {
          idx = i;
          break;
        }
      }
      if (idx === -1) return prev;
      const rec = prev[idx];
      if (rec.wasBook) return prev;

      const updatedCls = classifyMove({
        san: rec.san,
        mover: rec.mover,
        wasBook: false,
        preBestSan: rec.preBestSan,
        preScoreWhiteCp: rec.preScoreWhiteCp,
        postScoreWhiteCp: engineEval.score,
        postIsMate: engineEval.isMate,
        postMateIn: engineEval.mateIn,
      });

      if (
        rec.classification &&
        rec.classification.quality === updatedCls.quality &&
        rec.classification.cpLoss === updatedCls.cpLoss
      ) {
        return prev;
      }

      const next = [...prev];
      next[idx] = { ...rec, classification: updatedCls };
      return next;
    });
  }, [engineEval, isPreviewing]);

  // 4. Compute SAN + PV SAN for Engine Best Move
  const bestMoveSan = useMemo(() => {
    if (engineEval?.bestMoveSan) return engineEval.bestMoveSan;
    if (!engineEval?.bestMove || engineEval.bestMove.length < 4) return null;
    try {
      const c = new Chess(game.fen());
      const m = c.move({
        from: engineEval.bestMove.slice(0, 2),
        to: engineEval.bestMove.slice(2, 4),
        promotion: engineEval.bestMove[4] || undefined,
      });
      return m?.san || engineEval.bestMove;
    } catch {
      return engineEval.bestMove;
    }
  }, [engineEval?.bestMoveSan, engineEval?.bestMove, game]);

  const bestPvSan = useMemo(() => {
    if (!engineEval?.pv || engineEval.pv.length === 0) return [];
    return convertPvToSan(game.fen(), engineEval.pv.slice(0, 5));
  }, [engineEval?.pv, game]);

  // 5. DecodeChess Delta Analysis for Recommended Best Move
  useEffect(() => {
    if (workspaceTab !== 'coach' || isPreviewing) return;
    const fen = game.fen();
    const uci = engineEval?.bestMove;
    if (!uci || uci.length < 4 || !bestMoveSan) {
      setBestMoveReasons([]);
      return;
    }

    let active = true;
    try {
      const sim = new Chess(fen);
      const m = sim.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci[4] || undefined,
      });
      if (!m) {
        setBestMoveReasons([]);
        return;
      }
      const afterFen = sim.fen();
      const geometric = extractMoveImpact(fen, afterFen, bestMoveSan, currentTurnColor);
      setBestMoveReasons(geometric);

      classicEvalService
        .getEvalDelta(fen, afterFen, currentTurnColor)
        .then((evalDeltas: EvalDeltaReason[]) => {
          if (!active || gameRef.current.fen() !== fen) return;
          const evalNotes = evalDeltas.map((d) => `📊 ${d.detail}`);
          setBestMoveReasons([...geometric, ...evalNotes].slice(0, 5));
        });
    } catch {
      setBestMoveReasons([]);
    }

    return () => {
      active = false;
    };
  }, [game.fen(), engineEval?.bestMove, bestMoveSan, currentTurnColor, workspaceTab, isPreviewing]);

  // 6. Last Played Move Review Delta
  const lastRecord = records.length > 0 ? records[records.length - 1] : null;
  const lastRecordFenKey = lastRecord?.afterFen;

  useEffect(() => {
    if (workspaceTab !== 'coach' || isPreviewing || !lastRecord) {
      setLastMoveDeltaReasons([]);
      return;
    }
    let active = true;
    const geometric = extractMoveImpact(
      lastRecord.beforeFen,
      lastRecord.afterFen,
      lastRecord.san,
      lastRecord.mover
    );
    setLastMoveDeltaReasons(geometric);

    classicEvalService
      .getEvalDelta(lastRecord.beforeFen, lastRecord.afterFen, lastRecord.mover)
      .then((deltas) => {
        if (!active) return;
        const evalNotes = deltas.map((d) => `📊 ${d.detail}`);
        setLastMoveDeltaReasons([...geometric, ...evalNotes].slice(0, 4));
      });

    return () => {
      active = false;
    };
  }, [lastRecordFenKey, workspaceTab, isPreviewing]);

  // Compute live Chess.com accuracy summary (for user moves in Bot mode, or all moves in Free mode)
  const accuracySummary = useMemo(() => {
    const targetRecords = autoBotPlay
      ? records.filter((r) => r.mover === color)
      : records;
    return computeAccuracySummary(targetRecords.map((r) => r.classification));
  }, [records, autoBotPlay, color]);

  // 7. Optional Gemini Short Synthesis (debounced & settled player turn)
  useEffect(() => {
    if (
      workspaceTab !== 'coach' ||
      isPreviewing ||
      !hasApiKey ||
      !isPlayerTurn ||
      botThinking ||
      game.isGameOver() ||
      !bestMoveSan
    ) {
      if (game.isGameOver()) setGeminiTip(null);
      setGeminiLoading(false);
      return;
    }

    let isSubscribed = true;
    const fenSnapshot = game.fen();
    const timer = window.setTimeout(() => {
      if (!isSubscribed || gameRef.current.fen() !== fenSnapshot) return;
      const opening = findOpeningByMoves(historyMoves);
      setGeminiLoading(true);

      geminiCoachService
        .analyzePosition({
          fen: fenSnapshot,
          moveHistory: historyMoves,
          lastMoveSan: lastRecord?.san,
          playerColor: color,
          level: 'intermediate',
          openingName: opening?.name,
          eco: opening?.eco,
          stockfishEval: engineEval
            ? {
                score: engineEval.score,
                bestMoveSan: bestMoveSan || undefined,
                pvSans: bestPvSan,
              }
            : undefined,
          immediateThreat: opponentThreat?.description,
          tacticalFeatures: [...(boardFeatures?.tacticalBulletPoints || []), ...bestMoveReasons],
        })
        .then((res) => {
          if (!isSubscribed) return;
          if (res?.coachTip) setGeminiTip(res.coachTip);
          setGeminiLoading(false);
        })
        .catch(() => {
          if (isSubscribed) setGeminiLoading(false);
        });
    }, 700);

    return () => {
      isSubscribed = false;
      window.clearTimeout(timer);
    };
  }, [
    game.fen(),
    workspaceTab,
    isPreviewing,
    hasApiKey,
    isPlayerTurn,
    botThinking,
    color,
    bestMoveSan,
    opponentThreat?.description,
  ]);

  // 8. Board Arrows: Hover Branch (Blue), Severe Threat (Red), Best Move (Green)
  const boardArrows = useMemo<[string, string, string?][]>(() => {
    if (isPreviewing) return [];
    const arrows: [string, string, string?][] = [];
    const validSq = (sq?: string) => Boolean(sq && /^[a-h][1-8]$/.test(sq));

    if (hoveredBranch && validSq(hoveredBranch.from) && validSq(hoveredBranch.to)) {
      arrows.push([hoveredBranch.from, hoveredBranch.to, 'blue']);
      return arrows;
    }

    if (
      opponentThreat?.isSevereThreat &&
      validSq(opponentThreat.from) &&
      validSq(opponentThreat.to)
    ) {
      arrows.push([opponentThreat.from, opponentThreat.to, 'red']);
    }

    if (isPlayerTurn && engineEval?.bestMove && engineEval.bestMove.length >= 4) {
      const from = engineEval.bestMove.slice(0, 2);
      const to = engineEval.bestMove.slice(2, 4);
      if (validSq(from) && validSq(to) && !arrows.some(([f, t]) => f === from && t === to)) {
        arrows.push([from, to, 'green']);
      }
    }

    return arrows;
  }, [isPreviewing, hoveredBranch, opponentThreat, engineEval?.bestMove, isPlayerTurn]);

  // 9. Board Square Highlights (Pins = Yellow, Hanging = Red)
  const boardShapes = useMemo<DrawShape[]>(() => {
    if (isPreviewing || !boardFeatures) return [];
    const shapes: DrawShape[] = [];
    for (const p of boardFeatures.friendlyPins) {
      shapes.push({ orig: p.square as Key, brush: 'yellow' });
    }
    for (const h of boardFeatures.friendlyHanging) {
      shapes.push({ orig: h.square as Key, brush: 'red' });
    }
    return shapes;
  }, [isPreviewing, boardFeatures]);

  const legalDests = useMemo(() => {
    const dests = new Map<Key, Key[]>();
    if (!isPlayerTurn || botThinking || game.isGameOver()) return dests;
    game.moves({ verbose: true }).forEach((m) => {
      const from = m.from as Key;
      const to = m.to as Key;
      if (!dests.has(from)) dests.set(from, []);
      dests.get(from)!.push(to);
    });
    return dests;
  }, [game, isPlayerTurn, botThinking]);

  const lastMoveSquares = useMemo<[Key, Key] | undefined>(() => {
    if (!lastRecord) return undefined;
    return [lastRecord.from, lastRecord.to];
  }, [lastRecord]);

  // Jump to any move in history to explore alternate opening lines
  const handleJumpToMove = (idx: number) => {
    if (isPreviewing || idx < 0 || idx >= records.length) return;
    setBotPausedOnce(true);
    botTurnHandledRef.current = '';
    const sliced = records.slice(0, idx + 1);
    setRecords(sliced);
    setGame(new Chess(sliced[sliced.length - 1].afterFen));
  };

  const handleUndo = () => {
    if (isPreviewing) {
      restoreFromPreview();
      return;
    }
    if (records.length === 0) return;
    setBotPausedOnce(true);
    botTurnHandledRef.current = '';
    const sliced = records.slice(0, -1);
    setRecords(sliced);
    setGame(sliced.length > 0 ? new Chess(sliced[sliced.length - 1].afterFen) : new Chess());
  };

  const handleReset = () => {
    setPreviewState(null);
    setBotPausedOnce(false);
    setShowAllBranches(false);
    botTurnHandledRef.current = '';
    setRecords([]);
    setGame(new Chess());
  };

  const openingInfo = findOpeningByMoves(historyMoves);

  // Merge Lichess GM statistics into book branches if available
  const enrichedBranches = useMemo(() => {
    return branchDirectory.branches.map((branch) => {
      const stat = masterStats?.moves?.find((m) => m.san === branch.san);
      return {
        ...branch,
        stat,
      };
    });
  }, [branchDirectory.branches, masterStats]);

  const lastMoveClassification = lastRecord?.classification;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6 text-slate-100">
      {/* ======================================================== */}
      {/* ÜST ALT-SEKME ÇUBUĞU: CANLI KOÇ & AĞAÇ | KÜTÜPHANE       */}
      {/* ======================================================== */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/80 p-2.5 backdrop-blur-sm">
        <div className="flex items-center gap-2.5 px-2">
          <Compass className="h-5 w-5 text-amber-400" />
          <div>
            <h2 className="text-sm font-black text-white leading-tight">Açılış Okulu & Canlı Koç</h2>
            <p className="text-[11px] text-slate-400">
              Sınırsız açılış ağacı, otomatik önizleme, hamle puanlama ve {OPENING_CATALOG.length.toLocaleString('tr-TR')} açılış/gambit kütüphanesi
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950/80 p-1">
          <button
            type="button"
            onClick={() => setWorkspaceTab('coach')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
              workspaceTab === 'coach'
                ? 'border border-amber-500/40 bg-amber-500/20 text-amber-300 shadow-sm'
                : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
            }`}
          >
            <Target className="h-3.5 w-3.5 text-amber-400" />
            <span>Canlı Koç & Ağaç</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (previewState) restoreFromPreview();
              setWorkspaceTab('library');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
              workspaceTab === 'library'
                ? 'border border-cyan-500/40 bg-cyan-500/20 text-cyan-200 shadow-sm'
                : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5 text-cyan-400" />
            <span>Kütüphane ({OPENING_CATALOG.length.toLocaleString('tr-TR')})</span>
            {favoriteIds.length > 0 && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.2 text-[10px] text-amber-300">
                <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
                {favoriteIds.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* ======================================================== */}
      {/* KÜTÜPHANE SEKMESİ (3.820 AÇILIŞ & GAMBİT + GÜNÜN SEÇİMİ) */}
      {/* ======================================================== */}
      {workspaceTab === 'library' ? (
        <OpeningLibrary
          onStudyOpening={handleStudyOpening}
          favoriteIds={favoriteIds}
          onToggleFavorite={handleToggleFavorite}
        />
      ) : (
        /* ======================================================== */
        /* CANLI KOÇ & GÖRSEL AÇILIŞ AĞACI SEKMESİ                  */
        /* ======================================================== */
        <div className="flex w-full flex-col lg:flex-row gap-6">
          {/* SOL SÜTUN: TAHTA + ÖNİZLEME BARI + PUAN ŞERİDİ + KONTROLLER + RADAR + HAMLELER */}
          <div className="w-full lg:w-[540px] flex flex-col gap-3.5 shrink-0">
            {/* Önizleme Modu Aktif Şeridi (Tahtanın Üstünde) */}
            {previewState && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/50 bg-cyan-950/40 px-3.5 py-2.5 shadow-lg">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="flex h-2.5 w-2.5 rounded-full bg-cyan-400 animate-pulse shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-cyan-200 truncate">
                      🎬 Önizleme: {previewState.title}
                    </div>
                    <div className="text-[10px] text-cyan-300/80 font-mono">
                      Adım {previewState.currentStep} / {previewState.movesToPlay.length}
                      {previewState.isPlaying ? ' • Otomatik oynatılıyor...' : ' • Önizleme tamamlandı'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={restoreFromPreview}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-black text-slate-950 hover:bg-amber-400 transition shrink-0"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  <span>İlk Haline Dön</span>
                </button>
              </div>
            )}

            {/* Tahta ve Stockfish Eval Çubuğu */}
            <div className="flex gap-3 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-2xl">
              <div className="h-[430px] flex items-center">
                <EvaluationBar evaluation={engineEval} orientation={color} />
              </div>
              <div className="w-[430px] max-w-full aspect-square">
                <Chessboard
                  fen={game.fen()}
                  orientation={color}
                  interactive={isPlayerTurn && !botThinking}
                  turnColor={currentTurnColor}
                  dests={legalDests}
                  onMove={(orig, dest) => executeMove(orig, dest, 'q')}
                  arrows={boardArrows}
                  customShapes={boardShapes}
                  lastMove={lastMoveSquares}
                  check={game.inCheck()}
                />
              </div>
            </div>

            {/* ⭐ Canlı Hamle Puan Şeridi (Chess.com Tarzı) */}
            {!isPreviewing && lastRecord && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/85 px-3.5 py-2.5 shadow-md">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {lastMoveClassification ? (
                    <>
                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-black shrink-0 ${lastMoveClassification.badgeClass}`}
                      >
                        <span>{lastMoveClassification.symbol}</span>
                        <span>{lastMoveClassification.label}</span>
                      </span>
                      <span className="font-mono text-xs font-bold text-white shrink-0">
                        {Math.ceil(records.length / 2)}.
                        {lastRecord.mover === 'black' ? '..' : ''} {lastRecord.san}
                      </span>
                      <span className="text-[11px] text-slate-300 truncate">
                        {lastMoveClassification.cpLoss > 0
                          ? `(-${(lastMoveClassification.cpLoss / 100).toFixed(1)} piyon)`
                          : ''}
                        {lastMoveClassification.quality !== 'book' &&
                        lastMoveClassification.quality !== 'best' &&
                        lastRecord.preBestSan
                          ? ` • En iyisi: ${lastRecord.preBestSan}`
                          : ''}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-slate-400">
                      <span className="font-mono font-bold text-slate-200">{lastRecord.san}</span> puanlanıyor...
                    </span>
                  )}
                </div>

                {accuracySummary.totalRated > 0 && (
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-bold text-emerald-300 shrink-0">
                    <span>Doğruluk:</span>
                    <span className="font-mono text-xs font-black">%{accuracySummary.accuracyPercent}</span>
                  </div>
                )}
              </div>
            )}

            {/* Tahta Kontrol Butonları */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/70 p-2.5 text-xs">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 font-semibold text-slate-200 hover:bg-slate-700 transition"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Yeni</span>
                </button>
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={records.length === 0 && !isPreviewing}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 font-semibold text-slate-200 hover:bg-slate-700 transition disabled:opacity-40"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  <span>{isPreviewing ? 'İlk Haline Dön' : 'Geri Al'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setColor((c) => (c === 'white' ? 'black' : 'white'))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 font-semibold text-slate-200 hover:bg-slate-700 transition"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{color === 'white' ? 'Beyaz' : 'Siyah'}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  setBotPausedOnce(false);
                  setAutoBotPlay((prev) => !prev);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-semibold transition ${
                  autoBotPlay
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                }`}
              >
                {autoBotPlay ? <Bot className="h-3.5 w-3.5" /> : <Microscope className="h-3.5 w-3.5" />}
                <span>{autoBotPlay ? 'Kitap+Motor Bot' : 'Serbest İnceleme'}</span>
              </button>
            </div>

            {/* ⚡ Tahta Taktik Radarı */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs font-bold text-slate-300">
                <span className="flex items-center gap-1.5">
                  <Swords className="h-3.5 w-3.5 text-amber-400" />
                  <span>Tahta Taktik Radarı</span>
                </span>
                <span className="text-[11px] text-slate-500 font-normal">
                  {isPreviewing
                    ? 'Önizleme Modu'
                    : botThinking
                    ? 'Rakip düşünüyor...'
                    : 'Bitboard & Ray-Tracing'}
                </span>
              </div>

              {boardFeatures && boardFeatures.tacticalBulletPoints.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {boardFeatures.friendlyHanging.map((h) => (
                    <span
                      key={`fh-${h.square}`}
                      className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold text-rose-300"
                    >
                      ⚠️ {h.square}: {roleToTr(h.pieceRole)} boşta
                    </span>
                  ))}
                  {boardFeatures.friendlyPins.map((p) => (
                    <span
                      key={`fp-${p.square}`}
                      className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-300"
                    >
                      🔒 {p.square}: {roleToTr(p.pieceRole)} açmazda
                    </span>
                  ))}
                  {boardFeatures.opponentHanging.map((oh) => (
                    <span
                      key={`oh-${oh.square}`}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300"
                    >
                      🎯 {oh.square}: Rakip {roleToTr(oh.pieceRole)} korumasız
                    </span>
                  ))}
                  {boardFeatures.activeForks.map((f) => (
                    <span
                      key={`fk-${f.attackerSquare}`}
                      className="inline-flex items-center gap-1 rounded-md border border-purple-500/40 bg-purple-500/10 px-2 py-0.5 text-[11px] font-semibold text-purple-300"
                    >
                      ⚔️ {f.attackerSquare}: Çatal
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">Tahtada açık taktik zaaf yok; taşlar korunaklı.</p>
              )}
            </div>

            {/* 📜 Tıklanabilir Hamle Geçmişi (PGN + Puan Sembolleri + Doğruluk Özeti) */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-slate-300">
                <span>Hamle Geçmişi</span>
                {accuracySummary.totalRated > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                    {accuracySummary.counts.book > 0 && (
                      <span className="text-cyan-300">📖{accuracySummary.counts.book}</span>
                    )}
                    {accuracySummary.counts.best > 0 && (
                      <span className="text-emerald-300">⭐{accuracySummary.counts.best}</span>
                    )}
                    {accuracySummary.counts.good > 0 && (
                      <span className="text-teal-300">✅{accuracySummary.counts.good}</span>
                    )}
                    {accuracySummary.counts.inaccuracy > 0 && (
                      <span className="text-amber-300">?! {accuracySummary.counts.inaccuracy}</span>
                    )}
                    {accuracySummary.counts.mistake > 0 && (
                      <span className="text-orange-400">? {accuracySummary.counts.mistake}</span>
                    )}
                    {accuracySummary.counts.blunder > 0 && (
                      <span className="text-rose-400">?? {accuracySummary.counts.blunder}</span>
                    )}
                  </div>
                ) : records.length > 0 ? (
                  <span className="text-[10px] font-normal text-slate-500">
                    Dallanmak için hamleye tıkla
                  </span>
                ) : null}
              </div>

              <div className="max-h-32 overflow-y-auto font-mono text-xs text-slate-300 flex flex-wrap gap-x-1.5 gap-y-1">
                {records.length === 0 ? (
                  <span className="text-slate-500 text-[11px]">
                    Başlangıç konumu — bir hamle yapın, sağdan açılış dalı seçin veya Kütüphane'den açılış yükleyin.
                  </span>
                ) : (
                  records.map((rec, idx) => {
                    const moveNum = Math.floor(idx / 2) + 1;
                    const isWhite = idx % 2 === 0;
                    const isLast = idx === records.length - 1;
                    const cls = rec.classification;
                    return (
                      <button
                        key={`${idx}-${rec.san}`}
                        type="button"
                        disabled={isPreviewing}
                        onClick={() => handleJumpToMove(idx)}
                        title={cls?.summary || rec.san}
                        className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 transition hover:bg-slate-800 disabled:cursor-default ${
                          isLast ? 'bg-amber-500/15 font-bold text-amber-200' : 'text-slate-200'
                        }`}
                      >
                        {isWhite && <span className="text-slate-500 mr-0.5">{moveNum}.</span>}
                        <span>{rec.san}</span>
                        {cls && (
                          <span className={`text-[10px] font-bold ${cls.textClass}`}>
                            {cls.symbol}
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* ======================================================== */}
          {/* SAĞ SÜTUN: SINIRSIZ AÇILIŞ AĞACI + ÖNİZLEME + DECODE XAI */}
          {/* ======================================================== */}
          <div className="flex-1 flex flex-col gap-4">
            {/* 1. 🏛️ Açılış Bilgisi + Son Hamle Karnesi + Sınırsız Görsel Açılış Ağacı */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-xs font-bold text-amber-300">
                  <Compass className="h-3.5 w-3.5 text-amber-400" />
                  <span>{openingInfo?.eco || 'A00'} • {openingInfo?.name || 'Başlangıç Konumu'}</span>
                </span>

                <button
                  type="button"
                  onClick={() => setShowKeyInput((p) => !p)}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200 transition"
                >
                  <KeyIcon className="h-3 w-3" />
                  <span>{hasApiKey ? 'Gemini: Aktif' : 'API Anahtarı'}</span>
                </button>
              </div>

              {showKeyInput && (
                <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950 p-2 text-xs">
                  <input
                    type="password"
                    placeholder="Gemini API Anahtarı..."
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    className="flex-1 bg-transparent px-2 text-slate-100 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      geminiCoachService.setApiKey(keyInput);
                      setShowKeyInput(false);
                    }}
                    className="rounded-lg bg-amber-500 px-3 py-1 font-bold text-slate-950"
                  >
                    Kaydet
                  </button>
                </div>
              )}

              {/* Son Oynanan Hamlenin Karnesi (Birleşik Chess.com Puanlama + DecodeChess Delta) */}
              {!isPreviewing && lastRecord && lastMoveClassification && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${lastMoveClassification.badgeClass}`}
                    >
                      <span>{lastMoveClassification.symbol}</span>
                      <span>{lastMoveClassification.label}</span>
                    </span>
                    <span className="text-xs font-medium text-slate-200">
                      {lastMoveClassification.summary}
                    </span>
                  </div>
                  {lastMoveDeltaReasons.length > 0 && (
                    <ul className="space-y-0.5 pl-1">
                      {lastMoveDeltaReasons.map((r, i) => (
                        <li key={i} className="text-[11px] text-slate-300">
                          {r}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* 🎬 ÖNİZLEME MODU KONTROL KARTI (Açılışın Devamını İzle Aktifken) */}
              {previewState ? (
                <div className="rounded-xl border border-cyan-500/40 bg-cyan-950/25 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-black text-cyan-200">
                          🎬 Açılış Devam Önizlemesi
                        </span>
                        {previewState.eco && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                            {previewState.eco}
                          </span>
                        )}
                        {previewState.isGambit && (
                          <span className="rounded bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                            🔥 Gambit
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-bold text-white">{previewState.title}</p>
                    </div>
                    <span className="font-mono text-xs text-cyan-300 bg-slate-950/70 px-2 py-1 rounded-lg border border-cyan-500/30">
                      {previewState.currentStep} / {previewState.movesToPlay.length} hamle
                    </span>
                  </div>

                  {/* İlerleme Çubuğu */}
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-300"
                      style={{
                        width: `${Math.round(
                          (previewState.currentStep / Math.max(1, previewState.movesToPlay.length)) * 100
                        )}%`,
                      }}
                    />
                  </div>

                  {/* Önizleme Hamle Dizisi */}
                  <div className="flex flex-wrap gap-1 font-mono text-xs">
                    {previewState.movesToPlay.map((step, i) => {
                      const played = i < previewState.currentStep;
                      const current = i === previewState.currentStep - 1;
                      return (
                        <span
                          key={`${i}-${step.san}`}
                          className={`rounded px-1.5 py-0.5 ${
                            current
                              ? 'bg-cyan-500/30 text-cyan-100 font-bold border border-cyan-400/50'
                              : played
                              ? 'bg-slate-800 text-slate-200'
                              : 'bg-slate-900/70 text-slate-500'
                          }`}
                        >
                          {step.san}
                        </span>
                      );
                    })}
                  </div>

                  {/* Önizleme Aksiyon Butonları */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={restoreFromPreview}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-black text-slate-950 hover:bg-amber-400 transition"
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                      <span>İlk Haline Dön</span>
                    </button>

                    {previewState.currentStep < previewState.movesToPlay.length ? (
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewState((prev) =>
                            prev ? { ...prev, isPlaying: !prev.isPlaying } : null
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 transition"
                      >
                        {previewState.isPlaying ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        <span>{previewState.isPlaying ? 'Duraklat' : 'Devam Oynat'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={replayPreview}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 transition"
                      >
                        <Repeat className="h-3.5 w-3.5" />
                        <span>Tekrar İzle</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={commitPreviewPosition}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 transition"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Buradan Devam Et</span>
                    </button>
                  </div>
                </div>
              ) : (
                /* 🌳 GÖRSEL AÇILIŞ AĞACI (SINIRSIZ + FİLTRELENEBİLİR + 2. SEVİYE TIKLANABİLİR) */
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-slate-300">
                    <span className="flex items-center gap-1.5">
                      <GitBranch className="h-3.5 w-3.5 text-cyan-400" />
                      <span>
                        {branchDirectory.totalCount > 0
                          ? `Görsel Açılış Ağacı (${branchDirectory.totalCount} Dal)`
                          : 'Açılış Kitabı Dışına Çıkıldı'}
                      </span>
                    </span>
                    {masterStats?.totalGames ? (
                      <span className="text-[10px] font-normal text-slate-500">
                        {masterStats.totalGames.toLocaleString('tr-TR')} Usta Maçı
                      </span>
                    ) : null}
                  </div>

                  {/* Filtre Sekmeleri: Ana Hat | Gambitler | Tümü */}
                  {branchDirectory.totalCount > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/70 p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            setBranchFilter('main');
                            setShowAllBranches(false);
                          }}
                          className={`rounded-md px-2.5 py-1 font-bold transition ${
                            branchFilter === 'main'
                              ? 'bg-cyan-500/20 text-cyan-200'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          ⭐ Ana Hat
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setBranchFilter('gambit');
                            setShowAllBranches(false);
                          }}
                          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-bold transition ${
                            branchFilter === 'gambit'
                              ? 'bg-rose-500/20 text-rose-200'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          <Flame className="h-3 w-3 text-rose-400" />
                          <span>Gambitler ({branchDirectory.gambitCount})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setBranchFilter('all')}
                          className={`rounded-md px-2.5 py-1 font-bold transition ${
                            branchFilter === 'all'
                              ? 'bg-amber-500/20 text-amber-200'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          🌐 Tümü ({branchDirectory.totalCount})
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => startPreview()}
                        className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 transition"
                        title="Bu konumdan ana devam yolunu tahta üzerinde otomatik izle"
                      >
                        <Play className="h-3 w-3 text-cyan-300" />
                        <span>Devamını İzle</span>
                      </button>
                    </div>
                  )}

                  {enrichedBranches.length > 0 ? (
                    <div className="pt-0.5">
                      {/* Ağacın Kök Düğümü */}
                      <div className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-950/30 px-2.5 py-1 text-[11px] font-bold text-cyan-200">
                        <span className="h-2 w-2 rounded-full bg-cyan-400" />
                        <span>
                          {records.length > 0
                            ? `${Math.ceil(records.length / 2)}.${
                                records[records.length - 1].mover === 'black' ? '..' : ''
                              } ${records[records.length - 1].san}`
                            : 'Başlangıç'}
                        </span>
                        <span className="text-slate-400 font-normal truncate max-w-[200px]">
                          ({openingInfo?.name || 'Merkez Mücadelesi'})
                        </span>
                      </div>

                      {/* Dikey Ana Gövde ve Dal Bağlantıları */}
                      <div className="relative ml-3 border-l-2 border-cyan-500/35 pl-4 pt-2.5 space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                        {enrichedBranches.map((b, idx) => (
                          <div key={b.san} className="relative">
                            {/* Yatay Dal Kolu ve Düğüm Noktası */}
                            <span
                              aria-hidden="true"
                              className="absolute -left-4 top-4 h-[2px] w-4 bg-cyan-500/40"
                            />
                            <span
                              aria-hidden="true"
                              className={`absolute -left-[21px] top-[13px] h-2.5 w-2.5 rounded-full ring-2 ring-slate-900 ${
                                b.isGambit
                                  ? 'bg-rose-400'
                                  : idx === 0
                                  ? 'bg-emerald-400'
                                  : 'bg-cyan-400'
                              }`}
                            />

                            <div
                              onMouseEnter={() => setHoveredBranch(b)}
                              onMouseLeave={() => setHoveredBranch(null)}
                              className="group w-full flex flex-col gap-1.5 rounded-xl border border-slate-800 bg-slate-950/75 p-2.5 transition hover:border-cyan-500/60 hover:bg-slate-900"
                            >
                              <div className="flex items-center justify-between gap-2 w-full">
                                <button
                                  type="button"
                                  disabled={!isPlayerTurn || botThinking}
                                  onClick={() => executeMove(b.from, b.to, 'q')}
                                  className="flex items-center gap-2 min-w-0 flex-1 text-left disabled:opacity-50"
                                >
                                  <span
                                    className={`font-mono font-black text-sm px-2 py-0.5 rounded-md shrink-0 ${
                                      b.isGambit
                                        ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40'
                                        : idx === 0
                                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                        : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                                    }`}
                                  >
                                    {b.san}
                                  </span>
                                  <span className="text-xs font-semibold text-slate-200 truncate flex items-center gap-1">
                                    <ArrowRight className="h-3 w-3 text-slate-500 shrink-0" />
                                    <span className="truncate">{b.leadsTo}</span>
                                  </span>
                                  {b.isGambit && (
                                    <span className="rounded bg-rose-500/20 border border-rose-500/35 px-1.5 py-0.2 text-[9px] font-bold text-rose-200 shrink-0">
                                      🔥 {branchFilter === 'gambit' && (b.gambitCount ?? 0) > 1 ? `${b.gambitCount} Gambit` : 'Gambit'}
                                    </span>
                                  )}
                                </button>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="text-[10px] font-mono text-slate-500">{b.eco}</span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      startPreview(b);
                                    }}
                                    title={`${b.san} (${b.leadsTo}) devam yolunu tahtada otomatik izle`}
                                    className="inline-flex items-center gap-1 rounded-md border border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-bold text-cyan-300 hover:bg-cyan-500/25 transition"
                                  >
                                    <Play className="h-2.5 w-2.5" />
                                    <span>İzle</span>
                                  </button>
                                </div>
                              </div>

                              {b.stat && (
                                <button
                                  type="button"
                                  disabled={!isPlayerTurn || botThinking}
                                  onClick={() => executeMove(b.from, b.to, 'q')}
                                  className="space-y-1 w-full text-left disabled:opacity-50"
                                >
                                  <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                                    <div
                                      className="bg-slate-100"
                                      style={{ width: `${b.stat.whiteWinRate}%` }}
                                      title={`Beyaz %${b.stat.whiteWinRate}`}
                                    />
                                    <div
                                      className="bg-slate-500"
                                      style={{ width: `${b.stat.drawRate}%` }}
                                      title={`Berabere %${b.stat.drawRate}`}
                                    />
                                    <div
                                      className="bg-slate-950"
                                      style={{ width: `${b.stat.blackWinRate}%` }}
                                      title={`Siyah %${b.stat.blackWinRate}`}
                                    />
                                  </div>
                                  <div className="text-[10px] text-slate-400">
                                    Beyaz %{b.stat.whiteWinRate} • Berabere %{b.stat.drawRate} • Siyah %{b.stat.blackWinRate}
                                  </div>
                                </button>
                              )}
                            </div>

                            {/* 2. Seviye Tıklanabilir Alt Dallar (Tek Tıkla 2 Hamle Oyna) */}
                            {b.subBranches && b.subBranches.length > 0 && (
                              <div className="ml-4 mt-1.5 border-l border-slate-700/80 pl-3 space-y-1">
                                {b.subBranches.map((sub) => (
                                  <button
                                    key={`${b.san}-${sub.san}`}
                                    type="button"
                                    disabled={!isPlayerTurn || botThinking}
                                    onMouseEnter={() => setHoveredBranch(b)}
                                    onMouseLeave={() => setHoveredBranch(null)}
                                    onClick={() =>
                                      executeMoveSequence([
                                        { from: b.from, to: b.to },
                                        { from: sub.from, to: sub.to },
                                      ])
                                    }
                                    title={`Tıkla: ${b.san} ardından ${sub.san} oynanır (${sub.leadsTo})`}
                                    className="relative w-full flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[11px] text-slate-400 hover:bg-slate-800/80 hover:text-slate-100 transition disabled:opacity-45"
                                  >
                                    <span
                                      aria-hidden="true"
                                      className="absolute -left-3 top-3 h-[1px] w-2.5 bg-slate-700"
                                    />
                                    <span className="font-mono font-bold text-slate-200 bg-slate-800 px-1.5 py-0.2 rounded border border-slate-700/80 shrink-0">
                                      {sub.san}
                                    </span>
                                    <span className="truncate flex-1">{sub.leadsTo}</span>
                                    {sub.isGambit && (
                                      <span className="text-[9px] text-rose-300 shrink-0">🔥</span>
                                    )}
                                    <span className="text-[9px] font-mono text-slate-500 shrink-0">
                                      ({sub.eco})
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Tüm Dalları Göster / Daralt Butonu */}
                      {branchFilter !== 'all' && (branchDirectory.hasMore || showAllBranches) && (
                        <button
                          type="button"
                          onClick={() => setShowAllBranches((prev) => !prev)}
                          className="mt-2.5 w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950/70 py-2 text-xs font-bold text-cyan-300 hover:border-cyan-500/40 hover:bg-slate-900 transition"
                        >
                          {showAllBranches ? (
                            <>
                              <ChevronUp className="h-3.5 w-3.5" />
                              <span>İlk 4 Dalı Göster</span>
                            </>
                          ) : (
                            <>
                              <ChevronDown className="h-3.5 w-3.5" />
                              <span>
                                Tüm Dalları Göster (+
                                {(branchFilter === 'gambit'
                                  ? branchDirectory.gambitCount
                                  : branchDirectory.totalCount) - enrichedBranches.length}{' '}
                                hamle daha)
                              </span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  ) : branchFilter === 'gambit' && branchDirectory.totalCount > 0 ? (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                      <span>Bu pozisyonda doğrudan gambit dalı bulunmuyor.</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setBranchFilter('main')}
                          className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 font-bold text-cyan-300"
                        >
                          Ana Hatlara Dön
                        </button>
                        <button
                          type="button"
                          onClick={() => setWorkspaceTab('library')}
                          className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 font-bold text-rose-200"
                        >
                          Kütüphanede Gambit Seç
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-slate-400">
                        Bu varyant açılış kitabı dışındadır; analiz tamamen Stockfish + Decode XAI kurallarıyla devam ediyor.
                      </p>
                      <button
                        type="button"
                        onClick={() => setWorkspaceTab('library')}
                        className="text-[11px] font-bold text-cyan-300 hover:underline shrink-0"
                      >
                        Kütüphaneden Yeni Açılış Seç →
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 2. 🔴 RAKİP NE İSTİYOR? (Eşikli Null-Move Tehdit Radarı) */}
            <div
              className={`rounded-2xl border p-4 shadow-xl ${
                opponentThreat?.isSevereThreat
                  ? 'border-rose-500/40 bg-rose-950/25'
                  : 'border-slate-800 bg-slate-900/70'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-sm mb-1.5">
                <span
                  className={`flex h-2.5 w-2.5 rounded-full ${
                    opponentThreat?.isSevereThreat ? 'bg-rose-500 animate-pulse' : 'bg-slate-500'
                  }`}
                />
                <span className={opponentThreat?.isSevereThreat ? 'text-rose-300' : 'text-slate-300'}>
                  Rakip Ne İstiyor? {opponentThreat?.isSevereThreat ? '(Kırmızı Ok 🔴)' : ''}
                </span>
              </div>

              {isPreviewing ? (
                <p className="text-slate-400 text-xs">
                  Önizleme modunda tehdit analizi duraklatıldı. Normal analize dönmek için "İlk Haline Dön" veya "Buradan Devam Et" butonunu kullanın.
                </p>
              ) : opponentThreat ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-slate-200 text-xs sm:text-sm leading-relaxed">
                    {opponentThreat.description}
                  </p>
                  {opponentThreat.isSevereThreat && opponentThreat.san && opponentThreat.san !== '+' && (
                    <span className="font-mono text-xs font-bold text-rose-300 bg-rose-500/15 px-2 py-0.5 rounded border border-rose-500/30">
                      Tehdit: {opponentThreat.san}
                    </span>
                  )}
                </div>
              ) : (
                <p className="text-slate-400 text-xs">
                  Rakip tehdit profili hesaplanıyor veya başlangıç pozisyonu dengede.
                </p>
              )}
            </div>

            {/* 3. 🟢 MOTORUN EN İYİ PLANI & NEDENİ */}
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-5 shadow-xl space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-bold text-emerald-300 text-sm">
                  <Shield className="h-4 w-4 text-emerald-400" />
                  <span>En İyi Plan & Nedeni (Yeşil Ok 🟢)</span>
                </div>
                {engineEval && !isPreviewing && (
                  <span className="text-xs font-mono text-slate-300">
                    Skor: {engineEval.isMate ? `#${engineEval.mateIn}` : `${(engineEval.score / 100).toFixed(2)}`}
                  </span>
                )}
              </div>

              {isPreviewing ? (
                <p className="text-slate-400 text-xs">
                  Önizleme bitince "Buradan Devam Et" diyerek bu pozisyonun motor planını inceleyebilirsiniz.
                </p>
              ) : bestMoveSan ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-lg bg-emerald-500/20 border border-emerald-500/40 px-3 py-1 font-mono font-bold text-emerald-300 text-base">
                      {bestMoveSan}
                    </span>
                    {bestPvSan.length > 1 && (
                      <span className="text-[11px] font-mono text-slate-400">
                        Rota: {bestPvSan.join(' → ')}
                      </span>
                    )}
                  </div>

                  {bestMoveReasons.length > 0 ? (
                    <ul className="space-y-1 pt-1">
                      {bestMoveReasons.map((reason, idx) => (
                        <li key={idx} className="text-xs text-slate-200 leading-relaxed">
                          {reason}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-slate-400">
                      Taş ve piyon dengesinin klasik değerlendirme farkı hesaplanıyor...
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-slate-400 text-xs">Stockfish derin devam yolunu hesaplıyor...</p>
              )}
            </div>

            {/* 4. 💡 KISA KOÇLUK SENTEZİ (Yalnızca Gemini Aktifse) */}
            {hasApiKey && !isPreviewing && (
              <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 shadow-xl">
                <div className="flex items-center gap-2 font-bold text-amber-300 text-xs mb-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                  <span>Kısa Özet</span>
                  {geminiLoading && (
                    <span className="text-[10px] text-amber-400/70 animate-pulse">(Yorumlanıyor...)</span>
                  )}
                </div>
                <p className="text-slate-200 text-xs leading-relaxed">
                  {geminiTip || 'Yukarıdaki açılış dalları ve motor farklarına göre konum yorumlanıyor...'}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
