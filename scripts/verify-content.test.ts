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
