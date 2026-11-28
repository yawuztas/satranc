import { isDueForReview } from './spacedRepetition.ts';
import {
  buildDiagnosisProfile,
  type GameSummaryForDiagnosis,
  type BlunderForDiagnosis,
  type PlayerDiagnosisProfile,
  type WeaknessInsight,
} from './gameDiagnosis.ts';

export interface DailyPlanStep {
  id: string;
  order: number;
  minutes: number;
  title: string;
  subtitle: string;
  ctaLabel: string;
  targetTab: 'coach' | 'free' | 'academy' | 'puzzles';
  targetSubTab?: string;
}

export interface DailyTrainingPlan {
  dateKey: string;
  mode: 'personalized' | 'starter';
  totalMinutes: 10;
  dailyGoal: string;
  steps: DailyPlanStep[];
  dueBlunderCount: number;
  masteredBlunderCount: number;
  totalBlunderCount: number;
  recurringBlunderCount: number;
  diagnosis: PlayerDiagnosisProfile;
}

function getDateKey(now: number): string {
  const d = new Date(now);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getAcademyDrillForWeakness(
  weakness: WeaknessInsight | undefined,
  dailyOpeningName: string
): {
  title: string;
  subtitle: string;
  ctaLabel: string;
  targetTab: 'coach' | 'academy' | 'puzzles';
  targetSubTab?: string;
} {
  if (!weakness) {
    return {
      title: `Günün Açılışı: ${dailyOpeningName}`,
      subtitle: 'Ana devam yollarını görsel ağaçta incele ve otomatik önizlemeyi izle.',
      ctaLabel: 'Açılış Okuluna Git',
      targetTab: 'coach',
    };
  }

  switch (weakness.meta.academyTab) {
    case 'endgame':
      return {
        title: `1. Zayıflık Odağı: ${weakness.meta.label}`,
        subtitle: weakness.meta.drillSuggestion,
        ctaLabel: 'Oyunsonu Dersine Git',
        targetTab: 'academy',
        targetSubTab: 'endgame',
      };
    case 'middlegame':
      return {
        title: `1. Zayıflık Odağı: ${weakness.meta.label}`,
        subtitle: weakness.meta.drillSuggestion,
        ctaLabel: 'Oyun Ortası Koçuna Git',
        targetTab: 'academy',
        targetSubTab: 'middlegame',
      };
    case 'strategy':
      return {
        title: `1. Zayıflık Odağı: ${weakness.meta.label}`,
        subtitle: weakness.meta.drillSuggestion,
        ctaLabel: 'Strateji Rehberini Aç',
        targetTab: 'academy',
        targetSubTab: 'strategy',
      };
    case 'coach':
      return {
        title: `1. Zayıflık Odağı: ${weakness.meta.label}`,
        subtitle: weakness.meta.drillSuggestion,
        ctaLabel: 'Açılış Okulunda Çalış',
        targetTab: 'coach',
      };
    default:
      return {
        title: `1. Zayıflık Odağı: ${weakness.meta.label}`,
        subtitle: weakness.meta.drillSuggestion,
        ctaLabel: 'Tuzak & Taktik Çöz',
        targetTab: 'puzzles',
        targetSubTab: 'traps',
      };
  }
}

/**
 * Generates a focused 10-minute daily learning loop (3 steps: 4 + 3 + 3 minutes)
 * tailored from the player's own game diagnosis and SM-2 spaced repetition queue.
 */
export function buildDailyTrainingPlan(params: {
  games: GameSummaryForDiagnosis[];
  blunders: BlunderForDiagnosis[];
  dailyOpeningName: string;
  dailyGambitName: string;
  now?: number;
}): DailyTrainingPlan {
  const now = params.now ?? Date.now();
  const dateKey = getDateKey(now);
  const diagnosis = buildDiagnosisProfile(params.games, params.blunders, now);

  const dueBlunderCount = params.blunders.filter((b) => isDueForReview(b, now)).length;
  const masteredBlunderCount = params.blunders.filter((b) => b.isMastered).length;
  const totalBlunderCount = params.blunders.length;
  const recurringBlunderCount = params.blunders.filter((b) => b.occurrenceCount > 1).length;

  const isPersonalized = params.games.length > 0 || params.blunders.length > 0;
  const topWeakness = diagnosis.topWeaknesses[0];

  if (!isPersonalized) {
    return {
      dateKey,
      mode: 'starter',
      totalMinutes: 10,
      dailyGoal:
        'Bugünkü hedef: İlk maçını teşhis ederek zayıf noktalarını çıkar ve 10 dakikalık temel döngüyü tamamla.',
      steps: [
        {
          id: 'step-diagnose-first',
          order: 1,
          minutes: 4,
          title: 'Kendi 1 Maçını PGN / Lichess ile Analiz Et',
          subtitle:
            'Son bir maçını yapıştır veya Lichess adını gir; sistem neden puan kaybettiğini ve tekrarlayan hatalarını çıkarsın.',
          ctaLabel: 'Oyun Teşhisini Aç',
          targetTab: 'puzzles',
          targetSubTab: 'diagnosis',
        },
        {
          id: 'step-starter-opening',
          order: 2,
          minutes: 3,
          title: `Günün Gambiti: ${params.dailyGambitName}`,
          subtitle:
            'Açılış Okulu ağacında ana devam yollarını önizleme moduyla izleyerek temel gelişim fikrini kavra.',
          ctaLabel: 'Açılış Okulunu Aç',
          targetTab: 'coach',
        },
        {
          id: 'step-starter-game',
          order: 3,
          minutes: 3,
          title: 'Kısa Pratik Maç Oyna & Hatalarını Kaydet',
          subtitle:
            'Serbest Oyun arenasında kısa bir maç yapıp kaçırdığın hamleleri SM-2 Hata Defterine ekle.',
          ctaLabel: 'Serbest Oyuna Geç',
          targetTab: 'free',
        },
      ],
      dueBlunderCount,
      masteredBlunderCount,
      totalBlunderCount,
      recurringBlunderCount,
      diagnosis,
    };
  }

  const primaryWeaknessLabel = topWeakness
    ? topWeakness.meta.label
    : 'teorik kararlılık';
  const dailyGoal =
    dueBlunderCount > 0
      ? `Bugünkü hedef: ${primaryWeaknessLabel} hatasını azaltmak ve vadesi gelen ${dueBlunderCount} tekrarı temizlemek.`
      : `Bugünkü hedef: ${primaryWeaknessLabel} alanında tekrarlanan hataları önleyerek temiz bir pratik maç tamamlamak.`;

  const step1: DailyPlanStep =
    dueBlunderCount > 0
      ? {
          id: 'step-sm2-review',
          order: 1,
          minutes: 4,
          title: `Vadesi Gelen ${dueBlunderCount} Hatayı Tekrar Et (SM-2)`,
          subtitle:
            'Kendi maçlarından veya çalışmalardan kaydedilen pozisyonları doğru ve seri çözerek hafızana yerleştir.',
          ctaLabel: 'Hata Defterini Aç',
          targetTab: 'puzzles',
          targetSubTab: 'blunders',
        }
      : {
          id: 'step-fresh-diagnosis',
          order: 1,
          minutes: 4,
          title: 'Yeni 1 Maçını Teşhis Et',
          subtitle:
            'Güncel formunu ve eski hatalarının azalıp azalmadığını ölçmek için son maçlarından birini tarat.',
          ctaLabel: 'Oyun Teşhisine Git',
          targetTab: 'puzzles',
          targetSubTab: 'diagnosis',
        };

  const drill = getAcademyDrillForWeakness(topWeakness, params.dailyOpeningName);
  const step2: DailyPlanStep = {
    id: 'step-weakness-drill',
    order: 2,
    minutes: 3,
    title: drill.title,
    subtitle: drill.subtitle,
    ctaLabel: drill.ctaLabel,
    targetTab: drill.targetTab,
    targetSubTab: drill.targetSubTab,
  };

  const step3: DailyPlanStep = {
    id: 'step-apply-practice',
    order: 3,
    minutes: 3,
    title: `Hedefli Pratik Maç: ${primaryWeaknessLabel} Kontrolü`,
    subtitle:
      '5 dk Blitz veya süresiz modda bir maç oyna; özellikle teşhis edilen 1 numaralı hatanı tekrarlamamaya odaklan.',
    ctaLabel: 'Maça Başla',
    targetTab: 'free',
  };

  return {
    dateKey,
    mode: 'personalized',
    totalMinutes: 10,
    dailyGoal,
    steps: [step1, step2, step3],
    dueBlunderCount,
    masteredBlunderCount,
    totalBlunderCount,
    recurringBlunderCount,
    diagnosis,
  };
}
