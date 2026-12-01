import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  parsePgnGames,
  buildDiagnosisProfile,
  type WeaknessInsight,
} from '../utils/gameDiagnosis';
import {
  fetchLichessRecentGames,
  analyzeParsedGames,
  type AnalysisProgress,
} from '../services/gameAnalyzerService';
import { userRepository, type AnalyzedGameSummary } from '../services/userRepository';
import { blunderBookService } from '../services/blunderBookService';
import type { MistakeCategory } from '../utils/spacedRepetition';
import type { TabType } from './Navbar';
import {
  Activity,
  ArrowRight,
  FileText,
  Globe,
  Play,
  Square,
  Trash2,
  TrendingDown,
  TrendingUp,
  Minus,
  AlertCircle,
  CheckCircle2,
  BookOpen,
  Sparkles,
} from 'lucide-react';

export interface AppNavigationTarget {
  tab: TabType;
  subTab?: string;
  blunderId?: string;
  blunderCategory?: MistakeCategory | 'all';
  openingName?: string;
  autoFetchLichess?: boolean;
}

interface GameDiagnosisProps {
  onNavigate?: (target: AppNavigationTarget) => void;
  onDataChange?: () => void;
  autoFetchLichess?: boolean;
  navNonce?: number;
}

const SAMPLE_PGN = `[Event "Örnek Hızlı Maç"]
[Site "https://lichess.org/sample01"]
[Date "2026.11.20"]
[White "Oyuncu"]
[Black "Rakip"]
[Result "0-1"]
[ECO "C50"]
[Opening "Italian Game"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. d3 Nf6 5. O-O d6 6. Bg5 h6 7. Bh4 g5 8. Bg3 Bg4 9. c3 Nh5 10. Qb3 Nxg3 11. Bxf7+ Kf8 12. hxg3 Bxf3 13. gxf3 Qf6 14. Qxb7 Kxf7 15. Qxc6 Qxf3 16. Qd5+ Kg6 17. Qe6+ Kh5 18. Qh3+ Kg6 19. Qe6+ Qf6 20. Qxf6+ Kxf6 0-1`;

function getNavigationForWeakness(
  insight: WeaknessInsight,
  problemOpeningName?: string
): {
  label: string;
  target: AppNavigationTarget;
} {
  if (insight.dueBlunderCount > 0) {
    return {
      label: `Hata Defterinde Çöz (${insight.dueBlunderCount})`,
      target: {
        tab: 'puzzles',
        subTab: 'blunders',
        blunderCategory: insight.category,
      },
    };
  }
  switch (insight.meta.academyTab) {
    case 'endgame':
      return {
        label: 'Oyunsonu Dersine Git',
        target: { tab: 'academy', subTab: 'endgame' },
      };
    case 'middlegame':
      return {
        label: 'Oyun Ortası Senaryosuna Git',
        target: { tab: 'academy', subTab: 'middlegame' },
      };
    case 'strategy':
      return {
        label: 'Strateji Rehberine Git',
        target: { tab: 'academy', subTab: 'strategy' },
      };
    case 'coach':
      return {
        label: 'Açılış Okulunda Çalış',
        target: { tab: 'coach', openingName: problemOpeningName },
      };
    default:
      return {
        label: 'Tuzak & Taktik Çalış',
        target: { tab: 'puzzles', subTab: 'traps' },
      };
  }
}

export const GameDiagnosis: React.FC<GameDiagnosisProps> = ({
  onNavigate,
  onDataChange,
  autoFetchLichess,
  navNonce,
}) => {
  const [importMode, setImportMode] = useState<'lichess' | 'pgn'>(() =>
    autoFetchLichess ? 'lichess' : 'pgn'
  );
  const [lichessUser, setLichessUser] = useState<string>(
    () => userRepository.getLichessUsername()
  );
  const [lichessCount, setLichessCount] = useState<3 | 5>(3);
  const [pgnText, setPgnText] = useState<string>('');
  const [pgnColor, setPgnColor] = useState<'white' | 'black'>('white');

  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [progress, setProgress] = useState<AnalysisProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [games, setGames] = useState<AnalyzedGameSummary[]>(() =>
    userRepository.getAnalyzedGames()
  );
  const [blunders, setBlunders] = useState(() => blunderBookService.getAll());

  const abortRef = useRef<AbortController | null>(null);
  const lastAutoNonceRef = useRef<number>(-1);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const refreshData = () => {
    setGames(userRepository.getAnalyzedGames());
    setBlunders(blunderBookService.getAll());
    onDataChange?.();
  };

  const profile = useMemo(
    () => buildDiagnosisProfile(games, blunders),
    [games, blunders]
  );

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const runLichessAnalysis = async (usernameToRun: string) => {
    const cleanUser = usernameToRun.trim();
    if (!cleanUser || isAnalyzing) return;

    userRepository.setLichessUsername(cleanUser);
    setErrorMsg(null);
    setStatusBanner(null);
    setIsAnalyzing(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      setProgress({
        gameIndex: 0,
        totalGames: lichessCount,
        ply: 0,
        totalPlies: 1,
        stage: 'fetching',
        message: `Lichess'ten "${cleanUser}" kullanıcısının son ${lichessCount} maçı çekiliyor...`,
      });

      const parsed = await fetchLichessRecentGames(cleanUser, lichessCount, controller.signal);
      const res = await analyzeParsedGames(parsed, {
        source: 'lichess',
        username: cleanUser,
        onProgress: setProgress,
        signal: controller.signal,
      });

      refreshData();
      if (res.cancelled) {
        setStatusBanner('Analiz kullanıcı tarafından durduruldu; tamamlanan maçlar kaydedildi.');
      } else {
        setStatusBanner(
          `${res.analyzedGames.length} maç işlendi (${res.skippedCachedCount} önbellekten), ${res.savedBlunders.length} kritik hata SM-2 Hata Defterine eklendi.`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lichess analizi sırasında hata oluştu.');
    } finally {
      setIsAnalyzing(false);
      setProgress(null);
      abortRef.current = null;
    }
  };

  useEffect(() => {
    if (!autoFetchLichess) return;
    const nonce = navNonce ?? 0;
    if (lastAutoNonceRef.current === nonce) return;
    lastAutoNonceRef.current = nonce;

    const storedUser = userRepository.getLichessUsername() || lichessUser;
    if (!storedUser.trim()) return;
    setLichessUser(storedUser);
    setImportMode('lichess');
    void runLichessAnalysis(storedUser);
  }, [autoFetchLichess, navNonce]);

  const handleAnalyzeLichess = async (e: React.FormEvent) => {
    e.preventDefault();
    await runLichessAnalysis(lichessUser);
  };

  const handleAnalyzePgn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pgnText.trim() || isAnalyzing) return;

    setErrorMsg(null);
    setStatusBanner(null);
    const parsed = parsePgnGames(pgnText, 5);
    if (parsed.length === 0) {
      setErrorMsg(
        'Geçerli bir PGN oyunu ayrıştırılamadı. En az 4 yarı-hamle içeren standart PGN yapıştırın.'
      );
      return;
    }

    setIsAnalyzing(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await analyzeParsedGames(parsed, {
        source: 'pgn',
        fallbackColor: pgnColor,
        onProgress: setProgress,
        signal: controller.signal,
      });

      refreshData();
      if (res.cancelled) {
        setStatusBanner('Analiz durduruldu.');
      } else if (res.skippedCachedCount > 0 && res.skippedCachedCount === res.analyzedGames.length) {
        setStatusBanner(
          res.analyzedGames.length === 1
            ? 'Bu PGN maçı daha önce analiz edildi (önbellekten yüklendi); hata tekrar sayısı değiştirilmedi.'
            : `${res.analyzedGames.length} PGN maçının tamamı önbellekten yüklendi; hata tekrar sayısı değiştirilmedi.`
        );
      } else if (res.skippedCachedCount > 0) {
        const freshCount = res.analyzedGames.length - res.skippedCachedCount;
        setStatusBanner(
          `${freshCount} yeni PGN maçı analiz edildi (${res.skippedCachedCount} önbellekten); ${res.savedBlunders.length} kritik hata SM-2 Hata Defterine aktarıldı.`
        );
      } else {
        setStatusBanner(
          `${res.analyzedGames.length} PGN maçı analiz edildi; ${res.savedBlunders.length} kritik hata SM-2 Hata Defterine aktarıldı.`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PGN analizi başarısız oldu.');
    } finally {
      setIsAnalyzing(false);
      setProgress(null);
      abortRef.current = null;
    }
  };

  const handleClearGames = () => {
    if (window.confirm('Analiz edilen maç geçmişini temizlemek istediğinize emin misiniz? (Hata Defteri kayıtları korunur)')) {
      userRepository.clearAnalyzedGames();
      refreshData();
    }
  };

  const renderTrendBadge = (trend: WeaknessInsight['trend']) => {
    if (trend === 'improving') {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 border border-emerald-500/35 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
          <TrendingDown className="h-3 w-3" />
          Azalıyor
        </span>
      );
    }
    if (trend === 'worsening') {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/15 border border-rose-500/35 px-2 py-0.5 text-[10px] font-bold text-rose-300">
          <TrendingUp className="h-3 w-3" />
          Artıyor
        </span>
      );
    }
    if (trend === 'stable') {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
          <Minus className="h-3 w-3" />
          Sabit
        </span>
      );
    }
    return (
      <span className="rounded-md bg-slate-800/80 px-2 py-0.5 text-[10px] font-medium text-slate-400">
        Trend için 4+ maç
      </span>
    );
  };

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 px-2 sm:px-4 py-2 text-slate-100">
      {/* ========================================================== */}
      {/* ÜST KART: MAÇ İÇE AKTAR (LİCHESS / PGN) + CANLI İLERLEME  */}
      {/* ========================================================== */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Activity className="h-5 w-5 text-cyan-400" />
            <div>
              <h2 className="text-base font-black text-white">Kendi Oyunlarından Kişisel Teşhis</h2>
              <p className="text-xs text-slate-400">
                2 aşamalı hızlı tarama (D8 tarama → kritik konumlarda D11 doğrulama): tekrarlayan 2–3 ana sorununu bulur ve SM-2 Hata Defterine işler.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/80 p-1 text-xs">
            <button
              type="button"
              onClick={() => setImportMode('pgn')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold transition ${
                importMode === 'pgn'
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>PGN Yapıştır</span>
            </button>
            <button
              type="button"
              onClick={() => setImportMode('lichess')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold transition ${
                importMode === 'lichess'
                  ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Globe className="h-3.5 w-3.5" />
              <span>Lichess Hesabı</span>
            </button>
          </div>
        </div>

        {importMode === 'lichess' ? (
          <form onSubmit={handleAnalyzeLichess} className="flex flex-wrap items-center gap-2.5">
            <input
              type="text"
              value={lichessUser}
              onChange={(e) => setLichessUser(e.target.value)}
              disabled={isAnalyzing}
              placeholder="Lichess kullanıcı adı (token gerekmez)..."
              className="flex-1 min-w-[220px] rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
            />
            <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1 text-xs">
              {([3, 5] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() => setLichessCount(n)}
                  className={`rounded-lg px-2.5 py-1 font-bold transition ${
                    lichessCount === n
                      ? 'bg-slate-800 text-amber-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Son {n} Maç
                </button>
              ))}
            </div>
            <button
              type="submit"
              disabled={!lichessUser.trim() || isAnalyzing}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-bold text-amber-950 hover:bg-amber-400 transition disabled:opacity-40"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Çek & Teşhis Koy</span>
            </button>
          </form>
        ) : (
          <form onSubmit={handleAnalyzePgn} className="space-y-3">
            <textarea
              rows={4}
              value={pgnText}
              onChange={(e) => setPgnText(e.target.value)}
              disabled={isAnalyzing}
              placeholder="Chess.com veya Lichess'ten kopyaladığın 1–5 maçlık PGN metnini buraya yapıştır..."
              className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-400 font-semibold">Oynadığın Taraf:</span>
                <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
                  {(['white', 'black'] as const).map((side) => (
                    <button
                      key={side}
                      type="button"
                      disabled={isAnalyzing}
                      onClick={() => setPgnColor(side)}
                      className={`rounded-md px-2.5 py-1 font-bold transition ${
                        pgnColor === side
                          ? 'bg-slate-800 text-cyan-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {side === 'white' ? '⚪ Beyaz' : '⚫ Siyah'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() => {
                    setPgnText(SAMPLE_PGN);
                    setPgnColor('white');
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:text-white transition"
                >
                  <Sparkles className="h-3 w-3 text-amber-400" />
                  <span>Örnek PGN Yükle</span>
                </button>
              </div>

              <button
                type="submit"
                disabled={!pgnText.trim() || isAnalyzing}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 transition disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5" />
                <span>PGN Analiz Et</span>
              </button>
            </div>
          </form>
        )}

        {/* İlerleme Çubuğu */}
        {isAnalyzing && progress && (
          <div className="rounded-xl border border-cyan-500/40 bg-cyan-950/30 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-bold text-cyan-200">{progress.message}</span>
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-500/25"
              >
                <Square className="h-3 w-3" />
                <span>Durdur</span>
              </button>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full bg-cyan-400 transition-all duration-300"
                style={{
                  width: `${Math.min(
                    100,
                    Math.max(
                      8,
                      Math.round((progress.ply / Math.max(1, progress.totalPlies)) * 100)
                    )
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {statusBanner && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>{statusBanner}</span>
          </div>
        )}
      </div>

      {/* ========================================================== */}
      {/* TEŞHİS SONUÇLARI: TEKRARLAYAN 2-3 ANA SORUN & GEÇMİŞ MAÇLAR */}
      {/* ========================================================== */}
      {profile.topWeaknesses.length === 0 && games.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8 text-center space-y-2">
          <p className="text-sm font-bold text-slate-200">Henüz Kişisel Teşhis Verisi Yok</p>
          <p className="text-xs text-slate-400 max-w-lg mx-auto leading-relaxed">
            Yukarıdan Lichess kullanıcı adını gir veya 1–3 PGN maçını yapıştır (denemek için <strong>"Örnek PGN Yükle"</strong> butonuna tıklayabilirsin). Sistem neden puan kaybettiğini çıkarıp sana özel çalışma reçetesi oluşturacak.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* SOL 7 SÜTUN: TEKRARLAYAN EN BÜYÜK 2–3 SORUN */}
          <div className="lg:col-span-7 rounded-2xl border border-slate-800 bg-slate-900/85 p-5 shadow-xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-black text-white">
                En Sık Tekrarlanan Sorunların ({profile.analyzedGameCount} Maç)
              </h3>
              <div className="flex items-center gap-2 text-xs">
                {profile.averageAccuracy !== null && (
                  <span className="rounded-md bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 font-mono font-bold text-emerald-300">
                    Ort. Doğruluk %{profile.averageAccuracy}
                  </span>
                )}
                {renderTrendBadge(profile.overallTrend)}
              </div>
            </div>

            {profile.topWeaknesses.length === 0 ? (
              <p className="text-xs text-slate-400">
                Analiz edilen maçlarda belirgin bir hata örüntüsü tespit edilmedi — harika kontrol!
              </p>
            ) : (
              <div className="space-y-3">
                {profile.topWeaknesses.map((w, idx) => {
                  const action = getNavigationForWeakness(w, profile.problemOpenings[0]?.openingName);
                  return (
                    <div
                      key={w.category}
                      className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-black text-slate-500">
                            #{idx + 1}
                          </span>
                          <span
                            className={`rounded-md border px-2 py-0.5 text-xs font-bold ${w.meta.badgeClass}`}
                          >
                            {w.meta.label}
                          </span>
                          {renderTrendBadge(w.trend)}
                        </div>

                        <span className="font-mono text-xs font-bold text-slate-200">
                          {w.totalCount} hata
                          {profile.analyzedGameCount > 0 && (
                            <span className="text-slate-400 font-normal">
                              {' '}
                              ({w.perGameRate} / maç)
                            </span>
                          )}
                        </span>
                      </div>

                      <p className="text-xs text-slate-300 leading-relaxed">
                        {w.meta.drillSuggestion}
                        {w.recentRate !== null && w.previousRate !== null && (
                          <span className="block text-[11px] text-slate-400 mt-1">
                            Son maçlarda: <strong className="text-slate-200">{w.recentRate}</strong>{' '}
                            hata/maç (önceki: {w.previousRate} hata/maç)
                          </span>
                        )}
                      </p>

                      {onNavigate && (
                        <button
                          type="button"
                          onClick={() => onNavigate(action.target)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 transition"
                        >
                          <span>{action.label}</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {profile.problemOpenings.length > 0 && (
              <div className="pt-3 border-t border-slate-800 space-y-2">
                <span className="text-xs font-bold text-slate-300 block">
                  Açılış Aşamasında En Çok Zorlandığın Hatlar
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {profile.problemOpenings.map((op) => (
                    <button
                      key={op.openingName}
                      type="button"
                      onClick={() => onNavigate?.({ tab: 'coach', openingName: op.openingName })}
                      className="rounded-lg border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-200 transition"
                    >
                      {op.openingName} ({op.mistakeCount} hata) →
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* SAĞ 5 SÜTUN: ANALİZ EDİLEN MAÇLAR LİSTESİ */}
          <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-900/85 p-5 shadow-xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-amber-400" />
                <span>Analiz Edilen Maçlar ({games.length})</span>
              </h3>
              {games.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearGames}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-400 hover:text-rose-300"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Temizle</span>
                </button>
              )}
            </div>

            {games.length === 0 ? (
              <p className="text-xs text-slate-400">
                Şu anki özet yalnızca Hata Defteri kayıtlarından türetildi. Maç geçmişi için PGN veya Lichess ekleyin.
              </p>
            ) : (
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {games.map((g) => (
                  <div
                    key={g.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.2 text-[10px] font-bold ${
                            g.result === 'win'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : g.result === 'loss'
                              ? 'bg-rose-500/20 text-rose-300'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {g.result === 'win' ? 'G' : g.result === 'loss' ? 'M' : g.result === 'draw' ? 'B' : '—'}
                        </span>
                        <span className="text-xs font-bold text-white truncate">
                          {g.openingName}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-2">
                        <span>{g.playerColor === 'white' ? '⚪ Beyaz' : '⚫ Siyah'}</span>
                        {g.opponentName && <span>vs {g.opponentName}</span>}
                        <span className="font-mono text-orange-300">? {g.mistakeCount}</span>
                        <span className="font-mono text-rose-400">?? {g.blunderCount}</span>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="font-mono text-xs font-black text-emerald-300">
                        {g.accuracyPercent !== null ? `%${g.accuracyPercent}` : '—'}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {g.source === 'lichess' ? 'Lichess' : 'PGN'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
