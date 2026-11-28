export interface ThreatVerdictInput {
  san: string;
  from: string;
  to: string;
  piece: string;
  captured?: string;
  isCheck: boolean;
  isMate: boolean;
  latestNullMoveCp: number;
  baselineOppCp?: number;
  threatenerColor: 'white' | 'black';
}

export interface ThreatVerdictOutput {
  isSevereThreat: boolean;
  isDefensiveEscape: boolean;
  threatGainCp?: number;
  description: string;
}

const PIECE_NAME_TR: Record<string, string> = {
  p: 'piyon',
  pawn: 'piyon',
  n: 'at',
  knight: 'at',
  b: 'fil',
  bishop: 'fil',
  r: 'kale',
  rook: 'kale',
  q: 'vezir',
  queen: 'vezir',
  k: 'şah',
  king: 'şah',
};

function pieceNameTr(code: string): string {
  return PIECE_NAME_TR[code.toLowerCase()] || code;
}

/**
 * Pure, unit-testable threat classifier for Null-Move output.
 * Eliminates false alarms from:
 *  - Missing baseline scores
 *  - Routine 1-tempo opening development (~50-120 cp swing)
 *  - Equal or losing captures (no net material gain)
 *  - Defensive retreats where the opponent was already losing a hanging piece
 */
export function evaluateNullMoveThreat(input: ThreatVerdictInput): ThreatVerdictOutput {
  const {
    san,
    from,
    to,
    piece,
    captured,
    isCheck,
    isMate,
    latestNullMoveCp,
    baselineOppCp,
    threatenerColor,
  } = input;

  const sideLabel = threatenerColor === 'white' ? 'Beyaz' : 'Siyah';
  const pieceLabel = pieceNameTr(piece);
  const hasBaseline = baselineOppCp !== undefined;
  const threatGainCp = hasBaseline ? latestNullMoveCp - baselineOppCp : undefined;

  // 1. Forced mate threat is ALWAYS severe, even without a baseline
  if (isMate) {
    return {
      isSevereThreat: true,
      isDefensiveEscape: false,
      threatGainCp,
      description: `Kritik Tehdit: ${sideLabel} ${san} ile zorunlu mat ağı kuruyor!`,
    };
  }

  // Without a verified current-FEN baseline, never invent a red alarm for non-mate moves
  if (baselineOppCp === undefined || threatGainCp === undefined) {
    return {
      isSevereThreat: false,
      isDefensiveEscape: false,
      threatGainCp: undefined,
      description: `Acil mat tehdidi yok; ${sideLabel} tarafının olası gelişim fikri: ${san}.`,
    };
  }

  // 2. Defensive escape detection: opponent is already clearly worse (e.g. left a piece hanging)
  // and their quiet null-move merely rescues material without creating an attack
  const isQuietMove = !captured && !isCheck;
  if (isQuietMove && baselineOppCp <= -150 && threatGainCp >= 130) {
    return {
      isSevereThreat: false,
      isDefensiveEscape: true,
      threatGainCp,
      description: `Doğrudan saldırı yok; ancak ${sideLabel} boşta kalan ${from} taşını ${san} ile kurtarabilir — fırsatı kaçırma!`,
    };
  }

  // 3. Concrete winning capture (must gain at least +130 cp net, filtering equal trades)
  if (captured && threatGainCp >= 130) {
    const capturedLabel = pieceNameTr(captured);
    return {
      isSevereThreat: true,
      isDefensiveEscape: false,
      threatGainCp,
      description: `${sideLabel} ${to} karesindeki ${capturedLabel} taşını ${san} ile net kazançla almayı tehdit ediyor!`,
    };
  }

  // 4. Concrete checking threat that wins material or causes serious damage
  if (isCheck && threatGainCp >= 150) {
    return {
      isSevereThreat: true,
      isDefensiveEscape: false,
      threatGainCp,
      description: `${sideLabel} ${san} ile şah çekerek ciddi taktik üstünlük hedefliyor!`,
    };
  }

  // 5. Severe quiet tactical threat (fork, trap, promotion) requiring >= +200 cp swing
  if (threatGainCp >= 200) {
    return {
      isSevereThreat: true,
      isDefensiveEscape: false,
      threatGainCp,
      description: `${sideLabel} ${san} hamlesiyle ciddi taktik tehdit hazırlıyor!`,
    };
  }

  // 6. Calm / routine positional position — NO false red alarm
  return {
    isSevereThreat: false,
    isDefensiveEscape: false,
    threatGainCp,
    description: `Doğrudan mat veya taş kazancı tehdidi yok; olası fikir: ${san} (${pieceLabel} ile ${to}).`,
  };
}
