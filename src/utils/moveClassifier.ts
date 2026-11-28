export type MoveQuality =
  | 'book'
  | 'best'
  | 'good'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder'
  | 'unrated';

export interface MoveClassification {
  quality: MoveQuality;
  symbol: string;
  label: string;
  cpLoss: number;
  /** True ONLY when Stockfish explicitly reported forced checkmate against the mover */
  isMateBlunder?: boolean;
  badgeClass: string;
  textClass: string;
  dotClass: string;
  summary: string;
}

export interface AccuracySummary {
  /** Null when no moves have a reliable engine/book rating yet */
  accuracyPercent: number | null;
  totalRated: number;
  unratedCount: number;
  counts: Record<MoveQuality, number>;
}

export function classifyMove(params: {
  san: string;
  mover: 'white' | 'black';
  wasBook: boolean;
  preBestSan?: string;
  preScoreWhiteCp?: number;
  postScoreWhiteCp?: number;
  postIsMate?: boolean;
  postMateIn?: number;
}): MoveClassification {
  const {
    san,
    mover,
    wasBook,
    preBestSan,
    preScoreWhiteCp,
    postScoreWhiteCp,
    postIsMate,
    postMateIn,
  } = params;

  if (wasBook) {
    return {
      quality: 'book',
      symbol: '📖',
      label: 'Kitap Hamlesi',
      cpLoss: 0,
      badgeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
      textClass: 'text-cyan-300',
      dotClass: 'bg-cyan-400',
      summary: `${san} teorik açılış kitabının standart devam yoludur.`,
    };
  }

  if (preBestSan && san === preBestSan) {
    return {
      quality: 'best',
      symbol: '⭐',
      label: 'En İyi Hamle',
      cpLoss: 0,
      badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
      textClass: 'text-emerald-300',
      dotClass: 'bg-emerald-400',
      summary: `${san} motorun önerdiği en güçlü hamledir.`,
    };
  }

  const sign = mover === 'white' ? 1 : -1;

  // Check if mover walked into a forced checkmate against themselves
  if (postIsMate && postMateIn !== undefined) {
    const mateAgainstMover = mover === 'white' ? postMateIn < 0 : postMateIn > 0;
    if (mateAgainstMover) {
      return {
        quality: 'blunder',
        symbol: '??',
        label: 'Büyük Hata',
        cpLoss: 1000,
        isMateBlunder: true,
        badgeClass: 'bg-rose-500/25 text-rose-200 border-rose-500/50',
        textClass: 'text-rose-400',
        dotClass: 'bg-rose-500',
        summary: `${san} rakibe zorunlu mat fırsatı veriyor!${preBestSan ? ` En iyisi: ${preBestSan}` : ''}`,
      };
    }
  }

  if (preScoreWhiteCp !== undefined && postScoreWhiteCp !== undefined) {
    const beforeMoverCp = preScoreWhiteCp * sign;
    const afterMoverCp = postScoreWhiteCp * sign;
    const cpLoss = Math.max(0, Math.round(beforeMoverCp - afterMoverCp));
    const pawnLoss = (cpLoss / 100).toFixed(1);

    if (cpLoss <= 15) {
      return {
        quality: 'best',
        symbol: '⭐',
        label: 'En İyi Hamle',
        cpLoss,
        badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
        textClass: 'text-emerald-300',
        dotClass: 'bg-emerald-400',
        summary: `${san} pozisyondaki en güçlü devam yollarından biridir.`,
      };
    }

    if (cpLoss <= 50) {
      return {
        quality: 'good',
        symbol: '✅',
        label: 'İyi Hamle',
        cpLoss,
        badgeClass: 'bg-teal-500/20 text-teal-300 border-teal-500/40',
        textClass: 'text-teal-300',
        dotClass: 'bg-teal-400',
        summary: `${san} sağlam bir hamle.${preBestSan ? ` (Motor tercihi: ${preBestSan})` : ''}`,
      };
    }

    if (cpLoss <= 110) {
      return {
        quality: 'inaccuracy',
        symbol: '?!',
        label: 'Orta / Şüpheli',
        cpLoss,
        badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
        textClass: 'text-amber-300',
        dotClass: 'bg-amber-400',
        summary: `${san} orta seviye / biraz pasif (-${pawnLoss} piyon).${preBestSan ? ` Daha iyisi: ${preBestSan}` : ''}`,
      };
    }

    if (cpLoss <= 220) {
      return {
        quality: 'mistake',
        symbol: '?',
        label: 'Hata',
        cpLoss,
        badgeClass: 'bg-orange-500/25 text-orange-300 border-orange-500/50',
        textClass: 'text-orange-400',
        dotClass: 'bg-orange-500',
        summary: `${san} belirgin avantaj kaybettirdi (-${pawnLoss} piyon).${preBestSan ? ` Doğrusu: ${preBestSan}` : ''}`,
      };
    }

    return {
      quality: 'blunder',
      symbol: '??',
      label: 'Büyük Hata',
      cpLoss,
      badgeClass: 'bg-rose-500/25 text-rose-200 border-rose-500/50',
      textClass: 'text-rose-400',
      dotClass: 'bg-rose-500',
      summary: `${san} kritik kayıp yarattı (-${pawnLoss} piyon)!${preBestSan ? ` En iyisi: ${preBestSan}` : ''}`,
    };
  }

  // Honest fallback: never fabricate a "Good Move" score when pre/post engine comparison is missing
  return {
    quality: 'unrated',
    symbol: '—',
    label: 'Değerlendirme Yok',
    cpLoss: 0,
    badgeClass: 'bg-slate-800/80 text-slate-300 border-slate-700',
    textClass: 'text-slate-400',
    dotClass: 'bg-slate-500',
    summary: `${san} için hamle öncesi/sonrası motor kıyaslaması bulunmadığından puanlanmadı.`,
  };
}

/**
 * Computes Chess.com-like accuracy percentage and category counters across genuinely rated moves.
 * Unrated moves are excluded from the denominator so accuracy is never artificially inflated.
 */
export function computeAccuracySummary(
  classifications: Array<MoveClassification | undefined>
): AccuracySummary {
  const counts: Record<MoveQuality, number> = {
    book: 0,
    best: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
    unrated: 0,
  };

  let weightedScoreSum = 0;
  let totalRated = 0;

  for (const cls of classifications) {
    if (!cls) continue;
    counts[cls.quality] += 1;
    if (cls.quality === 'unrated') continue;

    totalRated += 1;

    // Smooth per-move accuracy contribution (0..100)
    if (cls.quality === 'book' || cls.quality === 'best') {
      weightedScoreSum += 100;
    } else if (cls.quality === 'good') {
      weightedScoreSum += Math.max(82, 98 - cls.cpLoss * 0.28);
    } else if (cls.quality === 'inaccuracy') {
      weightedScoreSum += Math.max(58, 84 - (cls.cpLoss - 50) * 0.4);
    } else if (cls.quality === 'mistake') {
      weightedScoreSum += Math.max(25, 58 - (cls.cpLoss - 110) * 0.3);
    } else {
      weightedScoreSum += Math.max(0, 22 - Math.min(220, cls.cpLoss - 220) * 0.1);
    }
  }

  const accuracyPercent =
    totalRated > 0 ? Math.round(weightedScoreSum / totalRated) : null;

  return {
    accuracyPercent,
    totalRated,
    unratedCount: counts.unrated,
    counts,
  };
}
