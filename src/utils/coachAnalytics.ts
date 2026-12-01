import { Chess } from 'chess.js';
import {
  isDueForReview,
  MISTAKE_CATEGORY_META,
  type MistakeCategory,
} from './spacedRepetition.ts';
import type { AnalyzedGameSummary, UserBlunderRecord } from '../services/userRepository.ts';
import type { DailyActivityStats } from './userDataMerge.ts';
import type { DailyTrainingPlan } from './dailyPlan.ts';
import type { PlayerDiagnosisProfile } from './gameDiagnosis.ts';

export interface StreakDayEntry {
  dateKey: string;
  shortLabel: string;
  active: boolean;
  isToday: boolean;
}

export interface StudyStreakSummary {
  currentStreak: number;
  totalActiveDays: number;
  last7Days: StreakDayEntry[];
}

export interface ColorPerfStats {
  count: number;
  avgAccuracy: number | null;
  mistakesPerGame: number | null;
  wins: number;
  draws: number;
  losses: number;
}

export interface ColorSplitSummary {
  white: ColorPerfStats;
  black: ColorPerfStats;
}

export type GamePhaseKey = 'opening' | 'middlegame' | 'endgame';

export interface GamePhaseItem {
  phase: GamePhaseKey;
  label: string;
  count: number;
  percent: number;
}

export interface GamePhaseBreakdown {
  total: number;
  phases: GamePhaseItem[];
  weakestPhase: GamePhaseItem | null;
}

export interface CoachingPrescription {
  whyItHappens: string;
  howToFixSteps: string[];
  habitChecklist: string;
}

export interface SpotlightBlunder {
  blunder: UserBlunderRecord;
  orientation: 'white' | 'black';
  playedArrow: [string, string, string?] | null;
  bestArrow: [string, string, string?] | null;
  isDue: boolean;
}

export interface CoachNarrative {
  headline: string;
  body: string;
}

const WEEKDAY_LABELS_TR = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];

function formatLocalDate(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function computeStudyStreak(
  activityDates: string[],
  now: number = Date.now()
): StudyStreakSummary {
  const activeSet = new Set(activityDates.filter((d) => typeof d === 'string' && d.length >= 10));
  const base = new Date(now);
  const y = base.getFullYear();
  const m = base.getMonth();
  const day = base.getDate();

  const todayKey = formatLocalDate(new Date(y, m, day));
  const yesterdayKey = formatLocalDate(new Date(y, m, day - 1));

  // Consecutive streak stays alive if user worked today OR yesterday
  let currentStreak = 0;
  let cursorOffset = activeSet.has(todayKey) ? 0 : activeSet.has(yesterdayKey) ? 1 : -1;
  if (cursorOffset !== -1) {
    while (true) {
      const key = formatLocalDate(new Date(y, m, day - cursorOffset));
      if (!activeSet.has(key)) break;
      currentStreak += 1;
      cursorOffset += 1;
    }
  }

  const last7Days: StreakDayEntry[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    const dt = new Date(y, m, day - offset);
    const key = formatLocalDate(dt);
    last7Days.push({
      dateKey: key,
      shortLabel: WEEKDAY_LABELS_TR[dt.getDay()],
      active: activeSet.has(key),
      isToday: offset === 0,
    });
  }

  return {
    currentStreak,
    totalActiveDays: activeSet.size,
    last7Days,
  };
}

function summarizeColorSide(sideGames: AnalyzedGameSummary[]): ColorPerfStats {
  if (sideGames.length === 0) {
    return {
      count: 0,
      avgAccuracy: null,
      mistakesPerGame: null,
      wins: 0,
      draws: 0,
      losses: 0,
    };
  }

  const accs = sideGames
    .map((g) => g.accuracyPercent)
    .filter((a): a is number => a !== null);
  const avgAccuracy =
    accs.length > 0 ? Math.round(accs.reduce((sum, a) => sum + a, 0) / accs.length) : null;

  const totalErr = sideGames.reduce((sum, g) => sum + g.blunderCount + g.mistakeCount, 0);
  const mistakesPerGame = Number((totalErr / sideGames.length).toFixed(1));

  let wins = 0;
  let draws = 0;
  let losses = 0;
  for (const g of sideGames) {
    if (g.result === 'win') wins += 1;
    else if (g.result === 'draw') draws += 1;
    else if (g.result === 'loss') losses += 1;
  }

  return {
    count: sideGames.length,
    avgAccuracy,
    mistakesPerGame,
    wins,
    draws,
    losses,
  };
}

export function computeColorSplit(games: AnalyzedGameSummary[]): ColorSplitSummary {
  return {
    white: summarizeColorSide(games.filter((g) => g.playerColor === 'white')),
    black: summarizeColorSide(games.filter((g) => g.playerColor === 'black')),
  };
}

export function computeGamePhaseBreakdown(
  games: AnalyzedGameSummary[],
  blunders: UserBlunderRecord[]
): GamePhaseBreakdown {
  let opening = 0;
  let middlegame = 0;
  let endgame = 0;

  if (games.length > 0) {
    for (const g of games) {
      opening += g.categoryCounts.opening || 0;
      endgame += g.categoryCounts.endgame || 0;
      middlegame +=
        (g.categoryCounts['hanging-piece'] || 0) +
        (g.categoryCounts['missed-tactic'] || 0) +
        (g.categoryCounts['king-safety'] || 0) +
        (g.categoryCounts.positional || 0);
    }
  } else {
    for (const b of blunders) {
      const occ = b.occurrenceCount || 1;
      if (b.category === 'opening') opening += occ;
      else if (b.category === 'endgame') endgame += occ;
      else middlegame += occ;
    }
  }

  const total = opening + middlegame + endgame;
  const pct = (count: number) => (total > 0 ? Math.round((count / total) * 100) : 0);

  const phases: GamePhaseItem[] = [
    { phase: 'opening', label: 'Açılış', count: opening, percent: pct(opening) },
    { phase: 'middlegame', label: 'Oyun Ortası', count: middlegame, percent: pct(middlegame) },
    { phase: 'endgame', label: 'Oyunsonu', count: endgame, percent: pct(endgame) },
  ];

  const nonZero = phases.filter((p) => p.count > 0).sort((a, b) => b.count - a.count);
  return {
    total,
    phases,
    weakestPhase: nonZero[0] ?? null,
  };
}

const PRESCRIPTIONS: Record<MistakeCategory, CoachingPrescription> = {
  'hanging-piece': {
    whyItHappens:
      'Hamle yaparken yalnızca kendi fikrine odaklanıp rakibin son hamlesinin hangi taşını hedeflediğini veya taşının korumasız kaldığını kontrol etmeden oynuyorsun.',
    howToFixSteps: [
      'Her hamleden önce 3 saniye dur: Rakibin bir sonraki hamlede bedava alabileceği taş var mı?',
      'Hata Defterindeki boşta taş pozisyonlarını 2 gün üst üste hızlı ve doğru çöz.',
      'Serbest Oyun’da maç yaparken taş koyduğun karenin en az bir taş veya piyon tarafından korunduğundan emin ol.',
    ],
    habitChecklist: 'Elini taşa götürmeden sor: "Bu taşa şu an kim bakıyor?"',
  },
  'missed-tactic': {
    whyItHappens:
      'Rakip taşları tek hizada (açmaz/şiş) veya çatal karesinde savunmasızken aday hamleler arasında zorlayıcı devam yollarını yeterince erken taramıyorsun.',
    howToFixSteps: [
      'Her konumda önce zorlayıcı 3 hamleyi say: Şah çekişler → Taş alışlar → Çift tehditler.',
      'Tuzak & Teşhis bölümünden taktik serilerini günde 5 dakika zaman baskısı olmadan çöz.',
      'Kendi maçında kaçırdığın taktikleri ertesi gün SM-2 tekrarında ilk denemede bulmaya çalış.',
    ],
    habitChecklist: 'Aday hamle sıran: Şah → Alış → Tehdit.',
  },
  opening: {
    whyItHappens:
      'Açılışın erken hamlelerinde ana gelişim ilkesini veya rakibin erken tehdidini bilmeden ezber dışı pasif/riskli hamlelere giriyorsun.',
    howToFixSteps: [
      'Sorun yaşadığın açılışı Açılış Okulu ağacında "▶ İzle" moduyla ilk 8 hamleye kadar izle.',
      'Aynı açılışta iki kez hata yaptıysan rakibin yan devam yolunun neden güçlü olduğunu Koç panelinden kontrol et.',
      'Önce merkez kontrolü → hafif taş gelişimi → rok sırasını bozma.',
    ],
    habitChecklist: 'İlk 10 hamlede aynı taşla iki kez oynamadan önce rok at.',
  },
  'king-safety': {
    whyItHappens:
      'Şahını merkezde gereğinden fazla bekletiyor ya da rok attıktan sonra şah önündeki piyon siperini erken sürerek rakibe mat ağı açıyorsun.',
    howToFixSteps: [
      'Açık merkez konumlarında ilk iş rok at; rok gecikiyorsa merkezde piyon fırtınası/değişim açma.',
      'Akademi → Oyun Ortası bölümündeki şah kanadı savunma ve saldırı senaryolarını çalış.',
      'Rakip vezir + bir hafif taş şah kanadına yöneldiğinde savunmaya aktif taş çağır.',
    ],
    habitChecklist: 'Şah önü piyonları (f-g-h) mecbur kalmadıkça sürme.',
  },
  endgame: {
    whyItHappens:
      'Taşlar azaldığında şahını oyuna sokmakta geç kalıyor veya piyon geçirme/kare kuralı hesaplamasında kritik tempo kaybediyorsun.',
    howToFixSteps: [
      'Akademi → Oyunsonu bölümünden opozisyon, kare kuralı ve kale sonları derslerini sırayla tamamla.',
      'Oyunsonuna girerken şahı mümkün olan en kısa yoldan merkeze ve geçer piyona yaklaştır.',
      'Piyon finalinde hamle yapmadan önce kimin "opozisyonu" aldığını say.',
    ],
    habitChecklist: 'Vezirler değişildiği an şah bir saldırı taşıdır: Merkeze yürü!',
  },
  positional: {
    whyItHappens:
      'Anlık taktik tehlike olmadığında plan kurmakta zorlanıyor, en kötü durumdaki taşını iyileştirmek yerine amaçsız hamlelerle pozisyonu zayıflatıyorsun.',
    howToFixSteps: [
      'Akademi → Strateji Rehberi içindeki en kötü taş ve zayıf kare örneklerini incele.',
      'Taktik yoksa kendine şu soruyu sor: "Tahtadaki en pasif taşımı hangi kareye taşırım?"',
      'İleri piyon sürmeden önce geride kalacak zayıf kareleri kontrol et.',
    ],
    habitChecklist: 'Plansınsan en pasif taşını bul ve oyuna sok.',
  },
};

export function getCoachingPrescription(category: MistakeCategory): CoachingPrescription {
  return PRESCRIPTIONS[category];
}

function resolveMoveArrow(
  fen: string,
  san: string | undefined,
  brush: 'red' | 'green'
): [string, string, string?] | null {
  if (!fen || !san) return null;
  const cleaned = san.trim();
  if (!cleaned) return null;
  try {
    const chess = new Chess(fen);
    let mv = chess.move(cleaned);
    if (!mv) {
      mv = chess.move(cleaned.replace(/[+#!?]+$/g, ''));
    }
    if (!mv) return null;
    return [mv.from, mv.to, brush];
  } catch {
    return null;
  }
}

export function pickSpotlightBlunder(
  blunders: UserBlunderRecord[],
  now: number = Date.now()
): SpotlightBlunder | null {
  if (blunders.length === 0) return null;

  const ranked = [...blunders].sort((a, b) => {
    const aDue = isDueForReview(a, now) ? 1 : 0;
    const bDue = isDueForReview(b, now) ? 1 : 0;
    if (aDue !== bDue) return bDue - aDue;
    if (a.occurrenceCount !== b.occurrenceCount) return b.occurrenceCount - a.occurrenceCount;
    const aLoss = a.cpLoss ?? 0;
    const bLoss = b.cpLoss ?? 0;
    if (aLoss !== bLoss) return bLoss - aLoss;
    return b.lastOccurredAt - a.lastOccurredAt;
  });

  const blunder = ranked[0];
  const turn = blunder.fen.split(' ')[1];
  const orientation: 'white' | 'black' = turn === 'b' ? 'black' : 'white';

  return {
    blunder,
    orientation,
    playedArrow: resolveMoveArrow(blunder.fen, blunder.playedSan, 'red'),
    bestArrow: resolveMoveArrow(blunder.fen, blunder.bestMoveSan, 'green'),
    isDue: isDueForReview(blunder, now),
  };
}

export function computeAutoCompletedStepIds(
  plan: DailyTrainingPlan,
  dailyActivity: DailyActivityStats
): string[] {
  if (dailyActivity.dateKey !== plan.dateKey) return [];

  const autoDone: string[] = [];
  for (const step of plan.steps) {
    if (
      (step.id === 'step-diagnose-first' || step.id === 'step-fresh-diagnosis') &&
      dailyActivity.gamesAnalyzed >= 1
    ) {
      autoDone.push(step.id);
    } else if (
      step.id === 'step-sm2-review' &&
      dailyActivity.blundersSolved >= 1 &&
      (plan.dueBlunderCount === 0 || dailyActivity.blundersSolved >= 3)
    ) {
      autoDone.push(step.id);
    } else if (
      (step.id === 'step-apply-practice' || step.id === 'step-starter-game') &&
      dailyActivity.practiceGamesPlayed >= 1
    ) {
      autoDone.push(step.id);
    }
  }
  return autoDone;
}

export function buildCoachNarrative(params: {
  displayName?: string | null;
  diagnosis: PlayerDiagnosisProfile;
  colorSplit: ColorSplitSummary;
  phaseBreakdown: GamePhaseBreakdown;
  dueBlunderCount: number;
}): CoachNarrative {
  const { displayName, diagnosis, colorSplit, phaseBreakdown, dueBlunderCount } = params;
  const namePrefix = displayName ? `${displayName}, ` : '';
  const topWeakness = diagnosis.topWeaknesses[0];

  if (diagnosis.analyzedGameCount === 0 && !topWeakness) {
    return {
      headline: `${displayName ? `Hoş geldin ${displayName}!` : 'Kişisel Antrenörün Hazır'} İlk Teşhisini Başlatalım`,
      body: 'Henüz analiz edilmiş bir maçın yok. 1 PGN maçı veya Lichess adını girdiğinde nerede (açılış/oyun ortası/oyunsonu), hangi renkte ve nasıl hatalar yaptığını çıkarıp sana özel günlük program hazırlayacağım.',
    };
  }

  const parts: string[] = [];

  if (topWeakness) {
    const label = topWeakness.meta.label.toLowerCase();
    if (diagnosis.analyzedGameCount > 0) {
      parts.push(
        `${namePrefix}son ${diagnosis.analyzedGameCount} maçında ortalama %${diagnosis.averageAccuracy ?? '—'} doğrulukla oynadın ve en çok "${MISTAKE_CATEGORY_META[topWeakness.category].label}" (maç başına ${topWeakness.perGameRate}) puan kaybettirdi.`
      );
    } else {
      parts.push(
        `${namePrefix}şu ana kadar Hata Defterinde öne çıkan sorun "${label}" olarak görünüyor.`
      );
    }
  } else if (diagnosis.analyzedGameCount > 0) {
    parts.push(
      `${namePrefix}analiz edilen ${diagnosis.analyzedGameCount} maçta ortalama %${diagnosis.averageAccuracy ?? '—'} doğruluk yakaladın; ciddi tekrarlayan bir zaaf tespit edilmedi.`
    );
  }

  if (phaseBreakdown.weakestPhase && phaseBreakdown.total > 0) {
    parts.push(
      `Hatalarının %${phaseBreakdown.weakestPhase.percent}’i ${phaseBreakdown.weakestPhase.label} evresinde geliyor.`
    );
  }

  if (diagnosis.problemOpenings.length > 0) {
    parts.push(
      `Açılışta en fazla sorun yaşadığın hat: ${diagnosis.problemOpenings[0].openingName}.`
    );
  }

  if (
    colorSplit.white.count > 0 &&
    colorSplit.black.count > 0 &&
    colorSplit.white.avgAccuracy !== null &&
    colorSplit.black.avgAccuracy !== null
  ) {
    const gap = colorSplit.white.avgAccuracy - colorSplit.black.avgAccuracy;
    if (Math.abs(gap) >= 5) {
      const weakerSide = gap > 0 ? 'Siyah' : 'Beyaz';
      parts.push(
        `${weakerSide} taşlarla doğruluk oranın (${gap > 0 ? `%${colorSplit.black.avgAccuracy}` : `%${colorSplit.white.avgAccuracy}`}) belirgin şekilde daha düşük; bugün ${weakerSide.toLowerCase()} hazırlığına öncelik ver.`
      );
    }
  }

  if (dueBlunderCount > 0) {
    parts.push(`Bugün vadesi gelmiş ${dueBlunderCount} hata pozisyonunu çözerek seriyi korumalıyız.`);
  }

  const headline =
    diagnosis.overallTrend === 'improving'
      ? `${displayName ? `${displayName}, ` : ''}Hata Oranın Düşüşte — Doğru Yoldasın!`
      : diagnosis.overallTrend === 'worsening'
        ? `${displayName ? `${displayName}, ` : ''}Tekrarlayan Hataları Durdurma Zamanı`
        : `${displayName ? `${displayName} İçin ` : ''}Kişisel Antrenman Raporun`;

  return {
    headline,
    body: parts.join(' '),
  };
}

/**
 * Pure name matcher usable across both the browser opening catalog and Node unit tests.
 */
export function matchOpeningEntryByName<
  T extends {
    name: string;
    nameTr: string;
    plyCount: number;
    popularity: number;
    isBanned?: boolean;
  },
>(entries: readonly T[], query: string): T | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;

  const pool = entries.filter((e) => !e.isBanned);
  const runSearch = (needle: string): T | null => {
    const exact = pool
      .filter((e) => e.nameTr.toLowerCase() === needle || e.name.toLowerCase() === needle)
      .sort((a, b) => b.popularity - a.popularity || a.plyCount - b.plyCount);
    if (exact.length > 0) return exact[0];

    const prefix = pool
      .filter(
        (e) => e.nameTr.toLowerCase().startsWith(needle) || e.name.toLowerCase().startsWith(needle)
      )
      .sort((a, b) => a.plyCount - b.plyCount || b.popularity - a.popularity);
    if (prefix.length > 0) return prefix[0];

    const sub = pool
      .filter(
        (e) => e.nameTr.toLowerCase().includes(needle) || e.name.toLowerCase().includes(needle)
      )
      .sort((a, b) => b.popularity - a.popularity || a.plyCount - b.plyCount);
    if (sub.length > 0) return sub[0];

    return null;
  };

  const direct = runSearch(q);
  if (direct) return direct;

  const baseQuery = q.split(':')[0].trim();
  if (baseQuery && baseQuery !== q) {
    return runSearch(baseQuery);
  }
  return null;
}
