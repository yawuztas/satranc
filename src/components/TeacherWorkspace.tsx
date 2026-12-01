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
import { blunderBookService } from '../services/blunderBookService';
import { classifyMistakeCategory } from '../utils/spacedRepetition';
import {
  extractBoardFeatures,
  extractMoveImpact,
  roleToTr,
  type BoardFeatures,
} from '../utils/boardFeatureExtractor';
import {
  findOpeningByMoves,
  findOpeningByName,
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
import { geminiCoachService, type GeminiAnalysisResult } from '../services/geminiCoachService';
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
  MessageSquare,
  Send,
  Brain,
  Trash2,
  BookmarkPlus,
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

type CoachPanelTab = 'tree' | 'analysis' | 'ask';

interface CoachChatMessage {
  id: string;
  role: 'user' | 'coach';
  text: string;
  source?: 'gemini' | 'local';
  positionLabel?: string;
}

const QUICK_COACH_PROMPTS = [
  'Bu konumda en iyi plan nedir?',
  'Rakip şu an ne tehdit ediyor?',
  'Bu açılışın ana fikri nedir?',
  'Hangi tuzağa dikkat etmeliyim?',
];

interface TeacherWorkspaceProps {
  initialOpeningName?: string;
  navNonce?: number;
}

export const TeacherWorkspace: React.FC<TeacherWorkspaceProps> = ({
  initialOpeningName,
  navNonce,
}) => {
  const [workspaceTab, setWorkspaceTab] = useState<'coach' | 'library'>('coach');
  const [coachPanelTab, setCoachPanelTab] = useState<CoachPanelTab>('tree');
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

  // Gemini & Interactive Q&A Coach State
  const [geminiAnalysis, setGeminiAnalysis] = useState<GeminiAnalysisResult | null>(null);
  const [geminiLoading, setGeminiLoading] = useState<boolean>(false);
  const [hasApiKey, setHasApiKey] = useState<boolean>(() => geminiCoachService.hasApiKey());
  const [showKeyInput, setShowKeyInput] = useState<boolean>(false);
  const [keyInput, setKeyInput] = useState<string>(() => geminiCoachService.getApiKey());
  const [chatMessages, setChatMessages] = useState<CoachChatMessage[]>([]);
  const [chatInput, setChatInput] = useState<string>('');
  const [chatLoading, setChatLoading] = useState<boolean>(false);
  const [savedBlunderFen, setSavedBlunderFen] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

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

  // 1C. Load any opening from the 3,815 Library straight into Live Coach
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
    setCoachPanelTab('tree');
    setWorkspaceTab('coach');
    soundManager.playMove();
  }, []);

  const lastLoadedOpeningRef = useRef<string>('');
  useEffect(() => {
    if (!initialOpeningName) return;
    const key = `${navNonce ?? 0}::${initialOpeningName}`;
    if (lastLoadedOpeningRef.current === key) return;
    lastLoadedOpeningRef.current = key;
    const match = findOpeningByName(initialOpeningName);
    if (match) {
      handleStudyOpening(match.moves);
    }
  }, [initialOpeningName, navNonce, handleStudyOpening]);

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

    setBoardFeatures(extractBoardFeatures(fen, color));

    if (game.isGameOver()) {
      setBotThinking(false);
      setOpponentThreat(null);
      return;
    }

    if (isBotTurn) {
      setOpponentThreat(null);
      setBotThinking(true);
      const alreadyHandled = botTurnHandledRef.current === fen;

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

    setBotThinking(false);
    setOpponentThreat(null);
    nullMoveEvaluatedFenRef.current = '';
    stockfishService.evaluatePosition(fen, 12, (ev) => {
      setEngineEval(ev);
    });

    // If defender is directly in check, report immediately without waiting for Stockfish
    if (game.inCheck()) {
      nullMoveThreatService.detectThreat(fen).then((threat) => {
        if (gameRef.current.fen() === fen) {
          setOpponentThreat(threat);
        }
      });
    }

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

  // 3A. Run Null-Move Threat Detection ONLY once Stockfish has a real baseline for the CURRENT FEN
  const nullMoveEvaluatedFenRef = useRef<string>('');
  useEffect(() => {
    if (workspaceTab !== 'coach' || isPreviewing || botThinking || game.isGameOver()) return;
    if (game.inCheck()) return;
    const fen = game.fen();
    if (!engineEval || engineEval.fen !== fen) return;
    if (engineEval.depth < 8 && !engineEval.isMate) return;
    if (nullMoveEvaluatedFenRef.current === fen) return;

    nullMoveEvaluatedFenRef.current = fen;
    let active = true;
    nullMoveThreatService.detectThreat(fen, engineEval.score).then((threat) => {
      if (active && gameRef.current.fen() === fen) {
        setOpponentThreat(threat);
      }
    });

    return () => {
      active = false;
    };
  }, [game, engineEval, workspaceTab, isPreviewing, botThinking]);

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
        rec.classification.cpLoss === updatedCls.cpLoss &&
        Boolean(rec.classification.isMateBlunder) === Boolean(updatedCls.isMateBlunder)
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

  // Compute live Chess.com accuracy summary
  const accuracySummary = useMemo(() => {
    const targetRecords = autoBotPlay
      ? records.filter((r) => r.mover === color)
      : records;
    return computeAccuracySummary(targetRecords.map((r) => r.classification));
  }, [records, autoBotPlay, color]);

  // 7. Optional Gemini Structured Analysis (debounced & only when API key is configured)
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
      if (game.isGameOver() || !hasApiKey) setGeminiAnalysis(null);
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
          lastMoveColor: lastRecord?.mover,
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
          if (res) setGeminiAnalysis(res);
          setGeminiLoading(false);
        })
        .catch(() => {
          if (isSubscribed) setGeminiLoading(false);
        });
    }, 800);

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

  // Auto-scroll chat feed when new coach answer arrives
  useEffect(() => {
    if (coachPanelTab === 'ask') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [chatMessages, chatLoading, coachPanelTab]);

  // 7B. Interactive "Koça Sor" Handler (Gemini AI when configured, instant local engine coach offline)
  const openingInfo = findOpeningByMoves(historyMoves);

  const handleAskCoach = useCallback(
    async (rawQuestion?: string) => {
      const q = (rawQuestion ?? chatInput).trim();
      if (!q || chatLoading) return;

      const posLabel = openingInfo
        ? `${openingInfo.eco} • ${openingInfo.name}`
        : records.length > 0
        ? `${Math.ceil(records.length / 2)}. hamle`
        : 'Başlangıç';

      const userMsg: CoachChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text: q,
        positionLabel: posLabel,
      };
      setChatMessages((prev) => [...prev, userMsg]);
      if (!rawQuestion) setChatInput('');

      const buildLocalAnswer = (): string => {
        const offline = geminiCoachService.generateOfflineCoachAnswer({
          question: q,
          fen: gameRef.current.fen(),
          openingName: openingInfo?.name,
          coachTip: bestMoveReasons[0],
          bestMoveSan: bestMoveSan || undefined,
          whyThisMove: bestMoveReasons.slice(0, 2).join(' '),
          threat: opponentThreat?.description,
          futurePlan:
            bestPvSan.length > 1
              ? `Önerilen devam rotası: ${bestPvSan.join(' → ')}`
              : bestMoveReasons[0],
        });
        // Strip verbose footer note so chat replies stay clean & scannable
        return offline.split('\n\n💡 (Not:')[0].trim();
      };

      if (!hasApiKey) {
        const reply: CoachChatMessage = {
          id: `c-${Date.now() + 1}`,
          role: 'coach',
          text: buildLocalAnswer(),
          source: 'local',
        };
        setChatMessages((prev) => [...prev, reply]);
        return;
      }

      setChatLoading(true);
      try {
        const aiText = await geminiCoachService.askQuestion({
          question: q,
          fen: gameRef.current.fen(),
          moveHistory: recordsRef.current.map((r) => r.san),
          playerColor: color,
          level: 'intermediate',
          openingName: openingInfo?.name,
          stockfishEval: engineEvalRef.current
            ? {
                score: engineEvalRef.current.score,
                bestMoveSan: bestMoveSan || undefined,
                pvSans: bestPvSan,
              }
            : undefined,
          immediateThreat: opponentThreat?.description,
          tacticalFeatures: [...(boardFeatures?.tacticalBulletPoints || []), ...bestMoveReasons],
        });

        setChatMessages((prev) => [
          ...prev,
          {
            id: `c-${Date.now() + 1}`,
            role: 'coach',
            text: aiText?.trim() || buildLocalAnswer(),
            source: aiText ? 'gemini' : 'local',
          },
        ]);
      } catch {
        setChatMessages((prev) => [
          ...prev,
          {
            id: `c-${Date.now() + 1}`,
            role: 'coach',
            text: buildLocalAnswer(),
            source: 'local',
          },
        ]);
      } finally {
        setChatLoading(false);
      }
    },
    [
      chatInput,
      chatLoading,
      hasApiKey,
      openingInfo,
      records.length,
      bestMoveReasons,
      bestMoveSan,
      bestPvSan,
      opponentThreat,
      color,
      boardFeatures,
    ]
  );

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

  const canSaveLastMoveToBlunderBook = useMemo(() => {
    if (!lastRecord || !lastMoveClassification) return false;
    if (
      lastMoveClassification.quality !== 'mistake' &&
      lastMoveClassification.quality !== 'blunder'
    ) {
      return false;
    }
    const candidate = lastRecord.preBestSan;
    if (!candidate || candidate === '?') return false;
    try {
      const check = new Chess(lastRecord.beforeFen);
      return Boolean(check.move(candidate));
    } catch {
      return false;
    }
  }, [lastRecord, lastMoveClassification]);

  const handleSaveCoachBlunder = useCallback(() => {
    if (!lastRecord || !lastRecord.preBestSan || !canSaveLastMoveToBlunderBook) return;
    const afterFeatures = extractBoardFeatures(lastRecord.afterFen, lastRecord.mover);
    const category = classifyMistakeCategory({
      beforeFen: lastRecord.beforeFen,
      ply: records.length,
      cpLoss: lastMoveClassification?.cpLoss,
      isMateAgainstMover: Boolean(lastMoveClassification?.isMateBlunder),
      leftPieceHanging: afterFeatures.friendlyHanging.length > 0,
    });

    blunderBookService.save({
      fen: lastRecord.beforeFen,
      historyMoves: historyMoves.slice(0, -1),
      playedSan: lastRecord.san,
      bestMoveSan: lastRecord.preBestSan,
      cpLoss: lastMoveClassification?.cpLoss,
      openingName: openingInfo?.name || 'Açılış Çalışması',
      explanation:
        lastMoveClassification?.summary ||
        `${lastRecord.san} yerine ${lastRecord.preBestSan} önerilmişti.`,
      category,
      source: 'coach',
    });
    setSavedBlunderFen(lastRecord.afterFen);
    soundManager.playSuccess();
  }, [lastRecord, canSaveLastMoveToBlunderBook, records.length, lastMoveClassification, historyMoves, openingInfo]);
  const hasActiveTactics = Boolean(
    boardFeatures &&
      (boardFeatures.friendlyHanging.length > 0 ||
        boardFeatures.friendlyPins.length > 0 ||
        boardFeatures.opponentHanging.length > 0 ||
        boardFeatures.activeForks.length > 0)
  );
  const analysisNeedsAttention = Boolean(
    opponentThreat?.isSevereThreat ||
      lastMoveClassification?.quality === 'mistake' ||
      lastMoveClassification?.quality === 'blunder'
  );

  const formattedScore = engineEval
    ? engineEval.isMate
      ? `#${engineEval.mateIn}`
      : `${engineEval.score >= 0 ? '+' : ''}${(engineEval.score / 100).toFixed(2)}`
    : null;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 text-slate-100">
      {/* ======================================================== */}
      {/* SADE ÜST ÇUBUK: AKTİF AÇILIŞ KİMLİĞİ | KOÇ & KÜTÜPHANE  */}
      {/* ======================================================== */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 px-3.5 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <Compass className="h-4 w-4 text-amber-400 shrink-0" />
          {workspaceTab === 'coach' ? (
            <div className="flex items-center gap-2 min-w-0">
              <span className="rounded-md bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 font-mono text-xs font-bold text-amber-300 shrink-0">
                {openingInfo?.eco || 'A00'}
              </span>
              <h2 className="text-sm font-bold text-white truncate">
                {openingInfo?.name || 'Başlangıç Konumu'}
              </h2>
            </div>
          ) : (
            <h2 className="text-sm font-bold text-white truncate">
              Açılış & Gambit Kütüphanesi ({OPENING_CATALOG.length.toLocaleString('tr-TR')})
            </h2>
          )}
        </div>

        <div
          role="tablist"
          aria-label="Açılış Okulu Görünümü"
          className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/80 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={workspaceTab === 'coach'}
            onClick={() => setWorkspaceTab('coach')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 ${
              workspaceTab === 'coach'
                ? 'bg-slate-800 text-amber-300 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Target className="h-3.5 w-3.5 text-amber-400" />
            <span>Canlı Koç & Ağaç</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={workspaceTab === 'library'}
            onClick={() => {
              if (previewState) restoreFromPreview();
              setWorkspaceTab('library');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70 ${
              workspaceTab === 'library'
                ? 'bg-slate-800 text-cyan-200 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5 text-cyan-400" />
            <span>Kütüphane ({OPENING_CATALOG.length.toLocaleString('tr-TR')})</span>
            {favoriteIds.length > 0 && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/20 px-1.5 text-[10px] text-amber-300">
                <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
                {favoriteIds.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* ======================================================== */}
      {/* KÜTÜPHANE SEKMESİ                                        */}
      {/* ======================================================== */}
      {workspaceTab === 'library' ? (
        <OpeningLibrary
          onStudyOpening={handleStudyOpening}
          favoriteIds={favoriteIds}
          onToggleFavorite={handleToggleFavorite}
        />
      ) : (
        /* ======================================================== */
        /* CANLI KOÇ & TEK BAKIŞTA FERAH SEKMELİ KOKPİT             */
        /* ======================================================== */
        <div className="flex w-full flex-col lg:flex-row gap-5 items-start">
          {/* SOL SÜTUN: TAHTA + HAMLE PUANI + KONTROLLER + GEÇMİŞ */}
          <div className="w-full lg:w-[520px] flex flex-col gap-3 shrink-0">
            {/* Tahta + Stockfish Eval Çubuğu */}
            <div className="flex gap-3 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/90 p-3.5 shadow-xl">
              <div className="h-[420px] flex items-center">
                <EvaluationBar evaluation={engineEval} orientation={color} />
              </div>
              <div className="w-[420px] max-w-full aspect-square">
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

            {/* Canlı Hamle Puan Şeridi (Chess.com Tarzı) */}
            {!isPreviewing && lastRecord && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/90 px-3.5 py-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {lastMoveClassification ? (
                    <>
                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold shrink-0 ${lastMoveClassification.badgeClass}`}
                      >
                        <span>{lastMoveClassification.symbol}</span>
                        <span>{lastMoveClassification.label}</span>
                      </span>
                      <span className="font-mono text-xs font-bold text-white shrink-0">
                        {Math.ceil(records.length / 2)}.
                        {lastRecord.mover === 'black' ? '..' : ''} {lastRecord.san}
                      </span>
                      <span className="text-[11px] text-slate-400 truncate">
                        {lastMoveClassification.cpLoss > 0
                          ? `-${(lastMoveClassification.cpLoss / 100).toFixed(1)}`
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

                <div className="flex items-center gap-1.5 shrink-0">
                  {canSaveLastMoveToBlunderBook && (
                    <button
                      type="button"
                      onClick={handleSaveCoachBlunder}
                      disabled={savedBlunderFen === lastRecord.afterFen}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold transition ${
                        savedBlunderFen === lastRecord.afterFen
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                          : 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                      }`}
                    >
                      <BookmarkPlus className="h-3 w-3" />
                      <span>
                        {savedBlunderFen === lastRecord.afterFen ? 'Defterde' : 'Deftere Ekle'}
                      </span>
                    </button>
                  )}
                  {accuracySummary.totalRated > 0 && accuracySummary.accuracyPercent !== null && (
                    <span className="rounded-md bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                      Doğruluk <span className="font-mono">%{accuracySummary.accuracyPercent}</span>
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Tahta Kontrolleri */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/80 px-2.5 py-2 text-xs">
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
                  disabled={records.length === 0 || isPreviewing}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 font-semibold text-slate-200 hover:bg-slate-700 transition disabled:opacity-40"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  <span>Geri Al</span>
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

            {/* Tıklanabilir Hamle Geçmişi */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/75 px-3.5 py-2.5 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-slate-300">Hamle Geçmişi</span>
                {accuracySummary.totalRated > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono">
                    {accuracySummary.counts.book > 0 && (
                      <span className="text-cyan-300">📖 {accuracySummary.counts.book}</span>
                    )}
                    {accuracySummary.counts.best > 0 && (
                      <span className="text-emerald-300">⭐ {accuracySummary.counts.best}</span>
                    )}
                    {accuracySummary.counts.good > 0 && (
                      <span className="text-teal-300">✅ {accuracySummary.counts.good}</span>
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
                ) : (
                  <span className="text-[11px] text-slate-500">Dallanmak için hamleye tıkla</span>
                )}
              </div>

              <div className="max-h-24 overflow-y-auto font-mono text-xs text-slate-300 flex flex-wrap gap-x-1 gap-y-1">
                {records.length === 0 ? (
                  <span className="text-slate-500 font-sans text-xs">
                    Tahtada hamle yapın veya sağdaki ağaçtan bir açılış dalı seçin.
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
          {/* SAĞ SÜTUN: TEK BİRLEŞİK, FERAH, SEKMELİ KOÇ PANELİ       */}
          {/* ======================================================== */}
          <div className="w-full flex-1 rounded-2xl border border-slate-800 bg-slate-900/90 shadow-xl overflow-hidden flex flex-col">
            {/* KATMAN A: HER ZAMAN GÖRÜNÜR TEK BAKIŞTA ÖZET ŞERİDİ */}
            {previewState ? (
              <div className="bg-cyan-950/30 border-b border-slate-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {previewState.eco && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                          {previewState.eco}
                        </span>
                      )}
                      {previewState.isGambit && (
                        <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                          🔥 Gambit
                        </span>
                      )}
                      <h3 className="text-sm font-bold text-white truncate">{previewState.title}</h3>
                    </div>
                  </div>
                  <span className="font-mono text-xs text-cyan-300 shrink-0">
                    {previewState.currentStep} / {previewState.movesToPlay.length} hamle
                  </span>
                </div>

                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full bg-cyan-400 transition-all duration-300"
                    style={{
                      width: `${Math.round(
                        (previewState.currentStep / Math.max(1, previewState.movesToPlay.length)) * 100
                      )}%`,
                    }}
                  />
                </div>

                <div className="flex flex-wrap gap-1 font-mono text-xs">
                  {previewState.movesToPlay.map((step, i) => {
                    const played = i < previewState.currentStep;
                    const current = i === previewState.currentStep - 1;
                    return (
                      <span
                        key={`${i}-${step.san}`}
                        className={`rounded px-1.5 py-0.5 ${
                          current
                            ? 'bg-cyan-500/30 text-cyan-100 font-bold'
                            : played
                            ? 'bg-slate-800 text-slate-200'
                            : 'text-slate-500'
                        }`}
                      >
                        {step.san}
                      </span>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={restoreFromPreview}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-amber-950 hover:bg-amber-400 transition"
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
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 transition"
                    >
                      {previewState.isPlaying ? (
                        <Pause className="h-3.5 w-3.5" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      <span>{previewState.isPlaying ? 'Duraklat' : 'Devam'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={replayPreview}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 transition"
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
              <div className="border-b border-slate-800 bg-slate-950/40">
                <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-slate-800">
                  {/* Sol Özet: En İyi Plan (Yeşil Ok) */}
                  <button
                    type="button"
                    onClick={() => setCoachPanelTab('analysis')}
                    className="group flex flex-col gap-1 px-4 py-3 text-left hover:bg-slate-900/70 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400/60"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-300">
                        <span className="h-2 w-2 rounded-full bg-emerald-400" />
                        <span>En İyi Plan</span>
                      </span>
                      {formattedScore && (
                        <span className="font-mono text-[11px] font-semibold text-slate-400">
                          {formattedScore}
                        </span>
                      )}
                    </div>
                    <div className="flex items-start gap-2 min-w-0">
                      <span className="rounded-md bg-emerald-500/15 border border-emerald-500/35 px-2 py-0.5 font-mono text-xs font-bold text-emerald-200 shrink-0">
                        {bestMoveSan || '...'}
                      </span>
                      <span className="text-xs text-slate-300 line-clamp-2 leading-snug">
                        {bestMoveReasons[0]
                          ? bestMoveReasons[0].replace(/^[^\p{L}\p{N}]+/u, '')
                          : botThinking
                          ? 'Rakip hamlesi hesaplanıyor...'
                          : 'Stockfish analiz ediyor...'}
                      </span>
                    </div>
                  </button>

                  {/* Sağ Özet: Rakip Tehdidi (Kırmızı Ok) */}
                  <button
                    type="button"
                    onClick={() => setCoachPanelTab('analysis')}
                    className={`group flex flex-col gap-1 px-4 py-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-rose-400/60 ${
                      opponentThreat?.isSevereThreat
                        ? 'bg-rose-950/25 hover:bg-rose-950/35'
                        : 'hover:bg-slate-900/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-bold ${
                          opponentThreat?.isSevereThreat ? 'text-rose-300' : 'text-slate-300'
                        }`}
                      >
                        <span
                          className={`h-2 w-2 rounded-full ${
                            opponentThreat?.isSevereThreat
                              ? 'bg-rose-500 animate-pulse'
                              : 'bg-slate-600'
                          }`}
                        />
                        <span>
                          {currentTurnColor === color
                            ? 'Rakip Tehdidi'
                            : currentTurnColor === 'white'
                            ? 'Siyahın Tehdidi'
                            : 'Beyazın Tehdidi'}
                        </span>
                      </span>
                      {opponentThreat?.isSevereThreat &&
                        opponentThreat.san &&
                        opponentThreat.san !== '+' && (
                          <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-[11px] font-bold text-rose-200">
                            {opponentThreat.san}
                          </span>
                        )}
                    </div>
                    <p
                      className={`text-xs line-clamp-2 leading-snug ${
                        opponentThreat?.isSevereThreat ? 'text-rose-200 font-medium' : 'text-slate-400'
                      }`}
                    >
                      {opponentThreat?.description || 'Acil tehdit yok; konumsal gelişim.'}
                    </p>
                  </button>
                </div>

                {/* Yalnızca Tahtada Gerçek Taktik Alarm Varsa Görünen Kompakt Şerit */}
                {hasActiveTactics && boardFeatures && (
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-800/80 px-4 py-2 bg-slate-950/60">
                    <Swords className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                    {boardFeatures.friendlyHanging.map((h) => (
                      <span
                        key={`fh-${h.square}`}
                        className="rounded-md bg-rose-500/15 border border-rose-500/35 px-2 py-0.5 text-[11px] font-semibold text-rose-200"
                      >
                        {h.square} {roleToTr(h.pieceRole)} boşta
                      </span>
                    ))}
                    {boardFeatures.friendlyPins.map((p) => (
                      <span
                        key={`fp-${p.square}`}
                        className="rounded-md bg-amber-500/15 border border-amber-500/35 px-2 py-0.5 text-[11px] font-semibold text-amber-200"
                      >
                        {p.square} {roleToTr(p.pieceRole)} açmazda
                      </span>
                    ))}
                    {boardFeatures.opponentHanging.map((oh) => (
                      <span
                        key={`oh-${oh.square}`}
                        className="rounded-md bg-emerald-500/15 border border-emerald-500/35 px-2 py-0.5 text-[11px] font-semibold text-emerald-200"
                      >
                        Rakip {oh.square} {roleToTr(oh.pieceRole)} boşta
                      </span>
                    ))}
                    {boardFeatures.activeForks.map((f) => (
                      <span
                        key={`fk-${f.attackerSquare}`}
                        className="rounded-md bg-purple-500/15 border border-purple-500/35 px-2 py-0.5 text-[11px] font-semibold text-purple-200"
                      >
                        {f.attackerSquare} çatal
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* KATMAN B: ODAKLANMIŞ 3 SEKME (AĞAÇ | DETAYLI ANALİZ | KOÇA SOR) */}
            <div
              role="tablist"
              aria-label="Koç Paneli Sekmeleri"
              className="grid grid-cols-3 border-b border-slate-800 bg-slate-950/60"
            >
              <button
                type="button"
                role="tab"
                aria-selected={coachPanelTab === 'tree'}
                onClick={() => setCoachPanelTab('tree')}
                className={`flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-bold whitespace-nowrap border-b-2 transition focus-visible:outline-none ${
                  coachPanelTab === 'tree'
                    ? 'border-cyan-400 text-cyan-200 bg-slate-900/80'
                    : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/40'
                }`}
              >
                <GitBranch className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">Ağaç</span>
                <span className="hidden sm:inline">Açılış Ağacı</span>
                {branchDirectory.totalCount > 0 && (
                  <span className="rounded-full bg-slate-800 px-1.5 py-0.2 font-mono text-[10px] text-slate-300">
                    {branchDirectory.totalCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={coachPanelTab === 'analysis'}
                onClick={() => setCoachPanelTab('analysis')}
                className={`flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-bold whitespace-nowrap border-b-2 transition focus-visible:outline-none ${
                  coachPanelTab === 'analysis'
                    ? 'border-emerald-400 text-emerald-200 bg-slate-900/80'
                    : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/40'
                }`}
              >
                <Brain className="h-3.5 w-3.5 shrink-0" />
                <span>
                  <span className="hidden sm:inline">Detaylı </span>Analiz
                </span>
                {analysisNeedsAttention && (
                  <span className="h-2 w-2 rounded-full bg-rose-400 shrink-0" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={coachPanelTab === 'ask'}
                onClick={() => setCoachPanelTab('ask')}
                className={`flex items-center justify-center gap-1.5 py-2.5 px-2 text-xs font-bold whitespace-nowrap border-b-2 transition focus-visible:outline-none ${
                  coachPanelTab === 'ask'
                    ? 'border-amber-400 text-amber-200 bg-slate-900/80'
                    : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/40'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                <span>Koça Sor</span>
                {hasApiKey && (
                  <span className="rounded bg-amber-500/20 px-1 text-[9px] font-bold text-amber-300">
                    AI
                  </span>
                )}
              </button>
            </div>

            {/* SEKME İÇERİĞİ */}
            <div className="p-4 sm:p-5 flex-1">
              {/* ============================================= */}
              {/* SEKME 1: GÖRSEL AÇILIŞ AĞACI                  */}
              {/* ============================================= */}
              {coachPanelTab === 'tree' && (
                <div className="space-y-3.5">
                  {branchDirectory.totalCount > 0 ? (
                    <>
                      {/* Filtre Sekmeleri + Devamını İzle */}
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
                                ? 'bg-slate-800 text-cyan-200'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            Ana Hat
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
                            <span>Gambit ({branchDirectory.gambitCount})</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setBranchFilter('all')}
                            className={`rounded-md px-2.5 py-1 font-bold transition ${
                              branchFilter === 'all'
                                ? 'bg-slate-800 text-amber-200'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            Tümü ({branchDirectory.totalCount})
                          </button>
                        </div>

                        <div className="flex items-center gap-2">
                          {masterStats?.totalGames ? (
                            <span className="text-[11px] text-slate-500 hidden sm:inline">
                              {masterStats.totalGames.toLocaleString('tr-TR')} usta maçı
                            </span>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => startPreview()}
                            disabled={isPreviewing}
                            className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 transition disabled:opacity-40"
                          >
                            <Play className="h-3 w-3" />
                            <span>Devamını İzle</span>
                          </button>
                        </div>
                      </div>

                      {enrichedBranches.length > 0 ? (
                        <div>
                          {/* Kök Düğüm */}
                          <div className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/70 px-2.5 py-1 text-[11px] font-semibold text-slate-200">
                            <span className="h-2 w-2 rounded-full bg-cyan-400" />
                            <span className="font-mono font-bold">
                              {records.length > 0
                                ? `${Math.ceil(records.length / 2)}.${
                                    records[records.length - 1].mover === 'black' ? '..' : ''
                                  } ${records[records.length - 1].san}`
                                : 'Başlangıç'}
                            </span>
                            <span className="text-slate-400 truncate max-w-[220px]">
                              {openingInfo?.name || 'Merkez Mücadelesi'}
                            </span>
                          </div>

                          {/* Ağaç Dalları */}
                          <div className="relative ml-3 border-l border-slate-700/80 pl-4 pt-2.5 space-y-2.5 max-h-[440px] overflow-y-auto pr-1">
                            {enrichedBranches.map((b, idx) => (
                              <div key={b.san} className="relative">
                                <span
                                  aria-hidden="true"
                                  className="absolute -left-4 top-4 h-px w-4 bg-slate-700"
                                />
                                <span
                                  aria-hidden="true"
                                  className={`absolute -left-[20px] top-[12px] h-2 w-2 rounded-full ring-2 ring-slate-900 ${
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
                                  className="w-full flex flex-col gap-1.5 rounded-xl border border-slate-800 bg-slate-950/65 p-2.5 transition hover:border-slate-700 hover:bg-slate-900/90"
                                >
                                  <div className="flex items-center justify-between gap-2 w-full">
                                    <button
                                      type="button"
                                      disabled={!isPlayerTurn || botThinking}
                                      onClick={() => executeMove(b.from, b.to, 'q')}
                                      className="flex items-center gap-2 min-w-0 flex-1 text-left disabled:opacity-50"
                                    >
                                      <span
                                        className={`font-mono font-bold text-sm px-2 py-0.5 rounded-md shrink-0 ${
                                          b.isGambit
                                            ? 'bg-rose-500/20 text-rose-200 border border-rose-500/35'
                                            : idx === 0
                                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                            : 'bg-slate-800 text-cyan-200 border border-slate-700'
                                        }`}
                                      >
                                        {b.san}
                                      </span>
                                      <span className="text-xs font-semibold text-slate-200 truncate flex items-center gap-1">
                                        <ArrowRight className="h-3 w-3 text-slate-500 shrink-0" />
                                        <span className="truncate">{b.leadsTo}</span>
                                      </span>
                                      {b.isGambit && (
                                        <span className="hidden sm:inline rounded bg-rose-500/20 px-1.5 py-0.2 text-[10px] font-bold text-rose-200 shrink-0">
                                          {branchFilter === 'gambit' && (b.gambitCount ?? 0) > 1
                                            ? `${b.gambitCount} Gambit`
                                            : 'Gambit'}
                                        </span>
                                      )}
                                    </button>

                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <span className="hidden sm:inline text-[10px] font-mono text-slate-500">
                                        {b.eco}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          startPreview(b);
                                        }}
                                        title={`${b.san} devam yolunu tahtada otomatik izle`}
                                        className="inline-flex items-center gap-1 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-bold text-cyan-300 hover:bg-cyan-500/20 transition"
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
                                        />
                                        <div
                                          className="bg-slate-500"
                                          style={{ width: `${b.stat.drawRate}%` }}
                                        />
                                        <div
                                          className="bg-slate-950"
                                          style={{ width: `${b.stat.blackWinRate}%` }}
                                        />
                                      </div>
                                      <div className="text-[10px] text-slate-400">
                                        Beyaz %{b.stat.whiteWinRate} • Berabere %{b.stat.drawRate} • Siyah %{b.stat.blackWinRate}
                                      </div>
                                    </button>
                                  )}
                                </div>

                                {/* 2. Seviye Tıklanabilir Alt Dallar */}
                                {b.subBranches && b.subBranches.length > 0 && (
                                  <div className="ml-4 mt-1.5 border-l border-slate-800 pl-3 space-y-1">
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
                                        title={`Tek tıkla ${b.san} ardından ${sub.san} oynanır`}
                                        className="relative w-full flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[11px] text-slate-400 hover:bg-slate-800/70 hover:text-slate-100 transition disabled:opacity-45"
                                      >
                                        <span
                                          aria-hidden="true"
                                          className="absolute -left-3 top-3 h-px w-2.5 bg-slate-800"
                                        />
                                        <span className="font-mono font-bold text-slate-200 bg-slate-800 px-1.5 rounded shrink-0">
                                          {sub.san}
                                        </span>
                                        <span className="truncate flex-1">{sub.leadsTo}</span>
                                        {sub.isGambit && (
                                          <Flame className="h-3 w-3 text-rose-400 shrink-0" />
                                        )}
                                        <span className="text-[10px] font-mono text-slate-500 shrink-0">
                                          {sub.eco}
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>

                          {/* Tüm Dalları Göster / Daralt */}
                          {branchFilter !== 'all' && (branchDirectory.hasMore || showAllBranches) && (
                            <button
                              type="button"
                              onClick={() => setShowAllBranches((prev) => !prev)}
                              className="mt-3 w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950/60 py-2 text-xs font-bold text-cyan-300 hover:border-slate-700 hover:bg-slate-900 transition"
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
                      ) : (
                        <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                          <span>Bu konumda doğrudan gambit dalı bulunmuyor.</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setBranchFilter('main')}
                              className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 font-semibold text-slate-200"
                            >
                              Ana Hatlara Dön
                            </button>
                            <button
                              type="button"
                              onClick={() => setWorkspaceTab('library')}
                              className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 font-semibold text-rose-200"
                            >
                              Kütüphaneden Gambit Seç
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-5 text-center space-y-3">
                      <p className="text-sm font-bold text-slate-200">
                        Açılış kitabı dışına çıkıldı
                      </p>
                      <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                        Artık oyun ortası başlıyor. Stockfish en iyi planı ve taktik nedenlerini Detaylı Analiz sekmesinde görebilirsin.
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setCoachPanelTab('analysis')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-bold text-emerald-950 hover:bg-emerald-400 transition"
                        >
                          <span>Detaylı Analize Geç</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setWorkspaceTab('library')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 transition"
                        >
                          <span>Kütüphaneden Açılış Seç</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ============================================= */}
              {/* SEKME 2: DETAYLI DECODE XAI & MOTOR ANALİZİ   */}
              {/* ============================================= */}
              {coachPanelTab === 'analysis' && (
                <div className="space-y-5 divide-y divide-slate-800/80">
                  {/* 1. Son Hamle Karnesi */}
                  {lastRecord && lastMoveClassification && (
                    <section className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-bold text-slate-300">Son Hamle Değerlendirmesi</h3>
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold ${lastMoveClassification.badgeClass}`}
                        >
                          <span>{lastMoveClassification.symbol}</span>
                          <span>{lastMoveClassification.label}</span>
                        </span>
                      </div>
                      <p className="text-xs text-slate-200 leading-relaxed">
                        {lastMoveClassification.summary}
                      </p>
                      {lastMoveDeltaReasons.length > 0 && (
                        <ul className="space-y-1 pt-0.5">
                          {lastMoveDeltaReasons.map((r, i) => (
                            <li key={i} className="text-xs text-slate-300 leading-relaxed">
                              {r}
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  )}

                  {/* 2. Motorun En İyi Planı & Gerekçeleri */}
                  <section className={lastRecord && lastMoveClassification ? 'pt-4 space-y-2.5' : 'space-y-2.5'}>
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                        <Shield className="h-3.5 w-3.5" />
                        <span>En İyi Plan & Nedeni (Yeşil Ok)</span>
                      </h3>
                      {formattedScore && (
                        <span className="font-mono text-xs text-slate-300">Skor: {formattedScore}</span>
                      )}
                    </div>

                    {bestMoveSan ? (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-lg bg-emerald-500/20 border border-emerald-500/35 px-2.5 py-1 font-mono font-bold text-emerald-200 text-sm">
                            {bestMoveSan}
                          </span>
                          {bestPvSan.length > 1 && (
                            <span className="font-mono text-[11px] text-slate-400">
                              {bestPvSan.join(' → ')}
                            </span>
                          )}
                        </div>
                        {bestMoveReasons.length > 0 ? (
                          <ul className="space-y-1">
                            {bestMoveReasons.map((reason, idx) => (
                              <li key={idx} className="text-xs text-slate-200 leading-relaxed">
                                {reason}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-xs text-slate-400">
                            Klasik değerlendirme farkları hesaplanıyor...
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400">Stockfish devam yolunu hesaplıyor...</p>
                    )}
                  </section>

                  {/* 3. Rakip Tehdidi & Tahta Taktik Durumu */}
                  <section className="pt-4 space-y-2.5">
                    <h3 className="text-xs font-bold text-slate-300">
                      Rakip Tehdidi & Tahta Güvenliği
                    </h3>
                    <p
                      className={`text-xs leading-relaxed ${
                        opponentThreat?.isSevereThreat ? 'text-rose-200 font-medium' : 'text-slate-300'
                      }`}
                    >
                      {opponentThreat?.description ||
                        'Rakibin doğrudan tek hamlelik mat veya taş kazancı tehdidi bulunmuyor.'}
                    </p>
                    {!hasActiveTactics && (
                      <p className="text-xs text-slate-400">
                        Bitboard taraması: Tahtada korumasız taş, açmaz veya aktif çatal yok.
                      </p>
                    )}
                  </section>

                  {/* 4. Gemini AI Büyükusta Sentezi (Anahtar Aktifse) */}
                  {hasApiKey && (
                    <section className="pt-4 space-y-2">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-amber-300">
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Gemini AI Koç Özeti</span>
                        {geminiLoading && (
                          <span className="text-[11px] font-normal text-amber-300/70 animate-pulse">
                            (Yorumlanıyor...)
                          </span>
                        )}
                      </div>

                      {geminiAnalysis ? (
                        <div className="space-y-2 text-xs text-slate-200 leading-relaxed">
                          <p>{geminiAnalysis.coachTip}</p>
                          {geminiAnalysis.trapWarning && (
                            <p className="text-amber-200/90">
                              <strong className="text-amber-300">Tuzak Uyarısı:</strong>{' '}
                              {geminiAnalysis.trapWarning}
                            </p>
                          )}
                          {geminiAnalysis.threeStepMission &&
                            geminiAnalysis.threeStepMission.length > 0 && (
                              <ul className="space-y-1 text-slate-300 pt-0.5">
                                {geminiAnalysis.threeStepMission.map((step, i) => (
                                  <li key={i}>• {step}</li>
                                ))}
                              </ul>
                            )}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-400">
                          Konum verileri Gemini ile sentezleniyor...
                        </p>
                      )}
                    </section>
                  )}
                </div>
              )}

              {/* ============================================= */}
              {/* SEKME 3: KOÇA SOR (YEREL KOÇ + GEMİNİ AI)     */}
              {/* ============================================= */}
              {coachPanelTab === 'ask' && (
                <div className="flex flex-col gap-3 h-[470px]">
                  {/* Mod Durumu & API Anahtarı Toggle */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
                    <div className="flex items-center gap-2 text-xs">
                      <Sparkles
                        className={`h-3.5 w-3.5 ${
                          hasApiKey ? 'text-amber-400' : 'text-slate-400'
                        }`}
                      />
                      <span className="font-bold text-slate-200">
                        {hasApiKey
                          ? `Gemini AI Aktif (${geminiCoachService.getActiveModel()})`
                          : 'Yerel Motor Koçu'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {chatMessages.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setChatMessages([])}
                          title="Sohbeti temizle"
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowKeyInput((p) => !p)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:text-white transition"
                      >
                        <KeyIcon className="h-3 w-3 text-amber-400" />
                        <span>{hasApiKey ? 'Anahtar' : 'Gemini Ekle'}</span>
                      </button>
                    </div>
                  </div>

                  {showKeyInput && (
                    <div className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 p-2 text-xs">
                      <input
                        type="password"
                        placeholder="Google AI Studio Gemini API anahtarı (AIzaSy...)..."
                        value={keyInput}
                        onChange={(e) => setKeyInput(e.target.value)}
                        className="flex-1 bg-transparent px-2 text-slate-100 placeholder:text-slate-500 outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          geminiCoachService.setApiKey(keyInput);
                          setHasApiKey(geminiCoachService.hasApiKey());
                          setShowKeyInput(false);
                        }}
                        className="rounded-lg bg-amber-500 px-3 py-1 font-bold text-amber-950 hover:bg-amber-400 transition"
                      >
                        Kaydet
                      </button>
                    </div>
                  )}

                  {/* Tek Tıkla Hızlı Sorular */}
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_COACH_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        disabled={chatLoading}
                        onClick={() => handleAskCoach(prompt)}
                        className="rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:border-amber-500/40 hover:text-amber-200 transition disabled:opacity-40"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>

                  {/* Mesaj Akışı */}
                  <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
                    {chatMessages.length === 0 ? (
                      <div className="h-full flex flex-col items-center justify-center text-center px-4 space-y-2">
                        <MessageSquare className="h-6 w-6 text-slate-600" />
                        <p className="text-xs font-semibold text-slate-300">
                          Tahtadaki konum hakkında istediğini sor
                        </p>
                        <p className="text-[11px] text-slate-500 max-w-sm leading-relaxed">
                          {hasApiKey
                            ? 'Gemini AI, mevcut tahta konumu ve Stockfish analizini okuyarak sana özel cevap verir.'
                            : 'API anahtarı olmadan da yerel Stockfish ve taktik motoruyla anında yanıt alabilir; istersen yukarıdan ücretsiz Gemini anahtarı ekleyebilirsin.'}
                        </p>
                      </div>
                    ) : (
                      chatMessages.map((msg) => (
                        <div
                          key={msg.id}
                          className={`flex flex-col gap-1 ${
                            msg.role === 'user' ? 'items-end' : 'items-start'
                          }`}
                        >
                          <div
                            className={`max-w-[90%] rounded-xl px-3 py-2 text-xs leading-relaxed whitespace-pre-line ${
                              msg.role === 'user'
                                ? 'bg-amber-500/20 border border-amber-500/35 text-amber-100'
                                : 'bg-slate-950/80 border border-slate-800 text-slate-200'
                            }`}
                          >
                            {msg.text}
                          </div>
                          <span className="text-[10px] text-slate-500 px-1">
                            {msg.role === 'user'
                              ? msg.positionLabel
                              : msg.source === 'gemini'
                              ? 'Gemini AI Koç'
                              : 'Yerel Motor Koçu'}
                          </span>
                        </div>
                      ))
                    )}

                    {chatLoading && (
                      <div className="inline-flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-amber-300 animate-pulse">
                        <span>Koç konumu inceliyor...</span>
                      </div>
                    )}
                    <div ref={chatEndRef} />
                  </div>

                  {/* Soru Girişi */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleAskCoach();
                    }}
                    className="flex items-center gap-2 pt-2 border-t border-slate-800/80"
                  >
                    <input
                      type="text"
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder="Örn: Neden bu hamleyi önerdin? Rok atmalı mıyım?"
                      className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-400/70 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!chatInput.trim() || chatLoading}
                      aria-label="Soruyu gönder"
                      className="inline-flex items-center gap-1 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-bold text-amber-950 hover:bg-amber-400 transition disabled:opacity-40"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>Sor</span>
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
