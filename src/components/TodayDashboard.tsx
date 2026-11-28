import React, { useState, useMemo, useEffect } from 'react';
import { userRepository } from '../services/userRepository';
import { blunderBookService } from '../services/blunderBookService';
import { getDailyOpenings } from '../data/openingsDatabase';
import { buildDailyTrainingPlan } from '../utils/dailyPlan';
import { MISTAKE_CATEGORY_META, ALL_MISTAKE_CATEGORIES } from '../utils/spacedRepetition';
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
} from 'lucide-react';

interface TodayDashboardProps {
  onNavigate: (target: AppNavigationTarget) => void;
}

const DAILY_DONE_STORAGE_KEY = 'satranc_daily_completed_v1';

function readCompletedSteps(dateKey: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(DAILY_DONE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { dateKey?: string; stepIds?: string[] };
    if (parsed.dateKey !== dateKey || !Array.isArray(parsed.stepIds)) return [];
    return parsed.stepIds.filter((s): s is string => typeof s === 'string');
  } catch {
    return [];
  }
}

export const TodayDashboard: React.FC<TodayDashboardProps> = ({ onNavigate }) => {
  const [games] = useState(() => userRepository.getAnalyzedGames());
  const [blunders] = useState(() => blunderBookService.getAll());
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

  const [completedStepIds, setCompletedStepIds] = useState<string[]>(() =>
    readCompletedSteps(plan.dateKey)
  );

  useEffect(() => {
    try {
      localStorage.setItem(
        DAILY_DONE_STORAGE_KEY,
        JSON.stringify({ dateKey: plan.dateKey, stepIds: completedStepIds })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [plan.dateKey, completedStepIds]);

  const toggleStepDone = (stepId: string) => {
    setCompletedStepIds((prev) =>
      prev.includes(stepId) ? prev.filter((id) => id !== stepId) : [...prev, stepId]
    );
  };

  const completedCount = plan.steps.filter((s) => completedStepIds.includes(s.id)).length;
  const allStepsDone = completedCount === plan.steps.length;

  // Compute per-category counts across analyzed games (or blunders fallback)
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
      {/* TEK ODAK BAŞLIK: BUGÜN NE ÇALIŞAYIM? (10 DAKİKALIK PLAN)   */}
      {/* ========================================================== */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-500/15 border border-amber-500/35 px-2.5 py-0.5 text-xs font-bold text-amber-300">
              <Clock className="h-3.5 w-3.5" />
              <span>10 Dakikalık Günlük Plan</span>
            </span>
            <span className="text-xs font-mono text-slate-400">{plan.dateKey}</span>
            <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-300">
              {plan.mode === 'personalized' ? 'Kişisel Teşhis Aktif' : 'Başlangıç Döngüsü'}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            Bugün Ne Çalışayım?
          </h1>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed flex items-start gap-2 pt-0.5">
            <Target className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>{plan.dailyGoal}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate({ tab: 'puzzles', subTab: 'diagnosis' })}
            className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400 transition"
          >
            <Activity className="h-3.5 w-3.5" />
            <span>Oyun Teşhisi (PGN / Lichess)</span>
          </button>
        </div>
      </div>

      {/* ========================================================== */}
      {/* 2 SÜTUNLU ODAK: SOLDA 10 DK PLAN | SAĞDA TEKRARLANMA ÖLÇÜMÜ */}
      {/* ========================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* SOL 7 SÜTUN: 3 ADIMLI 10 DAKİKALIK DÖNGÜ */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-black text-white">
              Önerilen Çalışma Sırası ({completedCount}/{plan.steps.length} tamamlandı)
            </h2>
            <span className="text-xs font-mono text-slate-400 whitespace-nowrap shrink-0">
              Toplam ~{plan.totalMinutes} dk
            </span>
          </div>

          <div className="space-y-3">
            {plan.steps.map((step) => {
              const done = completedStepIds.includes(step.id);
              return (
                <div
                  key={step.id}
                  className={`rounded-xl border p-4 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    done
                      ? 'border-emerald-500/40 bg-emerald-950/20'
                      : 'border-slate-800 bg-slate-950/70 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={() => toggleStepDone(step.id)}
                      aria-label={done ? 'Adımı tamamlanmadı işaretle' : 'Adımı tamamlandı işaretle'}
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
                      })
                    }
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-bold text-white hover:border-cyan-500/50 hover:bg-slate-700 transition shrink-0"
                  >
                    <span>{step.ctaLabel}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Çalışma Sonu Kısa Sonuç Kartı */}
          {allStepsDone ? (
            <div className="rounded-xl border border-emerald-500/45 bg-emerald-950/30 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-sm font-black text-emerald-300">
                  Bugünkü 10 Dakikalık Döngü Tamamlandı!
                </div>
                <p className="text-xs text-slate-300">
                  Vadesi gelen hatalar: {plan.dueBlunderCount} • Pekiştirilen: {plan.masteredBlunderCount}/{plan.totalBlunderCount} • Bir sonraki maçta hatalarının düşüp düşmediğini Teşhis ekranından ölç.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCompletedStepIds([])}
                className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-200 hover:bg-emerald-500/25"
              >
                Yeni Tur Başlat
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800/80 bg-slate-950/50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                <span>
                  Günün Seçimi: <strong className="text-slate-200">{daily.dailyGambit.nameTr}</strong> ({daily.dailyGambit.eco})
                </span>
              </span>
              <button
                type="button"
                onClick={() => onNavigate({ tab: 'coach' })}
                className="font-bold text-amber-300 hover:underline"
              >
                Açılış Okulunu Aç →
              </button>
            </div>
          )}
        </div>

        {/* SAĞ 5 SÜTUN: İLERLEME & AYNI HATANIN TEKRARLANMA ÖLÇÜMÜ */}
        <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-black text-white">Tekrarlanma & İlerleme</h2>
            {renderOverallTrend()}
          </div>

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
                  <span className="text-xs font-normal text-slate-500">/{plan.totalBlunderCount}</span>
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3">
              <span className="text-[11px] text-slate-400 block mb-1">Aynı Hata Tekrarı (2x+)</span>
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
                İlk PGN veya Lichess maçını analiz ettiğinde hangi hata tipinin (taş bırakma, açılış, oyunsonu vb.) tekrarladığı burada ölçülecek.
              </p>
            ) : (
              <div className="space-y-2">
                {categoryBreakdown.map((item) => {
                  const pct = Math.max(8, Math.round((item.total / maxCategoryTotal) * 100));
                  return (
                    <div key={item.category} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-200">{item.meta.label}</span>
                        <span className="font-mono text-[11px] text-slate-300">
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
        </div>
      </div>
    </div>
  );
};
