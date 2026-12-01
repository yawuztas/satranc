import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess, type Square } from 'chess.js';
import { ENDGAME_LESSONS } from '../src/data/endgameData.ts';
import { MIDDLEGAME_SCENARIOS } from '../src/data/middlegameData.ts';
import { TRAPS_DATA } from '../src/data/trapsData.ts';
import { STRATEGY_CONCEPTS } from '../src/data/strategyTipsData.ts';
import { classifyMove, computeAccuracySummary } from '../src/utils/moveClassifier.ts';
import { evaluateNullMoveThreat } from '../src/utils/threatEvaluator.ts';
import {
  createInitialSpacedState,
  scheduleNextReview,
  isDueForReview,
  formatDueStatusTr,
  sortByReviewPriority,
  classifyMistakeCategory,
  normalizeSpacedState,
} from '../src/utils/spacedRepetition.ts';
import {
  parsePgnGames,
  resolvePlayerColor,
  resolveGameResultForPlayer,
  buildDiagnosisProfile,
} from '../src/utils/gameDiagnosis.ts';
import { buildDailyTrainingPlan } from '../src/utils/dailyPlan.ts';
import {
  LocalUserRepository,
  type KeyValueStorage,
  type RepositorySlice,
} from '../src/services/userRepository.ts';
import {
  mergeUserDataSnapshots,
  stripUndefinedDeep,
  type UserDataSnapshot,
} from '../src/utils/userDataMerge.ts';
import {
  computeStudyStreak,
  computeColorSplit,
  computeGamePhaseBreakdown,
  pickSpotlightBlunder,
  computeAutoCompletedStepIds,
  buildCoachNarrative,
  getCoachingPrescription,
  matchOpeningEntryByName,
} from '../src/utils/coachAnalytics.ts';

const VALID_SQUARE = /^[a-h][1-8]$/;

function assertValidArrows(arrows: [string, string, string?][] | undefined, ctx: string) {
  if (!arrows) return;
  for (const [from, to] of arrows) {
    assert.match(from, VALID_SQUARE, `${ctx}: invalid arrow origin "${from}"`);
    assert.match(to, VALID_SQUARE, `${ctx}: invalid arrow dest "${to}"`);
    assert.notEqual(from, to, `${ctx}: degenerate arrow orig === dest ("${from}")`);
  }
}

test('ENDGAME_LESSONS: every FEN, step move, reply, arrow, and turn color is valid & consistent', () => {
  assert.ok(ENDGAME_LESSONS.length >= 8, 'Expected at least 8 endgame lessons');
  const seenIds = new Set<string>();

  for (const lesson of ENDGAME_LESSONS) {
    assert.ok(!seenIds.has(lesson.id), `Duplicate endgame lesson id: ${lesson.id}`);
    seenIds.add(lesson.id);

    const chess = new Chess(lesson.startingFen);
    const expectedTurn = lesson.playerColor === 'white' ? 'w' : 'b';
    assert.equal(
      chess.turn(),
      expectedTurn,
      `Endgame "${lesson.id}": FEN turn (${chess.turn()}) does not match playerColor (${lesson.playerColor})`
    );
    assert.ok(lesson.steps.length > 0, `Endgame "${lesson.id}" must have steps`);

    for (let i = 0; i < lesson.steps.length; i++) {
      const step = lesson.steps[i];
      const ctx = `Endgame "${lesson.id}" step ${i + 1}`;
      assert.equal(chess.turn(), expectedTurn, `${ctx}: wrong side to move before expectedMove`);
      assertValidArrows(step.arrows, ctx);

      if (step.highlightSquares) {
        for (const sq of step.highlightSquares) {
          assert.match(sq, VALID_SQUARE, `${ctx}: invalid highlight square "${sq}"`);
        }
      }

      const moved = chess.move(step.expectedMove);
      assert.ok(moved, `${ctx}: illegal expectedMove "${step.expectedMove}" from FEN "${chess.fen()}"`);
      assert.equal(
        moved.san,
        step.expectedMove,
        `${ctx}: expectedMove "${step.expectedMove}" should match canonical SAN "${moved.san}"`
      );

      if (step.arrows && step.arrows.length > 0) {
        const [firstFrom, firstTo] = step.arrows[0];
        assert.equal(
          firstFrom,
          moved.from,
          `${ctx}: first arrow origin (${firstFrom}) does not match expectedMove origin (${moved.from})`
        );
        assert.equal(
          firstTo,
          moved.to,
          `${ctx}: first arrow dest (${firstTo}) does not match expectedMove dest (${moved.to})`
        );
      }

      if (step.opponentReply) {
        const reply = chess.move(step.opponentReply.san);
        assert.ok(reply, `${ctx}: illegal opponentReply "${step.opponentReply.san}"`);
        assert.equal(reply.san, step.opponentReply.san, `${ctx}: non-canonical opponentReply SAN`);
      }
    }
  }
});

test('MIDDLEGAME_SCENARIOS: every FEN, candidate move, worstPiece square, and arrow is valid', () => {
  assert.ok(MIDDLEGAME_SCENARIOS.length >= 6, 'Expected at least 6 middlegame scenarios');
  const seenIds = new Set<string>();

  for (const scen of MIDDLEGAME_SCENARIOS) {
    assert.ok(!seenIds.has(scen.id), `Duplicate middlegame scenario id: ${scen.id}`);
    seenIds.add(scen.id);

    const chess = new Chess(scen.fen);
    const expectedTurn = scen.playerTurn === 'white' ? 'w' : 'b';
    assert.equal(
      chess.turn(),
      expectedTurn,
      `Middlegame "${scen.id}": FEN turn does not match playerTurn`
    );

    assertValidArrows(scen.arrows, `Middlegame "${scen.id}"`);

    // Verify worstPiece square actually contains a friendly piece
    const wpSq = scen.imbalances.worstPiece.square as Square;
    assert.match(wpSq, VALID_SQUARE, `Middlegame "${scen.id}": invalid worstPiece square`);
    const wpPiece = chess.get(wpSq);
    assert.ok(wpPiece, `Middlegame "${scen.id}": worstPiece square ${wpSq} is empty`);
    assert.equal(
      wpPiece.color,
      expectedTurn,
      `Middlegame "${scen.id}": worstPiece on ${wpSq} belongs to opponent`
    );

    // Ensure every candidate move is legal and distinct
    const seenSans = new Set<string>();
    let hasBest = false;
    let hasMistake = false;
    for (const cand of scen.candidateMoves) {
      assert.ok(!seenSans.has(cand.san), `Middlegame "${scen.id}": duplicate candidate ${cand.san}`);
      seenSans.add(cand.san);
      const sim = new Chess(scen.fen);
      const mv = sim.move(cand.san);
      assert.ok(mv, `Middlegame "${scen.id}": illegal candidate move "${cand.san}"`);
      assert.equal(mv.san, cand.san, `Middlegame "${scen.id}": non-canonical SAN "${cand.san}"`);
      if (cand.quality === 'best') hasBest = true;
      if (cand.quality === 'mistake') hasMistake = true;
    }

    assert.ok(hasBest, `Middlegame "${scen.id}" must have at least one 'best' candidate`);
    assert.ok(hasMistake, `Middlegame "${scen.id}" must have at least one 'mistake' candidate`);

    // Specifically guard Greek Gift against hanging d6 bishop regression
    if (scen.id === 'greek-gift') {
      const legalSans = chess.moves();
      assert.ok(
        !legalSans.includes('exd6'),
        'Greek Gift FEN must not leave a free bishop hanging on d6 to exd6'
      );
    }
  }
});

test('TRAPS_DATA: every setup, blunder, solution sequence, turn, and step matches chess rules', () => {
  assert.ok(TRAPS_DATA.length >= 12, 'Expected at least 12 opening traps');
  const seenIds = new Set<string>();

  for (const trap of TRAPS_DATA) {
    assert.ok(!seenIds.has(trap.id), `Duplicate trap id: ${trap.id}`);
    seenIds.add(trap.id);

    const chess = new Chess();
    for (const san of trap.setupMoves) {
      const mv = chess.move(san);
      assert.ok(mv, `Trap "${trap.id}": illegal setupMove "${san}"`);
    }

    const blunder = chess.move(trap.blunderMoveSan);
    assert.ok(blunder, `Trap "${trap.id}": illegal blunderMoveSan "${trap.blunderMoveSan}"`);

    const expectedPlayerTurn = trap.side === 'white' ? 'w' : 'b';
    assert.equal(
      chess.turn(),
      expectedPlayerTurn,
      `Trap "${trap.id}": after blunderMoveSan it should be ${trap.side}'s turn`
    );

    assert.ok(trap.solutionMoves.length > 0, `Trap "${trap.id}": solutionMoves cannot be empty`);
    for (const san of trap.solutionMoves) {
      const mv = chess.move(san);
      assert.ok(mv, `Trap "${trap.id}": illegal solutionMove "${san}"`);
      assert.equal(mv.san, san, `Trap "${trap.id}": non-canonical solution SAN "${san}"`);
    }

    const fullMoves = [...trap.setupMoves, trap.blunderMoveSan, ...trap.solutionMoves];
    assert.equal(
      trap.steps.length,
      fullMoves.length,
      `Trap "${trap.id}": steps length (${trap.steps.length}) !== full move sequence (${fullMoves.length})`
    );
    for (let i = 0; i < fullMoves.length; i++) {
      assert.equal(trap.steps[i].san, fullMoves[i], `Trap "${trap.id}": step ${i + 1} SAN mismatch`);
    }
  }
});

test('STRATEGY_CONCEPTS: every FEN, exampleMoves sequence, arrow, and highlight square is valid', () => {
  assert.ok(STRATEGY_CONCEPTS.length >= 8, 'Expected at least 8 strategy concepts');
  const seenIds = new Set<string>();

  for (const concept of STRATEGY_CONCEPTS) {
    assert.ok(!seenIds.has(concept.id), `Duplicate strategy id: ${concept.id}`);
    seenIds.add(concept.id);

    const chess = new Chess(concept.fen);
    assertValidArrows(concept.arrows, `Strategy "${concept.id}"`);
    if (concept.highlightSquares) {
      for (const sq of concept.highlightSquares) {
        assert.match(sq, VALID_SQUARE, `Strategy "${concept.id}": invalid highlight square "${sq}"`);
      }
    }
    if (concept.exampleMoves) {
      for (const san of concept.exampleMoves) {
        const mv = chess.move(san);
        assert.ok(mv, `Strategy "${concept.id}": illegal exampleMove "${san}"`);
      }
    }
  }
});

test('moveClassifier: returns honest unrated when scores are missing and excludes unrated from accuracy', () => {
  const unrated = classifyMove({
    san: 'Qh5',
    mover: 'white',
    wasBook: false,
    preScoreWhiteCp: undefined,
    postScoreWhiteCp: -250,
  });
  assert.equal(unrated.quality, 'unrated');
  assert.equal(unrated.label, 'Değerlendirme Yok');

  const emptySummary = computeAccuracySummary([unrated, undefined]);
  assert.equal(emptySummary.totalRated, 0);
  assert.equal(emptySummary.unratedCount, 1);
  assert.equal(emptySummary.accuracyPercent, null);

  const blunder = classifyMove({
    san: 'Ba6',
    mover: 'white',
    wasBook: false,
    preBestSan: 'Nf3',
    preScoreWhiteCp: 30,
    postScoreWhiteCp: -520,
  });
  assert.equal(blunder.quality, 'blunder');
  assert.equal(blunder.cpLoss, 550);

  const book = classifyMove({
    san: 'e4',
    mover: 'white',
    wasBook: true,
  });
  assert.equal(book.quality, 'book');

  const mixed = computeAccuracySummary([book, unrated, blunder]);
  assert.equal(mixed.totalRated, 2);
  assert.equal(mixed.unratedCount, 1);
  assert.ok(mixed.accuracyPercent !== null && mixed.accuracyPercent < 70);
});

test('evaluateNullMoveThreat: prevents false alarms while catching real mates & winning captures', () => {
  // 1. Opening quiet move after 1. e4 c5 (Black null-move Nc6 gaining ~85 cp tempo) -> NOT severe!
  const sicilianQuiet = evaluateNullMoveThreat({
    san: 'Nc6',
    from: 'b8',
    to: 'c6',
    piece: 'n',
    isCheck: false,
    isMate: false,
    latestNullMoveCp: 60,
    baselineOppCp: -25,
    threatenerColor: 'black',
  });
  assert.equal(sicilianQuiet.isSevereThreat, false);

  // 2. Missing baseline on non-mate move -> NOT severe!
  const missingBaseline = evaluateNullMoveThreat({
    san: 'Nc6',
    from: 'b8',
    to: 'c6',
    piece: 'n',
    isCheck: false,
    isMate: false,
    latestNullMoveCp: 160,
    baselineOppCp: undefined,
    threatenerColor: 'black',
  });
  assert.equal(missingBaseline.isSevereThreat, false);

  // 3. Equal trade capture (only +20 cp gain) -> NOT severe!
  const equalCapture = evaluateNullMoveThreat({
    san: 'exd5',
    from: 'e4',
    to: 'd5',
    piece: 'p',
    captured: 'p',
    isCheck: false,
    isMate: false,
    latestNullMoveCp: 40,
    baselineOppCp: 20,
    threatenerColor: 'white',
  });
  assert.equal(equalCapture.isSevereThreat, false);

  // 4. Genuine winning capture (+180 cp gain) -> SEVERE!
  const winningCapture = evaluateNullMoveThreat({
    san: 'Nxe5',
    from: 'f3',
    to: 'e5',
    piece: 'n',
    captured: 'p',
    isCheck: false,
    isMate: false,
    latestNullMoveCp: 200,
    baselineOppCp: 20,
    threatenerColor: 'white',
  });
  assert.equal(winningCapture.isSevereThreat, true);

  // 5. Forced mate threat -> SEVERE even without baseline!
  const mateThreat = evaluateNullMoveThreat({
    san: 'Qxf7#',
    from: 'h5',
    to: 'f7',
    piece: 'q',
    captured: 'p',
    isCheck: true,
    isMate: true,
    latestNullMoveCp: 10000,
    baselineOppCp: undefined,
    threatenerColor: 'white',
  });
  assert.equal(mateThreat.isSevereThreat, true);

  // 6. Defensive retreat of hanging bishop (White was -500, rescues to -100 via Be2) -> NOT offensive severe threat!
  const defensiveEscape = evaluateNullMoveThreat({
    san: 'Be2',
    from: 'a6',
    to: 'e2',
    piece: 'b',
    isCheck: false,
    isMate: false,
    latestNullMoveCp: -100,
    baselineOppCp: -500,
    threatenerColor: 'white',
  });
  assert.equal(defensiveEscape.isSevereThreat, false);
  assert.equal(defensiveEscape.isDefensiveEscape, true);
});

test('spacedRepetition (SM-2): schedules shorter on wrong/slow answers, expands on fast clean solves, and requires streak>=3 for mastery', () => {
  const t0 = 1_700_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;
  let state = createInitialSpacedState(t0);
  assert.equal(isDueForReview(state, t0), true);
  assert.equal(formatDueStatusTr(state, t0), 'Şimdi Tekrar');

  // 1st solve (fast, 5s) -> interval = 1 day, NOT yet mastered
  state = scheduleNextReview(state, { success: true, solveMs: 5_000, now: t0 });
  assert.equal(state.streak, 1);
  assert.equal(state.intervalDays, 1);
  assert.equal(state.isMastered, false);
  assert.equal(isDueForReview(state, t0 + 1000), false);
  assert.equal(formatDueStatusTr(state, t0 + 1000), 'Yarın');

  // 2nd solve (fast, 6s) -> interval = 4 days, STILL NOT mastered (must be streak >= 3 && interval >= 7)
  const t1 = t0 + DAY;
  state = scheduleNextReview(state, { success: true, solveMs: 6_000, now: t1 });
  assert.equal(state.streak, 2);
  assert.equal(state.intervalDays, 4);
  assert.equal(state.isMastered, false);

  // Compare with slow 2nd solve -> shorter interval (3 days) and lower ease
  const slow2 = scheduleNextReview(
    scheduleNextReview(createInitialSpacedState(t0), { success: true, solveMs: 5_000, now: t0 }),
    { success: true, solveMs: 45_000, now: t1 }
  );
  assert.equal(slow2.intervalDays, 3);
  assert.ok(slow2.easeFactor < state.easeFactor);

  // 3rd solve (fast, 5s) -> interval >= 7 days & streak = 3 -> mastered!
  const t2 = t1 + 4 * DAY;
  state = scheduleNextReview(state, { success: true, solveMs: 5_000, now: t2 });
  assert.equal(state.streak, 3);
  assert.ok(state.intervalDays >= 7);
  assert.equal(state.isMastered, true);

  // Wrong answer resets streak, clears mastery, schedules 10 min later
  const t3 = t2 + 12 * DAY;
  const failed = scheduleNextReview(state, { success: false, solveMs: 9_000, now: t3 });
  assert.equal(failed.streak, 0);
  assert.equal(failed.intervalDays, 0);
  assert.equal(failed.isMastered, false);
  assert.equal(failed.nextReviewAt, t3 + 10 * 60 * 1000);
  assert.equal(formatDueStatusTr(failed, t3), '10 dk sonra');

  // Priority sorting puts due recurring items first
  const sorted = sortByReviewPriority(
    [
      { id: 'future', nextReviewAt: t3 + DAY, failCount: 0, occurrenceCount: 5 },
      { id: 'due-1x', nextReviewAt: t3 - 1000, failCount: 0, occurrenceCount: 1 },
      { id: 'due-3x', nextReviewAt: t3 - 500, failCount: 1, occurrenceCount: 3 },
    ],
    t3
  );
  assert.deepEqual(
    sorted.map((x) => x.id),
    ['due-3x', 'due-1x', 'future']
  );
});

test('classifyMistakeCategory & moveClassifier: only real forced mate maps to king-safety, never 900 cp non-mate blunders', () => {
  const startFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const endgameFen = '4k3/8/8/4P3/8/8/4K3/5R2 w - - 0 40';

  // Forced mate detected by moveClassifier sets isMateBlunder = true
  const forcedMateMove = classifyMove({
    san: 'g4',
    mover: 'white',
    wasBook: false,
    preBestSan: 'Nf3',
    preScoreWhiteCp: 0,
    postScoreWhiteCp: -10000,
    postIsMate: true,
    postMateIn: -1,
  });
  assert.equal(forcedMateMove.quality, 'blunder');
  assert.equal(forcedMateMove.isMateBlunder, true);

  // Huge non-mate Queen blunder (900 cp) does NOT set isMateBlunder and NEVER maps to king-safety
  const nonMateQueenBlunder = classifyMove({
    san: 'Qe4',
    mover: 'white',
    wasBook: false,
    preBestSan: 'Qe2',
    preScoreWhiteCp: 20,
    postScoreWhiteCp: -880,
    postIsMate: false,
  });
  assert.equal(nonMateQueenBlunder.quality, 'blunder');
  assert.equal(nonMateQueenBlunder.isMateBlunder, undefined);

  assert.equal(
    classifyMistakeCategory({
      beforeFen: startFen,
      ply: 20,
      cpLoss: 900,
      isMateAgainstMover: false,
      leftPieceHanging: true,
    }),
    'hanging-piece'
  );
  assert.equal(
    classifyMistakeCategory({
      beforeFen: startFen,
      ply: 20,
      cpLoss: 900,
      isMateAgainstMover: false,
      leftPieceHanging: false,
    }),
    'missed-tactic'
  );
  assert.equal(
    classifyMistakeCategory({
      beforeFen: startFen,
      ply: 20,
      cpLoss: 1000,
      isMateAgainstMover: true,
    }),
    'king-safety'
  );
  assert.equal(
    classifyMistakeCategory({ beforeFen: endgameFen, ply: 40, cpLoss: 250 }),
    'endgame'
  );
  assert.equal(
    classifyMistakeCategory({ beforeFen: startFen, ply: 8, cpLoss: 160, leftPieceHanging: false }),
    'opening'
  );
  assert.equal(
    classifyMistakeCategory({ beforeFen: startFen, ply: 22, cpLoss: 90, leftPieceHanging: false }),
    'positional'
  );
});

test('normalizeSpacedState: resets unproven legacy isMastered records while preserving proven SM-2 mastery', () => {
  const t0 = 1_700_000_000_000;
  const DAY = 24 * 60 * 60 * 1000;

  // Legacy pre-SM-2 record: solved twice rapidly in old version, no streak/intervalDays stored
  const migratedLegacy = normalizeSpacedState(
    {
      solveCount: 2,
      failCount: 0,
      isMastered: true,
      lastPracticedAt: t0,
    },
    t0
  );
  assert.equal(migratedLegacy.isMastered, false);
  assert.equal(migratedLegacy.streak, 0);
  assert.equal(migratedLegacy.intervalDays, 0);
  assert.equal(migratedLegacy.nextReviewAt, t0);
  assert.equal(migratedLegacy.solveCount, 2);

  // Genuine SM-2 mastered record (streak >= 3 && intervalDays >= 7) stays mastered
  const provenMastered = normalizeSpacedState(
    {
      solveCount: 3,
      failCount: 0,
      streak: 3,
      intervalDays: 10,
      easeFactor: 2.6,
      nextReviewAt: t0 + 10 * DAY,
      isMastered: true,
    },
    t0
  );
  assert.equal(provenMastered.isMastered, true);
  assert.equal(provenMastered.streak, 3);
  assert.equal(provenMastered.intervalDays, 10);
});

test('parsePgnGames: parses multi-game PGN, strips comments/clocks/NAGs/variations, handles headerless & short inputs', () => {
  const multiPgn = `
[Event "Lichess Blitz"]
[Site "https://lichess.org/AbCdEf12"]
[Date "2026.11.20"]
[White "Necdet"]
[Black "OpponentA"]
[Result "1-0"]
[ECO "C50"]

1. e4 { [%clk 0:03:00] } 1... e5 $1 (1... c5 2. Nf3) 2. Nf3 Nc6 3. Bc4 Bc5 1-0

[Event "Headerless Copy"]
[White "Player2"]
[Black "Necdet"]
[Result "0-1"]

1. d4 d5 2. c4 e6 3. Nc3 Nf6 0-1
`;

  const games = parsePgnGames(multiPgn, 5, 1_700_000_000_000);
  assert.equal(games.length, 2);
  assert.equal(games[0].externalGameId, 'lichess_AbCdEf12');
  assert.equal(games[0].moves.length, 6);
  assert.equal(games[0].moves[0].san, 'e4');
  assert.equal(games[0].moves[5].san, 'Bc5');
  assert.equal(resolvePlayerColor(games[0], 'necdet', 'black'), 'white');
  assert.equal(resolveGameResultForPlayer(games[0].result, 'white'), 'win');

  assert.equal(resolvePlayerColor(games[1], 'necdet', 'white'), 'black');
  assert.equal(resolveGameResultForPlayer(games[1].result, 'black'), 'win');

  // Headerless raw moves work too
  const headerless = parsePgnGames('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  assert.equal(headerless.length, 1);
  assert.equal(headerless[0].moves.length, 6);

  // Too short (<4 plies) or garbage returns empty
  assert.equal(parsePgnGames('1. e4 e5').length, 0);
  assert.equal(parsePgnGames('not valid pgn moves xyz').length, 0);
});

test('buildDiagnosisProfile: ranks top 2-3 recurring weaknesses and detects improving vs worsening recurrence trends', () => {
  const baseCats = {
    'hanging-piece': 0,
    'missed-tactic': 0,
    opening: 0,
    'king-safety': 0,
    endgame: 0,
    positional: 0,
  };

  // 4 games: older 2 had 2 hanging-piece each, recent 2 had 0 hanging-piece -> 'improving'
  // while opening mistakes rose from 0 to 1 -> 'worsening'
  const games = [
    {
      id: 'g4',
      playedAt: 4000,
      openingName: 'Sicilya Savunması',
      accuracyPercent: 86,
      blunderCount: 0,
      mistakeCount: 1,
      categoryCounts: { ...baseCats, opening: 1 },
    },
    {
      id: 'g3',
      playedAt: 3000,
      openingName: 'Sicilya Savunması',
      accuracyPercent: 82,
      blunderCount: 0,
      mistakeCount: 1,
      categoryCounts: { ...baseCats, opening: 1 },
    },
    {
      id: 'g2',
      playedAt: 2000,
      openingName: 'İtalyan Açılışı',
      accuracyPercent: 68,
      blunderCount: 2,
      mistakeCount: 0,
      categoryCounts: { ...baseCats, 'hanging-piece': 2 },
    },
    {
      id: 'g1',
      playedAt: 1000,
      openingName: 'İtalyan Açılışı',
      accuracyPercent: 64,
      blunderCount: 2,
      mistakeCount: 0,
      categoryCounts: { ...baseCats, 'hanging-piece': 2 },
    },
  ];

  const blunders = [
    {
      openingName: 'Sicilya Savunması',
      category: 'opening' as const,
      occurrenceCount: 2,
      isMastered: false,
      nextReviewAt: 1000,
    },
  ];

  const profile = buildDiagnosisProfile(games, blunders, 5000);
  assert.equal(profile.analyzedGameCount, 4);
  assert.equal(profile.averageAccuracy, 75);
  assert.equal(profile.overallTrend, 'improving');
  assert.equal(profile.topWeaknesses[0].category, 'hanging-piece');
  assert.equal(profile.topWeaknesses[0].trend, 'improving');
  assert.equal(profile.topWeaknesses[1].category, 'opening');
  assert.equal(profile.topWeaknesses[1].trend, 'worsening');
  assert.equal(profile.problemOpenings[0].openingName, 'Sicilya Savunması');
});

test('buildDailyTrainingPlan: generates 10-min starter plan on cold start and personalized SM-2 + weakness plan when data exists', () => {
  const t0 = 1_700_000_000_000;

  // Cold start: 0 games, 0 blunders
  const starter = buildDailyTrainingPlan({
    games: [],
    blunders: [],
    dailyOpeningName: 'İtalyan Açılışı',
    dailyGambitName: 'Muzio Gambiti',
    now: t0,
  });
  assert.equal(starter.mode, 'starter');
  assert.equal(starter.totalMinutes, 10);
  assert.equal(starter.steps.length, 3);
  assert.equal(
    starter.steps.reduce((s, st) => s + st.minutes, 0),
    10
  );
  assert.equal(starter.steps[0].targetSubTab, 'diagnosis');

  // Personalized mode with due endgame blunders
  const personalized = buildDailyTrainingPlan({
    games: [
      {
        id: 'g1',
        playedAt: t0 - 1000,
        openingName: 'Vezir Gambiti',
        accuracyPercent: 74,
        blunderCount: 1,
        mistakeCount: 1,
        categoryCounts: {
          'hanging-piece': 0,
          'missed-tactic': 0,
          opening: 0,
          'king-safety': 0,
          endgame: 2,
          positional: 0,
        },
      },
    ],
    blunders: [
      {
        openingName: 'Vezir Gambiti',
        category: 'endgame',
        occurrenceCount: 2,
        isMastered: false,
        nextReviewAt: t0 - 500,
      },
    ],
    dailyOpeningName: 'İtalyan Açılışı',
    dailyGambitName: 'Muzio Gambiti',
    now: t0,
  });
  assert.equal(personalized.mode, 'personalized');
  assert.equal(personalized.dueBlunderCount, 1);
  assert.equal(personalized.recurringBlunderCount, 1);
  assert.equal(personalized.steps[0].targetSubTab, 'blunders');
  assert.equal(personalized.steps[1].targetTab, 'academy');
  assert.equal(personalized.steps[1].targetSubTab, 'endgame');
  assert.equal(personalized.steps[2].targetTab, 'free');
});

test('LocalUserRepository.saveBlunder: idempotent for same gameId, increments recurrence across distinct games', () => {
  const map = new Map<string, string>();
  const memStorage: KeyValueStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };

  const repo = new LocalUserRepository(memStorage, 'necdet');
  const t0 = 1_700_000_000_000;
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
  const baseInput = {
    fen,
    historyMoves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'],
    playedSan: 'Nd4',
    bestMoveSan: 'Nf6',
    cpLoss: 260,
    openingName: 'İtalyan Açılışı',
    explanation: 'Piyonu korumasız bıraktı.',
    source: 'pgn' as const,
  };

  // 1. First save from pgn_game_1
  const created = repo.saveBlunder({ ...baseInput, gameId: 'pgn_game_1' }, t0);
  assert.equal(created.occurrenceCount, 1);
  assert.deepEqual(created.sourceGameIds, ['pgn_game_1']);

  // Solve once (not yet mastered) and verify re-saving from same pgn_game_1 does not reset streak or increment count
  const afterOneSolve = repo.recordBlunderAttempt(created.id, true, 1500, t0 + 1000);
  assert.ok(afterOneSolve);
  assert.equal(afterOneSolve.streak, 1);
  assert.equal(afterOneSolve.isMastered, false);

  const reanalyzedEarly = repo.saveBlunder(
    { ...baseInput, gameId: 'pgn_game_1', explanation: 'Güncel açıklama' },
    t0 + 2000
  );
  assert.equal(reanalyzedEarly.occurrenceCount, 1);
  assert.deepEqual(reanalyzedEarly.sourceGameIds, ['pgn_game_1']);
  assert.equal(reanalyzedEarly.streak, 1);
  assert.equal(reanalyzedEarly.lastOccurredAt, t0);
  assert.equal(reanalyzedEarly.nextReviewAt, afterOneSolve.nextReviewAt);
  assert.equal(reanalyzedEarly.explanation, 'Güncel açıklama');

  // Solve twice more -> mastered (streak === 3), then re-save from same pgn_game_1 -> still mastered & count === 1
  const s2 = repo.recordBlunderAttempt(created.id, true, 1200, t0 + 10_000);
  const s3 = repo.recordBlunderAttempt(created.id, true, 1100, t0 + 20_000);
  assert.ok(s2 && s3);
  assert.equal(s3.isMastered, true);
  assert.equal(s3.streak, 3);

  const reanalyzedMastered = repo.saveBlunder({ ...baseInput, gameId: 'pgn_game_1' }, t0 + 30_000);
  assert.equal(reanalyzedMastered.occurrenceCount, 1);
  assert.equal(reanalyzedMastered.isMastered, true);
  assert.equal(reanalyzedMastered.streak, 3);
  assert.equal(reanalyzedMastered.nextReviewAt, s3.nextReviewAt);

  // 2. Saving same mistake from a DIFFERENT game increments recurrence & pulls SM-2 review back
  const tNewGame = t0 + 50_000;
  const fromSecondGame = repo.saveBlunder({ ...baseInput, gameId: 'pgn_game_2' }, tNewGame);
  assert.equal(fromSecondGame.occurrenceCount, 2);
  assert.deepEqual(fromSecondGame.sourceGameIds, ['pgn_game_1', 'pgn_game_2']);
  assert.equal(fromSecondGame.isMastered, false);
  assert.equal(fromSecondGame.streak, 0);
  assert.equal(fromSecondGame.lastOccurredAt, tNewGame);
  assert.ok(fromSecondGame.nextReviewAt <= tNewGame);

  // 3. Saving without gameId (e.g. live board/coach session) increments occurrenceCount normally
  const fromLiveSession = repo.saveBlunder({ ...baseInput, source: 'free-board' }, tNewGame + 5000);
  assert.equal(fromLiveSession.occurrenceCount, 3);
  assert.deepEqual(fromLiveSession.sourceGameIds, ['pgn_game_1', 'pgn_game_2']);
});

test('LocalUserRepository: multi-user storage isolation, daily checklist, clearSnapshot, and mutation hooks', () => {
  const map = new Map<string, string>();
  const memStorage: KeyValueStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };

  const repo = new LocalUserRepository(memStorage);
  const events: Array<{ slice: RepositorySlice; userId: string }> = [];
  repo.setMutationHandler((slice, userId) => {
    events.push({ slice, userId });
  });

  const t0 = 1_700_000_000_000;
  // Guest saves data
  repo.saveBlunder(
    {
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      historyMoves: ['e4', 'e5', 'Nf3', 'Nc6'],
      playedSan: 'Bb5',
      bestMoveSan: 'd4',
      openingName: 'İspanyol Açılışı',
      explanation: 'Test guest blunder',
      gameId: 'guest_g1',
    },
    t0
  );
  repo.setDailyCompletedSteps('2026-11-28', ['step-1']);
  assert.equal(repo.hasAnyData('local-guest'), true);

  // Switch to user-a: should start isolated with 0 guest leakage until explicitly merged
  repo.setActiveUser('user-a');
  assert.equal(repo.getBlunders().length, 0);
  assert.deepEqual(repo.getDailyCompletedSteps('2026-11-28'), []);

  repo.toggleFavoriteOpeningId('italian_game');
  assert.equal(repo.hasAnyData('user-a'), true);

  // Switch to user-b: isolated from both user-a and local-guest
  repo.setActiveUser('user-b');
  assert.deepEqual(repo.getFavoriteOpeningIds(), []);

  // Clear user-a on shared-PC sign out without disturbing local-guest
  repo.clearSnapshot('user-a');
  assert.equal(repo.hasAnyData('user-a'), false);
  assert.equal(repo.hasAnyData('local-guest'), true);
  assert.deepEqual(events, [
    { slice: 'blunders', userId: 'local-guest' },
    { slice: 'profile', userId: 'local-guest' },
    { slice: 'profile', userId: 'user-a' },
  ]);
});

test('mergeUserDataSnapshots & stripUndefinedDeep: deduplicates cleanly without inflating counts or losing SM-2 mastery', () => {
  const t0 = 1_700_000_000_000;
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';

  const sanitized = stripUndefinedDeep({
    zero: 0,
    flag: false,
    empty: null,
    missing: undefined,
    nested: [{ keep: 'ok', drop: undefined }],
  });
  assert.equal('missing' in sanitized, false);
  assert.equal('drop' in sanitized.nested[0], false);
  assert.equal(sanitized.zero, 0);
  assert.equal(sanitized.flag, false);
  assert.equal(sanitized.empty, null);

  const cloud: UserDataSnapshot = {
    blunders: [
      {
        id: 'b_cloud',
        userId: 'uid_necdet',
        fen,
        historyMoves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'],
        playedSan: 'Nd4',
        bestMoveSan: 'Nf6',
        cpLoss: 250,
        openingName: 'İtalyan Açılışı',
        explanation: 'Buluttaki kayıt',
        category: 'hanging-piece',
        source: 'pgn',
        sourceGameIds: ['g1'],
        occurrenceCount: 1,
        createdAt: t0,
        lastOccurredAt: t0,
        streak: 3,
        intervalDays: 12,
        easeFactor: 2.6,
        nextReviewAt: t0 + 12 * 86_400_000,
        isMastered: true,
        solveCount: 3,
        failCount: 0,
        lastPracticedAt: t0 + 5000,
        lastSolveMs: 1200,
      },
    ],
    games: [
      {
        id: 'g1',
        userId: 'uid_necdet',
        source: 'pgn',
        playedAt: t0,
        analyzedAt: t0 + 1000,
        playerColor: 'black',
        openingName: 'İtalyan Açılışı',
        accuracyPercent: 78,
        totalMoves: 20,
        blunderCount: 1,
        mistakeCount: 0,
        categoryCounts: {
          'hanging-piece': 1,
          'missed-tactic': 0,
          opening: 0,
          'king-safety': 0,
          endgame: 0,
          positional: 0,
        },
      },
    ],
    favoriteOpeningIds: ['italian_game'],
    dailyCompleted: { dateKey: '2026-11-28', stepIds: ['step-sm2'] },
  };

  // Guest/local copy had same game g1 blunder (unsolved locally) + one brand new game g2 blunder
  const local: UserDataSnapshot = {
    blunders: [
      {
        ...cloud.blunders[0],
        id: 'b_local',
        userId: 'local-guest',
        sourceGameIds: ['g1'],
        streak: 0,
        intervalDays: 0,
        nextReviewAt: t0,
        isMastered: false,
        solveCount: 0,
        failCount: 0,
        lastPracticedAt: undefined,
        lastSolveMs: undefined,
      },
    ],
    games: [
      { ...cloud.games[0], userId: 'local-guest', analyzedAt: t0 + 500 },
    ],
    favoriteOpeningIds: ['sicilian_defense', 'italian_game'],
    dailyCompleted: { dateKey: '2026-11-28', stepIds: ['step-weakness'] },
  };

  const merged = mergeUserDataSnapshots(cloud, local, 'uid_necdet');
  assert.equal(merged.blunders.length, 1);
  assert.equal(merged.blunders[0].occurrenceCount, 1);
  assert.deepEqual(merged.blunders[0].sourceGameIds, ['g1']);
  assert.equal(merged.blunders[0].isMastered, true);
  assert.equal(merged.blunders[0].streak, 3);
  assert.equal(merged.blunders[0].userId, 'uid_necdet');
  assert.equal(merged.games.length, 1);
  assert.deepEqual(merged.favoriteOpeningIds, ['italian_game', 'sicilian_defense']);
  assert.deepEqual(merged.dailyCompleted, {
    dateKey: '2026-11-28',
    stepIds: ['step-sm2', 'step-weakness'],
  });
});

test('coachAnalytics: computes study streak, color split, phase breakdown, spotlight blunder, auto-completion & narrative', () => {
  const fixedNow = new Date(2026, 11, 1, 18, 0, 0).getTime(); // 2026-12-01 local
  const streak = computeStudyStreak(['2026-11-29', '2026-11-30', '2026-12-01'], fixedNow);
  assert.equal(streak.currentStreak, 3);
  assert.equal(streak.totalActiveDays, 3);
  assert.equal(streak.last7Days.length, 7);
  assert.equal(streak.last7Days[6].isToday, true);
  assert.equal(streak.last7Days[6].active, true);

  // Yesterday-only keeps streak alive, broken streak resets to 0
  assert.equal(computeStudyStreak(['2026-11-29', '2026-11-30'], fixedNow).currentStreak, 2);
  assert.equal(computeStudyStreak(['2026-11-28'], fixedNow).currentStreak, 0);

  const sampleGames = [
    {
      id: 'g_w1',
      userId: 'u1',
      source: 'pgn' as const,
      playedAt: fixedNow - 10_000,
      analyzedAt: fixedNow - 5_000,
      playerColor: 'white' as const,
      openingName: 'İtalyan Açılışı',
      result: 'win' as const,
      accuracyPercent: 84,
      totalMoves: 25,
      blunderCount: 1,
      mistakeCount: 0,
      categoryCounts: {
        'hanging-piece': 1,
        'missed-tactic': 0,
        opening: 0,
        'king-safety': 0,
        endgame: 0,
        positional: 0,
      },
    },
    {
      id: 'g_b1',
      userId: 'u1',
      source: 'pgn' as const,
      playedAt: fixedNow - 5_000,
      analyzedAt: fixedNow - 1_000,
      playerColor: 'black' as const,
      openingName: 'Sicilya Savunması',
      result: 'loss' as const,
      accuracyPercent: 66,
      totalMoves: 22,
      blunderCount: 2,
      mistakeCount: 1,
      categoryCounts: {
        'hanging-piece': 1,
        'missed-tactic': 0,
        opening: 2,
        'king-safety': 0,
        endgame: 0,
        positional: 0,
      },
    },
  ];

  const colorSplit = computeColorSplit(sampleGames);
  assert.equal(colorSplit.white.avgAccuracy, 84);
  assert.equal(colorSplit.black.avgAccuracy, 66);
  assert.equal(colorSplit.black.mistakesPerGame, 3);

  const phases = computeGamePhaseBreakdown(sampleGames, []);
  assert.equal(phases.total, 4);
  assert.equal(phases.weakestPhase?.phase, 'opening');

  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
  const spotlight = pickSpotlightBlunder(
    [
      {
        id: 'bl_1',
        userId: 'u1',
        fen,
        historyMoves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'],
        playedSan: 'Nd4',
        bestMoveSan: 'Nf6',
        cpLoss: 240,
        openingName: 'İtalyan Açılışı',
        explanation: 'At f6 gelişimi bekleniyordu.',
        category: 'hanging-piece',
        source: 'pgn',
        sourceGameIds: ['g_b1'],
        occurrenceCount: 2,
        createdAt: fixedNow - 2000,
        lastOccurredAt: fixedNow - 1000,
        nextReviewAt: fixedNow - 100,
        intervalDays: 0,
        easeFactor: 2.5,
        streak: 0,
        solveCount: 0,
        failCount: 0,
        isMastered: false,
      },
    ],
    fixedNow
  );
  assert.ok(spotlight);
  assert.equal(spotlight.orientation, 'black');
  assert.deepEqual(spotlight.playedArrow, ['c6', 'd4', 'red']);
  assert.deepEqual(spotlight.bestArrow, ['g8', 'f6', 'green']);

  const plan = buildDailyTrainingPlan({
    games: sampleGames,
    blunders: [spotlight.blunder],
    dailyOpeningName: 'İtalyan Açılışı',
    dailyGambitName: 'Muzio Gambiti',
    now: fixedNow,
  });
  const autoDone = computeAutoCompletedStepIds(plan, {
    dateKey: plan.dateKey,
    blundersSolved: 3,
    gamesAnalyzed: 1,
    practiceGamesPlayed: 1,
  });
  assert.ok(autoDone.includes('step-sm2-review'));
  assert.ok(autoDone.includes('step-apply-practice'));

  const rx = getCoachingPrescription('hanging-piece');
  assert.equal(rx.howToFixSteps.length, 3);

  const narrative = buildCoachNarrative({
    displayName: 'Necdet',
    diagnosis: plan.diagnosis,
    colorSplit,
    phaseBreakdown: phases,
    dueBlunderCount: 1,
  });
  assert.ok(narrative.body.includes('Necdet'));
  assert.ok(narrative.body.includes('Siyah'));
});

test('LocalUserRepository & mergeUserDataSnapshots: automatically tracks and merges activityDates and dailyActivity', () => {
  const map = new Map<string, string>();
  const memStorage: KeyValueStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };

  const repo = new LocalUserRepository(memStorage, 'necdet');
  const t0 = new Date(2026, 11, 1, 14, 0, 0).getTime();
  const saved = repo.saveBlunder(
    {
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
      historyMoves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'],
      playedSan: 'Nd4',
      bestMoveSan: 'Nf6',
      openingName: 'İtalyan Açılışı',
      explanation: 'Test',
      gameId: 'g1',
    },
    t0
  );
  repo.recordBlunderAttempt(saved.id, true, 1200, t0 + 1000);
  repo.saveAnalyzedGame({
    id: 'g1',
    source: 'pgn',
    playedAt: t0,
    analyzedAt: t0 + 2000,
    playerColor: 'black',
    openingName: 'İtalyan Açılışı',
    accuracyPercent: 80,
    totalMoves: 20,
    blunderCount: 1,
    mistakeCount: 0,
    categoryCounts: {
      'hanging-piece': 1,
      'missed-tactic': 0,
      opening: 0,
      'king-safety': 0,
      endgame: 0,
      positional: 0,
    },
  });
  repo.recordPracticeSession(t0 + 3000);

  const daily = repo.getDailyActivity('2026-12-01');
  assert.equal(daily.blundersSolved, 1);
  assert.equal(daily.gamesAnalyzed, 1);
  assert.equal(daily.practiceGamesPlayed, 1);
  assert.deepEqual(repo.getActivityDates(), ['2026-12-01']);

  const cloud: UserDataSnapshot = {
    blunders: [],
    games: [],
    favoriteOpeningIds: [],
    dailyCompleted: null,
    activityDates: ['2026-11-30'],
    dailyActivity: {
      dateKey: '2026-12-01',
      blundersSolved: 2,
      gamesAnalyzed: 0,
      practiceGamesPlayed: 0,
    },
  };
  const merged = mergeUserDataSnapshots(cloud, repo.exportSnapshot(), 'necdet');
  assert.deepEqual(merged.activityDates, ['2026-11-30', '2026-12-01']);
  assert.deepEqual(merged.dailyActivity, {
    dateKey: '2026-12-01',
    blundersSolved: 2,
    gamesAnalyzed: 1,
    practiceGamesPlayed: 1,
  });
});

test('Phase 2 deep-linking & Lichess profile sync: matchOpeningEntryByName and repository lichessUsername isolation', () => {
  const catalog = [
    { name: 'Italian Game', nameTr: 'İtalyan Açılışı', plyCount: 6, popularity: 100 },
    {
      name: 'Italian Game: Giuoco Pianissimo',
      nameTr: 'İtalyan Açılışı: Giuoco Pianissimo',
      plyCount: 10,
      popularity: 60,
    },
    { name: 'Sicilian Defense', nameTr: 'Sicilya Savunması', plyCount: 2, popularity: 200 },
    {
      name: 'Banned Line',
      nameTr: 'Yasaklı Hat',
      plyCount: 4,
      popularity: 999,
      isBanned: true,
    },
  ];

  // Exact Turkish match
  assert.equal(
    matchOpeningEntryByName(catalog, 'İtalyan Açılışı: Giuoco Pianissimo')?.name,
    'Italian Game: Giuoco Pianissimo'
  );
  // Base-name fallback when subvariant label differs
  assert.equal(
    matchOpeningEntryByName(catalog, 'İtalyan Açılışı: Bilinmeyen Alt Varyant')?.name,
    'Italian Game'
  );
  // Ignores banned lines
  assert.equal(matchOpeningEntryByName(catalog, 'Yasaklı Hat'), null);

  // Per-user Lichess username isolation + cloud snapshot merge
  const map = new Map<string, string>();
  const storage: KeyValueStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
  const repo = new LocalUserRepository(storage);
  repo.setLichessUsername('guest_player');
  assert.equal(repo.getLichessUsername(), 'guest_player');

  repo.setActiveUser('uid_necdet');
  assert.equal(repo.getLichessUsername(), '');
  repo.setLichessUsername('necdet_chess');
  assert.equal(repo.getLichessUsername(), 'necdet_chess');

  const cloudSnap: UserDataSnapshot = {
    blunders: [],
    games: [],
    favoriteOpeningIds: [],
    dailyCompleted: null,
    lichessUsername: 'old_handle',
  };
  const merged = mergeUserDataSnapshots(cloudSnap, repo.exportSnapshot('uid_necdet'), 'uid_necdet');
  assert.equal(merged.lichessUsername, 'necdet_chess');
});
