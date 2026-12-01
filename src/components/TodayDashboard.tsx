import React, { useState, useMemo, useEffect } from 'react';
import { userRepository } from '../services/userRepository';
import { blunderBookService } from '../services/blunderBookService';
import { geminiCoachService, type PersonalCoachAiReport } from '../services/geminiCoachService';
import { useAuth } from '../contexts/AuthContext';
import { getDailyOpenings } from '../data/openingsDatabase';
import { buildDailyTrainingPlan } from '../utils/dailyPlan';
import { MISTAKE_CATEGORY_META, ALL_MISTAKE_CATEGORIES } from '../utils/spacedRepetition';
import {
  computeStudyStreak,
  computeColorSplit,
  computeGamePhaseBreakdown,
  getCoachingPrescription,
  pickSpotlightBlunder,
  computeAutoCompletedStepIds,
  buildCoachNarrative,
} from '../utils/coachAnalytics';
import { Chessboard } from './Chessboard';
import type { AppNavigationTarget } from './GameDiagnosis';
import {
  Target,
  Clock,
  ArrowRight,
  CheckCircle2,
  Circle,
  TrendingDown,
  TrendingUp,
  Minus,
  Flame,
  Trophy,
  Repeat,
  Activity,
  Sparkles,
  BookOpen,
  Eye,
  EyeOff,
  LineChart,
  Compass,
  Cloud,
  GraduationCap,
  Globe,
  RefreshCw,
  Bot,
} from 'lucide-react';

interface TodayDashboardProps {
  onNavigate: (target: AppNavigationTarget) => void;
  onOpenAuth?: () => void;
}

export const TodayDashboard: React.FC<TodayDashboardProps> = ({ onNavigate, onOpenAuth }) => {
  const { user } = useAuth();
  const [games] = useState(() => userRepository.getAnalyzedGames());
  const [blunders] = useState(() => blunderBookService.getAll());
  const [activityDates] = useState(() => userRepository.getActivityDates());
  const daily = useMemo(() => getDailyOpenings(), []);

  const plan = useMemo(
    () =>
      buildDailyTrainingPlan({
        games,
        blunders,
        dailyOpeningName: daily.dailyOpening.nameTr,
        dailyGambitName: daily.dailyGambit.nameTr,
      }),
    [games, blunders, daily]
  );

  const [dailyActivity] = useState(() => userRepository.getDailyActivity(plan.dateKey));
  const [completedStepIds, setCompletedStepIds] = useState<string[]>(() =>
    userRepository.getDailyCompletedSteps(plan.dateKey)
  );
  const [showSpotlightAnswer, setShowSpotlightAnswer] = useState<boolean>(false);

  const [savedLichessUser, setSavedLichessUser] = useState<string>(() =>
    userRepository.getLichessUsername()
  );
  const [lichessInput, setLichessInput] = useState<string>(() =>
    userRepository.getLichessUsername()
  );
  const [editingLichess, setEditingLichess] = useState<boolean>(false);

  const hasGeminiKey = geminiCoachService.hasApiKey();
  const [aiLoading, setAiLoading] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const autoCompletedIds = useMemo(
    () => computeAutoCompletedStepIds(plan, dailyActivity),
    [plan, dailyActivity]
  );

  const effectiveCompletedSet = useMemo(
    () => new Set([...completedStepIds, ...autoCompletedIds]),
    [completedStepIds, autoCompletedIds]
  );

  useEffect(() => {
    userRepository.setDailyCompletedSteps(plan.dateKey, completedStepIds);
  }, [plan.dateKey, completedStepIds]);

  const toggleStepDone = (stepId: string) => {
    setCompletedStepIds((prev) =>
      prev.includes(stepId) ? prev.filter((id) => id !== stepId) : [...prev, stepId]
    );
  };

  const completedCount = plan.steps.filter((s) => effectiveCompletedSet.has(s.id)).length;
  const allStepsDone = completedCount === plan.steps.length;

  const streak = useMemo(() => computeStudyStreak(activityDates), [activityDates]);
  const colorSplit = useMemo(() => computeColorSplit(games), [games]);
  const phaseBreakdown = useMemo(
    () => computeGamePhaseBreakdown(games, blunders),
    [games, blunders]
  );
  const spotlight = useMemo(() => pickSpotlightBlunder(blunders), [blunders]);
  const topWeakness = plan.diagnosis.topWeaknesses[0];
  const topPrescription = useMemo(
    () => (topWeakness ? getCoachingPrescription(topWeakness.category) : null),
    [topWeakness]
  );

  const displayName = user?.displayName?.trim() || user?.email?.split('@')[0] || null;
  const reportFingerprint = useMemo(
    () =>
      `${games.length}:${blunders.length}:${plan.diagnosis.averageAccuracy ?? 'na'}:${
        topWeakness?.category ?? 'none'
      }`,
    [games.length, blunders.length, plan.diagnosis.averageAccuracy, topWeakness]
  );

  const [aiReport, setAiReport] = useState<PersonalCoachAiReport | null>(() =>
    geminiCoachService.getCachedPersonalReport(userRepository.getActiveUserId(), reportFingerprint)
  );

  const handleSaveAndScanLichess = (e: React.FormEvent, autoScan: boolean) => {
    e.preventDefault();
    const clean = lichessInput.trim();
    if (!clean) return;
    userRepository.setLichessUsername(clean);
    setSavedLichessUser(clean);
    setEditingLichess(false);
    if (autoScan) {
      onNavigate({ tab: 'puzzles', subTab: 'diagnosis', autoFetchLichess: true });
    }
  };

  const handleGenerateAiReport = async () => {
    if (aiLoading || !hasGeminiKey) return;
    setAiLoading(true);
    setAiError(null);
    try {
      const report = await geminiCoachService.synthesizePersonalCoachReport({
        displayName,
        analyzedGameCount: plan.diagnosis.analyzedGameCount,
        averageAccuracy: plan.diagnosis.averageAccuracy,
        overallTrend: plan.diagnosis.overallTrend,
        weakestPhaseLabel: phaseBreakdown.weakestPhase?.label ?? null,
        whiteAccuracy: colorSplit.white.avgAccuracy,
        blackAccuracy: colorSplit.black.avgAccuracy,
        topWeaknesses: plan.diagnosis.topWeaknesses.map((w) => ({
          label: w.meta.label,
          count: w.totalCount,
          perGame: w.perGameRate,
        })),
        problemOpenings: plan.diagnosis.problemOpenings.map((o) => ({
          name: o.openingName,
          mistakes: o.mistakeCount,
        })),
        sampleMistakes: blunders.slice(0, 3).map((b) => ({
          opening: b.openingName,
          played: b.playedSan,
          best: b.bestMoveSan,
          reason: b.explanation,
        })),
      });
      if (!report) {
        setAiError('Gemini raporu üretilemedi. API anahtarınızı ve internet bağlantınızı kontrol edin.');
      } else {
        setAiReport(report);
        geminiCoachService.saveCachedPersonalReport(
          userRepository.getActiveUserId(),
          reportFingerprint,
          report
        );
      }
    } catch {
      setAiError('Gemini raporu alınırken beklenmeyen bir hata oluştu.');
    } finally {
      setAiLoading(false);
    }
  };
  const narrative = useMemo(
    () =>
      buildCoachNarrative({
        displayName,
        diagnosis: plan.diagnosis,
        colorSplit,
        phaseBreakdown,
        dueBlunderCount: plan.dueBlunderCount,
      }),
    [displayName, plan.diagnosis, colorSplit, phaseBreakdown, plan.dueBlunderCount]
  );

  const categoryBreakdown = useMemo(() => {
    const list = ALL_MISTAKE_CATEGORIES.map((cat) => {
      const fromGames = games.reduce((sum, g) => sum + (g.categoryCounts[cat] || 0), 0);
      const fromBlunders = blunders
        .filter((b) => b.category === cat)
        .reduce((sum, b) => sum + b.occurrenceCount, 0);
      const total = games.length > 0 ? fromGames : fromBlunders;
      const perGame =
        games.length > 0 ? Number((fromGames / games.length).toFixed(2)) : fromBlunders;
      return {
        category: cat,
        meta: MISTAKE_CATEGORY_META[cat],
        total,
        perGame,
      };
    }).filter((x) => x.total > 0);

    list.sort((a, b) => b.total - a.total);
    return list;
  }, [games, blunders]);

  const maxCategoryTotal = Math.max(1, ...categoryBreakdown.map((c) => c.total));

  // Chronological progression chart (oldest left -> newest right, max 10 games)
  const chartGames = useMemo(() => {
    return [...games]
      .filter((g) => g.accuracyPercent !== null)
      .sort((a, b) => a.playedAt - b.playedAt)
      .slice(-10);
  }, [games]);

  const spotlightArrows = useMemo(() => {
    if (!spotlight) return [];
    const list: [string, string, string?][] = [];
    if (spotlight.playedArrow) list.push(spotlight.playedArrow);
    if (showSpotlightAnswer && spotlight.bestArrow) list.push(spotlight.bestArrow);
    return list;
  }, [spotlight, showSpotlightAnswer]);

  const renderOverallTrend = () => {
    const trend = plan.diagnosis.overallTrend;
    if (trend === 'improving') {
      return (
        <span className="inline-flex items-center gap-1 text-emerald-300 font-bold text-xs">
          <TrendingDown className="w-4 h-4" />
          <span>Hatalar Azalıyor</span>
        </span>
      );
    }
    if (trend === 'worsening') {
      return (
        <span className="inline-flex items-center gap-1 text-rose-300 font-bold text-xs">
          <TrendingUp className="w-4 h-4" />
          <span>Hatalar Artıyor</span>
        </span>
      );
    }
    if (trend === 'stable') {
      return (
        <span className="inline-flex items-center gap-1 text-slate-200 font-bold text-xs">
          <Minus className="w-4 h-4 text-slate-400" />
          <span>Sabit Seyir</span>
        </span>
      );
    }
    return <span className="text-xs font-semibold text-slate-400">Trend için 4+ maç</span>;
  };

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 px-4 py-5 sm:px-6 text-slate-100">
      {/* ========================================================== */}
      {/* KİŞİSEL ANTRENÖR HERO KARTI + ÇALIŞMA SERİSİ (STREAK)      */}
      {/* ========================================================== */}
      <section className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900 to-slate-950 p-5 sm:p-6 shadow-xl space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-500/15 border border-amber-500/35 px-2.5 py-0.5 text-xs font-bold text-amber-300">
                <Clock className="h-3.5 w-3.5" />
                <span>10 Dakikalık Kişisel Plan</span>
              </span>
              <span className="inline-flex items-center gap-1 rounded-md bg-orange-500/15 border border-orange-500/35 px-2.5 py-0.5 text-xs font-bold text-orange-300">
                <Flame className="h-3.5 w-3.5" />
                <span>{streak.currentStreak} gün seri</span>
              </span>
              <span className="text-xs font-mono text-slate-400">{plan.dateKey}</span>
              <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-300">
                {plan.mode === 'personalized' ? 'Kişisel Teşhis Aktif' : 'Başlangıç Döngüsü'}
              </span>
            </div>

            <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
              {narrative.headline}
            </h1>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">{narrative.body}</p>
            <p className="text-xs text-emerald-300 font-semibold flex items-start gap-2 pt-0.5">
              <Target className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{plan.dailyGoal}</span>
            </p>
          </div>

          {/* 7 Günlük Çalışma Takibi + Hızlı Aksiyonlar */}
          <div className="flex flex-col items-stretch sm:items-end gap-3 shrink-0 w-full sm:w-auto">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 flex items-center justify-between sm:justify-end gap-3">
              <div className="text-[11px] text-slate-400 font-semibold whitespace-nowrap">
                Son 7 Gün
              </div>
              <div className="flex items-center gap-1.5">
                {streak.last7Days.map((d) => (
                  <div
                    key={d.dateKey}
                    title={`${d.dateKey} • ${d.active ? 'Çalışıldı' : 'Kayıt yok'}`}
                    className="flex flex-col items-center gap-1"
                  >
                    <div
                      className={`h-3 w-3 rounded-sm transition ${
                        d.active
                          ? 'bg-emerald-400 shadow-sm shadow-emerald-500/30'
                          : d.isToday
                            ? 'border border-amber-400/70 bg-slate-900'
                            : 'bg-slate-800'
                      }`}
                    />
                    <span
                      className={`text-[9px] font-mono ${
                        d.isToday ? 'text-amber-300 font-bold' : 'text-slate-500'
                      }`}
                    >
                      {d.shortLabel}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {plan.dueBlunderCount > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    onNavigate({
                      tab: 'puzzles',
                      subTab: 'blunders',
                      blunderId: spotlight?.blunder.id,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-3.5 py-2 text-xs font-black text-amber-950 transition"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>Vadesi Gelen {plan.dueBlunderCount} Hatayı Çöz</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => onNavigate({ tab: 'puzzles', subTab: 'diagnosis' })}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 px-3.5 py-2 text-xs font-black text-cyan-950 transition"
              >
                <Activity className="h-3.5 w-3.5" />
                <span>Maç Analiz Et (PGN / Lichess)</span>
              </button>

              {!user && onOpenAuth && (
                <button
                  type="button"
                  onClick={onOpenAuth}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-2 text-xs font-bold text-slate-100 transition"
                >
                  <Cloud className="h-3.5 w-3.5 text-amber-400" />
                  <span>Buluta Kaydet</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ========================================================== */}
      {/* ANA 2 SÜTUNLU KİŞİSEL KOÇ KOKPİTİ                          */}
      {/* ========================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* SOL 7 SÜTUN: GÜNLÜK PLAN + REÇETE + GELİŞİM GRAFİĞİ */}
        <div className="lg:col-span-7 space-y-5">
          {/* Kişisel Çalışma Sırası */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-black text-white">
                Bugünkü Çalışma Planın ({completedCount}/{plan.steps.length} tamamlandı)
              </h2>
              <span className="text-xs font-mono text-slate-400 whitespace-nowrap shrink-0">
                Toplam ~{plan.totalMinutes} dk
              </span>
            </div>

            <div className="space-y-3">
              {plan.steps.map((step) => {
                const isAuto = autoCompletedIds.includes(step.id);
                const done = effectiveCompletedSet.has(step.id);
                const showPrescription =
                  step.id === 'step-weakness-drill' && topPrescription && topWeakness;

                return (
                  <div
                    key={step.id}
                    className={`rounded-xl border p-4 transition space-y-3 ${
                      done
                        ? 'border-emerald-500/40 bg-emerald-950/20'
                        : 'border-slate-800 bg-slate-950/70 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <button
                          type="button"
                          onClick={() => toggleStepDone(step.id)}
                          aria-label={
                            done ? 'Adımı tamamlanmadı işaretle' : 'Adımı tamamlandı işaretle'
                          }
                          className="mt-0.5 text-slate-400 hover:text-emerald-300 transition shrink-0"
                        >
                          {done ? (
                            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                          ) : (
                            <Circle className="h-5 w-5" />
                          )}
                        </button>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[11px] font-bold text-amber-300 bg-amber-500/15 px-1.5 py-0.5 rounded">
                              {step.order}. Adım • {step.minutes} dk
                            </span>
                            {isAuto && (
                              <span className="rounded bg-emerald-500/20 border border-emerald-500/40 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                                Otomatik Tamamlandı
                              </span>
                            )}
                            <h3
                              className={`text-sm font-bold ${
                                done ? 'text-emerald-200 line-through' : 'text-white'
                              }`}
                            >
                              {step.title}
                            </h3>
                          </div>
                          <p className="text-xs text-slate-400 leading-relaxed">{step.subtitle}</p>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          onNavigate({
                            tab: step.targetTab,
                            subTab: step.targetSubTab,
                            blunderCategory:
                              step.targetSubTab === 'blunders' && topWeakness
                                ? topWeakness.category
                                : undefined,
                            openingName:
                              step.targetTab === 'coach'
                                ? plan.diagnosis.problemOpenings[0]?.openingName ||
                                  daily.dailyOpening.nameTr
                                : undefined,
                          })
                        }
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-bold text-white hover:border-cyan-500/50 hover:bg-slate-700 transition shrink-0"
                      >
                        <span>{step.ctaLabel}</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {/* Somut "Neden oluyor & Nasıl düzeltirsin?" koç reçetesi */}
                    {showPrescription && (
                      <div className="rounded-lg border border-slate-800 bg-slate-900/90 p-3 space-y-2 text-xs">
                        <div className="flex items-center gap-1.5 font-bold text-amber-300">
                          <GraduationCap className="h-3.5 w-3.5 shrink-0" />
                          <span>Nasıl Düzeltmelisin? ({topWeakness.meta.label})</span>
                        </div>
                        <p className="text-slate-300 leading-relaxed">
                          <strong className="text-slate-200">Neden oluyor:</strong>{' '}
                          {topPrescription.whyItHappens}
                        </p>
                        <ul className="space-y-1 text-slate-300 list-disc pl-4">
                          {topPrescription.howToFixSteps.map((tip, i) => (
                            <li key={i}>{tip}</li>
                          ))}
                        </ul>
                        <div className="rounded-md bg-slate-950 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-300 border border-cyan-500/25">
                          Altın Kural: {topPrescription.habitChecklist}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {allStepsDone ? (
              <div className="rounded-xl border border-emerald-500/45 bg-emerald-950/30 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-sm font-black text-emerald-300">
                    Bugünkü 10 Dakikalık Döngü Tamamlandı!
                  </div>
                  <p className="text-xs text-slate-300">
                    Kalan vadesi gelen hata: {plan.dueBlunderCount} • Pekiştirilen:{' '}
                    {plan.masteredBlunderCount}/{plan.totalBlunderCount} • Yeni maç sonrası Teşhis
                    ekranından ilerlemeni ölç.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCompletedStepIds([])}
                  className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-200 hover:bg-emerald-500/25"
                >
                  Elle İşaretleri Sıfırla
                </button>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-800/80 bg-slate-950/50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                  <span>
                    Günün Seçimi:{' '}
                    <strong className="text-slate-200">{daily.dailyGambit.nameTr}</strong> (
                    {daily.dailyGambit.eco})
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onNavigate({ tab: 'coach', openingName: daily.dailyGambit.nameTr })
                  }
                  className="font-bold text-amber-300 hover:underline"
                >
                  Açılış Okulunu Aç →
                </button>
              </div>
            )}
          </section>

          {/* Maçtan Maça Gelişim Grafiği (SVG) */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <LineChart className="h-4 w-4 text-cyan-400" />
                <h2 className="text-sm font-black text-white">
                  Maçtan Maça Gelişim Grafiği (Doğruluk %)
                </h2>
              </div>
              {renderOverallTrend()}
            </div>

            {chartGames.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-5 text-center space-y-1.5">
                <p className="text-xs font-bold text-slate-300">
                  Henüz Grafik İçin Analiz Edilmiş Maç Yok
                </p>
                <p className="text-[11px] text-slate-400 max-w-md mx-auto">
                  PGN veya Lichess üzerinden maçlarını taradıkça doğruluk yüzdelerin ve hata
                  sayılarının maç bazında nasıl değiştiği burada çizilecek.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="w-full overflow-x-auto">
                  <svg
                    viewBox="0 0 560 150"
                    className="w-full h-36 min-w-[340px]"
                    role="img"
                    aria-label="Maç doğruluk gelişim grafiği"
                  >
                    {/* Reference grid lines */}
                    {[25, 50, 75, 100].map((val) => {
                      const y = 122 - (val / 100) * 102;
                      return (
                        <g key={val}>
                          <line
                            x1="34"
                            y1={y}
                            x2="544"
                            y2={y}
                            stroke="#1e293b"
                            strokeDasharray="3 3"
                          />
                          <text
                            x="28"
                            y={y + 3}
                            textAnchor="end"
                            className="fill-slate-500 text-[9px] font-mono"
                          >
                            %{val}
                          </text>
                        </g>
                      );
                    })}

                    {/* Line + Points */}
                    {chartGames.length > 1 && (
                      <polyline
                        fill="none"
                        stroke="#22d3ee"
                        strokeWidth="2.5"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        points={chartGames
                          .map((g, idx) => {
                            const x =
                              46 +
                              (idx / Math.max(1, chartGames.length - 1)) * (532 - 46);
                            const y = 122 - ((g.accuracyPercent ?? 0) / 100) * 102;
                            return `${x},${y}`;
                          })
                          .join(' ')}
                      />
                    )}

                    {chartGames.map((g, idx) => {
                      const x =
                        chartGames.length === 1
                          ? 290
                          : 46 + (idx / Math.max(1, chartGames.length - 1)) * (532 - 46);
                      const acc = g.accuracyPercent ?? 0;
                      const y = 122 - (acc / 100) * 102;
                      const errTotal = g.blunderCount + g.mistakeCount;
                      return (
                        <g key={g.id}>
                          <circle
                            cx={x}
                            cy={y}
                            r="4.5"
                            className={
                              acc >= 80
                                ? 'fill-emerald-400 stroke-slate-950'
                                : acc >= 65
                                  ? 'fill-amber-400 stroke-slate-950'
                                  : 'fill-rose-400 stroke-slate-950'
                            }
                            strokeWidth="2"
                          />
                          <text
                            x={x}
                            y={Math.max(12, y - 9)}
                            textAnchor="middle"
                            className="fill-slate-200 text-[10px] font-mono font-bold"
                          >
                            %{acc}
                          </text>
                          <text
                            x={x}
                            y="142"
                            textAnchor="middle"
                            className="fill-slate-500 text-[9px] font-mono"
                          >
                            M{idx + 1} ({errTotal}h)
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 border-t border-slate-800/80 pt-2">
                  <span>Son {chartGames.length} puanlı maç gösteriliyor (soldan sağa kronolojik)</span>
                  <button
                    type="button"
                    onClick={() => onNavigate({ tab: 'puzzles', subTab: 'diagnosis' })}
                    className="font-bold text-cyan-300 hover:underline"
                  >
                    Maç Geçmişini Gör →
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Lichess Hızlı Senkronizasyon + İsteğe Bağlı AI Başantrenör Özeti */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl space-y-4">
            {/* Lichess 1-Tık Tarama */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-cyan-400" />
                  <h2 className="text-sm font-black text-white">Lichess Maç Senkronizasyonu</h2>
                </div>
                {savedLichessUser && !editingLichess && (
                  <button
                    type="button"
                    onClick={() => setEditingLichess(true)}
                    className="text-[11px] font-semibold text-slate-400 hover:text-cyan-300"
                  >
                    Kullanıcıyı Değiştir
                  </button>
                )}
              </div>

              {savedLichessUser && !editingLichess ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5">
                  <div className="text-xs text-slate-300">
                    Kayıtlı Lichess hesabın:{' '}
                    <strong className="text-cyan-300 font-mono">@{savedLichessUser}</strong>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onNavigate({
                        tab: 'puzzles',
                        subTab: 'diagnosis',
                        autoFetchLichess: true,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 px-3.5 py-2 text-xs font-black text-cyan-950 transition"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Lichess&apos;ten Yeni Maçları Tara</span>
                  </button>
                </div>
              ) : (
                <form
                  onSubmit={(e) => handleSaveAndScanLichess(e, false)}
                  className="flex flex-col sm:flex-row gap-2"
                >
                  <input
                    type="text"
                    value={lichessInput}
                    onChange={(e) => setLichessInput(e.target.value)}
                    placeholder="Lichess kullanıcı adın (ör: DrNykterstein)"
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="submit"
                      disabled={!lichessInput.trim()}
                      className="rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-2 text-xs font-bold text-slate-100 disabled:opacity-45"
                    >
                      Kaydet
                    </button>
                    <button
                      type="button"
                      disabled={!lichessInput.trim()}
                      onClick={(e) => handleSaveAndScanLichess(e, true)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 px-3.5 py-2 text-xs font-black text-cyan-950 transition disabled:opacity-45"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Bağla &amp; Tara</span>
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* İsteğe Bağlı Gemini Kişisel Başantrenör Raporu */}
            <div className="pt-3 border-t border-slate-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 text-amber-400" />
                  <h3 className="text-sm font-black text-white">AI Başantrenör Özeti (İsteğe Bağlı)</h3>
                </div>
                {hasGeminiKey && (games.length > 0 || blunders.length > 0) && (
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => void handleGenerateAiReport()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-3 py-1.5 text-xs font-black text-amber-950 transition disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>
                      {aiLoading
                        ? 'Hazırlanıyor...'
                        : aiReport
                          ? 'Raporu Yenile'
                          : 'Kişisel AI Raporu Üret'}
                    </span>
                  </button>
                )}
              </div>

              {!hasGeminiKey ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  <span>
                    Gemini API anahtarı eklersen tüm maç verilerini yorumlayan haftalık AI koç
                    raporu da alabilirsin.
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate({ tab: 'settings' })}
                    className="font-bold text-amber-300 hover:underline shrink-0"
                  >
                    Ayarlardan Anahtar Ekle →
                  </button>
                </div>
              ) : games.length === 0 && blunders.length === 0 ? (
                <p className="text-xs text-slate-400">
                  Kişisel AI raporu üretmek için önce en az 1 PGN/Lichess maçı analiz et.
                </p>
              ) : (
                <>
                  {aiError && (
                    <p className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                      {aiError}
                    </p>
                  )}
                  {aiReport ? (
                    <div className="rounded-xl border border-amber-500/30 bg-slate-950/75 p-3.5 space-y-2 text-xs">
                      <p className="text-slate-200 leading-relaxed">{aiReport.executiveSummary}</p>
                      <div className="text-amber-300 font-bold">
                        Bu Haftaki Odak: {aiReport.weeklyFocus}
                      </div>
                      {aiReport.concreteDrills.length > 0 && (
                        <ul className="list-disc pl-4 space-y-1 text-slate-300">
                          {aiReport.concreteDrills.map((d, idx) => (
                            <li key={idx}>{d}</li>
                          ))}
                        </ul>
                      )}
                      <p className="text-[11px] text-emerald-300 font-semibold">
                        {aiReport.encouragement}
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">
                      Mevcut maç istatistiklerinle kişisel bir haftalık değerlendirme almak için{' '}
                      <strong className="text-slate-200">&quot;Kişisel AI Raporu Üret&quot;</strong>{' '}
                      butonuna basabilirsin.
                    </p>
                  )}
                </>
              )}
            </div>
          </section>
        </div>

        {/* SAĞ 5 SÜTUN: EN KRİTİK HATA MİNİ TAHTA + NEREDE/NASIL TEŞHİS */}
        <div className="lg:col-span-5 space-y-5">
          {/* Canlı Mini Tahta: Kendi Maçından En Kritik Hatan */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-black text-white">Kendi Maçından Kritik Hata</h2>
              {spotlight && (
                <span
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                    MISTAKE_CATEGORY_META[spotlight.blunder.category].badgeClass
                  }`}
                >
                  {MISTAKE_CATEGORY_META[spotlight.blunder.category].shortLabel}
                </span>
              )}
            </div>

            {!spotlight ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/60 p-5 text-center space-y-3">
                <p className="text-xs text-slate-400 leading-relaxed">
                  İlk maçını analiz ettiğinde veya Serbest Oyun’da bir hatanı kaydettiğinde, tam
                  hata yaptığın konum burada canlı tahta üzerinde sorulacak.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate({ tab: 'puzzles', subTab: 'diagnosis' })}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 px-3.5 py-2 text-xs font-black text-cyan-950 transition"
                >
                  <Activity className="h-3.5 w-3.5" />
                  <span>İlk Maçını Tara</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="w-full max-w-[260px] aspect-square mx-auto rounded-xl overflow-hidden border border-slate-700 shadow-lg">
                  <Chessboard
                    fen={spotlight.blunder.fen}
                    orientation={spotlight.orientation}
                    interactive={false}
                    arrows={spotlightArrows}
                  />
                </div>

                <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/75 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                    <span className="font-bold text-slate-200 truncate">
                      {spotlight.blunder.openingName}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {spotlight.blunder.cpLoss !== undefined && (
                        <span className="font-mono font-bold text-rose-300">
                          -{(spotlight.blunder.cpLoss / 100).toFixed(1)}p
                        </span>
                      )}
                      {spotlight.blunder.occurrenceCount > 1 && (
                        <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                          {spotlight.blunder.occurrenceCount}x tekrar
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-rose-300 font-mono font-bold">
                      Oynadığın: {spotlight.blunder.playedSan}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowSpotlightAnswer((v) => !v)}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-300 hover:underline"
                    >
                      {showSpotlightAnswer ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" />
                          <span>Doğrusu: {spotlight.blunder.bestMoveSan}</span>
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" />
                          <span>Doğru Hamleyi Göster</span>
                        </>
                      )}
                    </button>
                  </div>

                  {spotlight.blunder.explanation && (
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      {showSpotlightAnswer
                        ? spotlight.blunder.explanation
                        : spotlight.blunder.explanation.replace(/\s*En iyisi:\s*[^.!\n]+[.!]?/i, '').trim()}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    onNavigate({
                      tab: 'puzzles',
                      subTab: 'blunders',
                      blunderId: spotlight.blunder.id,
                    })
                  }
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 px-4 py-2.5 text-xs font-black text-amber-950 transition"
                >
                  <span>Bu Pozisyonu Şimdi Çöz</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </section>

          {/* Nerede & Nasıl Hata Yapıyorsun? + İlerleme Metrikleri */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl space-y-4">
            <h2 className="text-sm font-black text-white">Nerede ve Nasıl Hata Yapıyorsun?</h2>

            {/* 4 Çekirdek Metrik */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3">
                <span className="text-[11px] text-slate-400 block mb-1">Bugün SM-2 Tekrar</span>
                <div className="flex items-center gap-1.5">
                  <Flame
                    className={`h-4 w-4 ${plan.dueBlunderCount > 0 ? 'text-amber-400' : 'text-slate-600'}`}
                  />
                  <span className="text-lg font-black text-white">{plan.dueBlunderCount}</span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3">
                <span className="text-[11px] text-slate-400 block mb-1">Pekiştirilen Hata</span>
                <div className="flex items-center gap-1.5">
                  <Trophy className="h-4 w-4 text-emerald-400" />
                  <span className="text-lg font-black text-emerald-300">
                    {plan.masteredBlunderCount}
                    <span className="text-xs font-normal text-slate-500">
                      /{plan.totalBlunderCount}
                    </span>
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3">
                <span className="text-[11px] text-slate-400 block mb-1">Aynı Hata (2x+)</span>
                <div className="flex items-center gap-1.5">
                  <Repeat className="h-4 w-4 text-rose-400" />
                  <span className="text-lg font-black text-rose-300">
                    {plan.recurringBlunderCount}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3">
                <span className="text-[11px] text-slate-400 block mb-1">
                  Maç Doğruluğu ({plan.diagnosis.analyzedGameCount} maç)
                </span>
                <div className="font-mono text-lg font-black text-cyan-300">
                  {plan.diagnosis.averageAccuracy !== null
                    ? `%${plan.diagnosis.averageAccuracy}`
                    : '—'}
                </div>
              </div>
            </div>

            {/* Oyun Evresi Dağılımı */}
            <div className="pt-2 border-t border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-300 flex items-center gap-1.5">
                  <Compass className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Oyun Evresine Göre Hatalar</span>
                </span>
                {phaseBreakdown.weakestPhase && (
                  <span className="text-[11px] font-bold text-amber-300">
                    Odak: {phaseBreakdown.weakestPhase.label}
                  </span>
                )}
              </div>

              {phaseBreakdown.total === 0 ? (
                <p className="text-xs text-slate-400">
                  Açılış, Oyun Ortası ve Oyunsonu hata dağılımı analizden sonra görünür.
                </p>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {phaseBreakdown.phases.map((p) => (
                    <div
                      key={p.phase}
                      className="rounded-lg border border-slate-800 bg-slate-950/70 p-2 text-center"
                    >
                      <div className="text-[10px] text-slate-400 font-semibold">{p.label}</div>
                      <div className="text-sm font-black text-white font-mono">%{p.percent}</div>
                      <div className="text-[10px] text-slate-500">{p.count} hata</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Beyaz vs Siyah Kıyaslaması */}
            {games.length > 0 && (
              <div className="pt-2 border-t border-slate-800 space-y-2">
                <span className="text-xs font-bold text-slate-300 block">
                  Beyaz vs Siyah Performansı
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { label: '⚪ Beyaz', data: colorSplit.white },
                    { label: '⚫ Siyah', data: colorSplit.black },
                  ].map((side) => (
                    <div
                      key={side.label}
                      className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 space-y-0.5 text-xs"
                    >
                      <div className="font-bold text-slate-200 flex items-center justify-between">
                        <span>{side.label}</span>
                        <span className="text-[10px] text-slate-400">{side.data.count} maç</span>
                      </div>
                      {side.data.count === 0 ? (
                        <div className="text-[11px] text-slate-500">Henüz veri yok</div>
                      ) : (
                        <>
                          <div className="font-mono font-black text-cyan-300">
                            {side.data.avgAccuracy !== null ? `%${side.data.avgAccuracy}` : '—'}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {side.data.mistakesPerGame} hata/maç • {side.data.wins}G-
                            {side.data.draws}B-{side.data.losses}M
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Sorunlu Açılışlar */}
            {plan.diagnosis.problemOpenings.length > 0 && (
              <div className="pt-2 border-t border-slate-800 space-y-2">
                <span className="text-xs font-bold text-slate-300 block">
                  Açılışta En Çok Zorlandığın Hatlar
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {plan.diagnosis.problemOpenings.map((op) => (
                    <button
                      key={op.openingName}
                      type="button"
                      onClick={() =>
                        onNavigate({ tab: 'coach', openingName: op.openingName })
                      }
                      className="rounded-lg border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-200 transition"
                    >
                      {op.openingName} ({op.mistakeCount} hata) →
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Hata Motiflerinin Dağılımı */}
            <div className="pt-2 border-t border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-300">Hata Motiflerine Göre Tekrarlanma</span>
                {games.length > 0 && (
                  <span className="text-[11px] text-slate-500">hata / maç</span>
                )}
              </div>

              {categoryBreakdown.length === 0 ? (
                <p className="text-xs text-slate-400 leading-relaxed">
                  İlk PGN veya Lichess maçını analiz ettiğinde hangi hata tipinin tekrarladığı
                  burada ölçülecek.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {categoryBreakdown.map((item) => {
                    const pct = Math.max(8, Math.round((item.total / maxCategoryTotal) * 100));
                    return (
                      <div key={item.category} className="space-y-1">
                        <div className="flex items-center justify-between text-xs gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              onNavigate({
                                tab: 'puzzles',
                                subTab: 'blunders',
                                blunderCategory: item.category,
                              })
                            }
                            className="font-semibold text-slate-200 hover:text-amber-300 text-left truncate"
                          >
                            {item.meta.label}
                          </button>
                          <span className="font-mono text-[11px] text-slate-300 shrink-0">
                            {item.total} ({item.perGame}
                            {games.length > 0 ? '/maç' : ' kayıt'})
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className="h-full bg-gradient-to-r from-amber-400 to-rose-400"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
