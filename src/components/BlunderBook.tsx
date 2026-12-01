import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Chess } from 'chess.js';
import type { Key } from 'chessground/types';
import confetti from 'canvas-confetti';
import { Chessboard } from './Chessboard';
import { blunderBookService, type BlunderRecord } from '../services/blunderBookService';
import {
  MISTAKE_CATEGORY_META,
  ALL_MISTAKE_CATEGORIES,
  isDueForReview,
  formatDueStatusTr,
  type MistakeCategory,
} from '../utils/spacedRepetition';
import { soundManager } from '../utils/sound';
import {
  BookOpen,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Trash2,
  Trophy,
  ArrowRight,
  Clock,
  Flame,
  Repeat,
  Lightbulb,
} from 'lucide-react';

interface BlunderBookProps {
  initialBlunderId?: string;
  initialCategory?: MistakeCategory | 'all';
  navNonce?: number;
  onDataChange?: () => void;
}

export const BlunderBook: React.FC<BlunderBookProps> = ({
  initialBlunderId,
  initialCategory,
  navNonce,
  onDataChange,
}) => {
  const [blunders, setBlunders] = useState<BlunderRecord[]>(() => blunderBookService.getAll());
  const [queueFilter, setQueueFilter] = useState<'due' | 'all'>(() =>
    blunderBookService.getDueCount() > 0 ? 'due' : 'all'
  );
  const [categoryFilter, setCategoryFilter] = useState<MistakeCategory | 'all'>(
    initialCategory ?? 'all'
  );

  const dueBlunders = useMemo(() => blunders.filter((b) => isDueForReview(b)), [blunders]);
  const filteredBlunders = useMemo(() => {
    const base = queueFilter === 'due' ? dueBlunders : blunders;
    if (categoryFilter === 'all') return base;
    return base.filter((b) => b.category === categoryFilter);
  }, [blunders, dueBlunders, queueFilter, categoryFilter]);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const initial = blunderBookService.getAll();
    if (initialBlunderId && initial.some((b) => b.id === initialBlunderId)) {
      return initialBlunderId;
    }
    return initial[0]?.id || null;
  });

  useEffect(() => {
    const latest = blunderBookService.getAll();
    setBlunders(latest);
    if (initialCategory !== undefined) {
      setCategoryFilter(initialCategory);
    }
    if (initialBlunderId) {
      const target = latest.find((b) => b.id === initialBlunderId);
      if (target) {
        setSelectedId(target.id);
        if (!isDueForReview(target)) {
          setQueueFilter('all');
        }
      }
    } else if (initialCategory && initialCategory !== 'all') {
      const hasDueInCat = latest.some((b) => b.category === initialCategory && isDueForReview(b));
      setQueueFilter(hasDueInCat ? 'due' : 'all');
    }
  }, [initialBlunderId, initialCategory, navNonce]);

  const selectedBlunder = useMemo(() => {
    if (selectedId) {
      const exact = blunders.find((b) => b.id === selectedId);
      if (exact) return exact;
    }
    return filteredBlunders[0] || blunders[0] || null;
  }, [blunders, filteredBlunders, selectedId]);

  // Practice Board State
  const [chessInstance, setChessInstance] = useState<Chess>(() =>
    selectedBlunder ? new Chess(selectedBlunder.fen) : new Chess()
  );
  const [status, setStatus] = useState<'thinking' | 'solved' | 'failed'>('thinking');
  const [message, setMessage] = useState<string>('');
  const [lastMove, setLastMove] = useState<Key[] | undefined>(undefined);
  const [hintShown, setHintShown] = useState<boolean>(false);
  const [pendingPromotion, setPendingPromotion] = useState<{ orig: Key; dest: Key } | null>(null);

  const attemptStartedAtRef = useRef<number>(Date.now());
  const selectedBlunderKey = selectedBlunder?.id;

  useEffect(() => {
    if (selectedBlunder) {
      setChessInstance(new Chess(selectedBlunder.fen));
      setStatus('thinking');
      setHintShown(false);
      setPendingPromotion(null);
      setMessage(
        `Bu konumda daha önce "${selectedBlunder.playedSan}" oynamıştın. Doğru hamleyi bul!`
      );
      setLastMove(undefined);
      attemptStartedAtRef.current = Date.now();
    }
  }, [selectedBlunderKey]);

  const refreshList = (selectNextDue: boolean = false) => {
    const list = blunderBookService.getAll();
    setBlunders(list);
    onDataChange?.();
    if (selectNextDue) {
      const nextDue = list.find((b) => isDueForReview(b) && b.id !== selectedBlunder?.id);
      if (nextDue) {
        setSelectedId(nextDue.id);
      } else {
        setSelectedId(list[0]?.id || null);
      }
    } else if (selectedBlunder && !list.some((b) => b.id === selectedBlunder.id)) {
      setSelectedId(list[0]?.id || null);
    }
  };

  const handleDelete = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    blunderBookService.delete(id);
    refreshList(false);
  };

  const handleClearAll = () => {
    if (window.confirm('Tüm kayıtlı hatalarınızı silmek istediğinize emin misiniz?')) {
      blunderBookService.clear();
      setSelectedId(null);
      refreshList(false);
    }
  };

  const getDests = (): Map<Key, Key[]> => {
    const dests = new Map<Key, Key[]>();
    if (status === 'solved') return dests;

    chessInstance.moves({ verbose: true }).forEach((m) => {
      const from = m.from as Key;
      const to = m.to as Key;
      if (!dests.has(from)) dests.set(from, []);
      dests.get(from)!.push(to);
    });
    return dests;
  };

  const applyMove = (orig: Key, dest: Key, promotion: 'q' | 'r' | 'b' | 'n' = 'q') => {
    if (!selectedBlunder || status === 'solved') return;

    const currentChess = new Chess(chessInstance.fen());
    let attemptedMove;
    try {
      attemptedMove = currentChess.move({ from: orig, to: dest, promotion });
    } catch {
      return;
    }
    if (!attemptedMove) return;

    setPendingPromotion(null);
    setLastMove([orig, dest]);
    setChessInstance(currentChess);

    const solveMs = Math.max(500, Date.now() - attemptStartedAtRef.current);
    const solveSec = (solveMs / 1000).toFixed(1);

    if (attemptedMove.san === selectedBlunder.bestMoveSan) {
      setStatus('solved');
      soundManager.playSuccess();
      // If user used hint, pass slow solveMs so SM-2 stays conservative
      const effectiveMs = hintShown ? 40_000 : solveMs;
      const updated = blunderBookService.recordAttempt(selectedBlunder.id, true, effectiveMs);
      const nextText = updated ? formatDueStatusTr(updated) : 'Yarın';
      const streakText = updated ? `Seri: ${updated.streak}/3` : '';
      setMessage(
        `✅ Doğru hamle "${selectedBlunder.bestMoveSan}" (${solveSec} sn). Sonraki tekrar: ${nextText}${streakText ? ` • ${streakText}` : ''}. ${selectedBlunder.explanation}`
      );
      confetti({ particleCount: 60, spread: 55, origin: { y: 0.65 } });
      refreshList(false);
    } else {
      setStatus('failed');
      soundManager.playError();
      blunderBookService.recordAttempt(selectedBlunder.id, false, solveMs);
      setMessage(
        `❌ "${attemptedMove.san}" doğru hamle değil (önerilen: ${selectedBlunder.bestMoveSan}). Tekrar aralığı sıfırlandı — 10 dk sonra tekrar sorulacak.`
      );
      refreshList(false);
    }
  };

  const handleUserMove = (orig: Key, dest: Key) => {
    if (!selectedBlunder || status === 'solved') return;
    const piece = chessInstance.get(orig as Parameters<Chess['get']>[0]);
    const isPromoRank = dest[1] === '8' || dest[1] === '1';
    if (piece?.type === 'p' && isPromoRank) {
      const legalPromos = chessInstance
        .moves({ verbose: true })
        .filter((m) => m.from === orig && m.to === dest && m.promotion);
      if (legalPromos.length > 0) {
        setPendingPromotion({ orig, dest });
        return;
      }
    }
    applyMove(orig, dest, 'q');
  };

  const handleResetCurrent = () => {
    if (selectedBlunder) {
      setChessInstance(new Chess(selectedBlunder.fen));
      setStatus('thinking');
      setHintShown(false);
      setPendingPromotion(null);
      setMessage(
        `Bu konumda daha önce "${selectedBlunder.playedSan}" oynamıştın. Doğru hamleyi bul!`
      );
      setLastMove(undefined);
      attemptStartedAtRef.current = Date.now();
    }
  };

  const handleShowHint = () => {
    if (!selectedBlunder || status === 'solved') return;
    setHintShown(true);
    try {
      const sim = new Chess(selectedBlunder.fen);
      const mv = sim.move(selectedBlunder.bestMoveSan);
      if (mv) {
        setMessage(
          `💡 İpucu: ${mv.from} karesindeki taşı ${mv.to} karesine oynamayı dene (${selectedBlunder.bestMoveSan}).`
        );
      }
    } catch {
      setMessage(`💡 İpucu: Önerilen hamle ${selectedBlunder.bestMoveSan}.`);
    }
  };

  const hintArrows = useMemo<[string, string, string?][]>(() => {
    if (!hintShown || !selectedBlunder || status === 'solved') return [];
    try {
      const sim = new Chess(selectedBlunder.fen);
      const mv = sim.move(selectedBlunder.bestMoveSan);
      if (mv && mv.from !== mv.to) return [[mv.from, mv.to, 'blue']];
    } catch {
      // ignore
    }
    return [];
  }, [hintShown, selectedBlunder, status]);

  const handleGoNextDue = () => {
    const nextDue = dueBlunders.find((b) => b.id !== selectedBlunder?.id);
    if (nextDue) {
      setSelectedId(nextDue.id);
    } else if (filteredBlunders.length > 1 && selectedBlunder) {
      const idx = filteredBlunders.findIndex((b) => b.id === selectedBlunder.id);
      const next = filteredBlunders[(idx + 1) % filteredBlunders.length];
      setSelectedId(next.id);
    }
  };

  if (blunders.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 px-4 text-center max-w-lg mx-auto">
        <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 mb-4 shadow-lg">
          <BookOpen className="w-8 h-8" />
        </div>
        <h3 className="text-xl font-bold text-white mb-2">Hata Defterin Henüz Boş</h3>
        <p className="text-sm text-slate-400 leading-relaxed mb-4">
          Açılış Okulu veya Serbest Oyun ekranında yaptığın hataları (<span className="font-mono text-orange-300">?</span> /{' '}
          <span className="font-mono text-rose-300">??</span>) tek tıkla buraya kaydettiğinde, sistem SM-2 aralıklı tekrar takvimiyle o konumları unutma eşiğinde sana yeniden sorar.
        </p>
      </div>
    );
  }

  const turnColor = chessInstance.turn() === 'w' ? 'white' : 'black';
  const masteredCount = blunders.filter((b) => b.isMastered).length;
  const recurringCount = blunders.filter((b) => b.occurrenceCount > 1).length;
  const activeCategories = ALL_MISTAKE_CATEGORIES.filter((cat) =>
    blunders.some((b) => b.category === cat)
  );
  const selectedMeta = selectedBlunder ? MISTAKE_CATEGORY_META[selectedBlunder.category] : null;
  const nextDueAvailable = dueBlunders.some((b) => b.id !== selectedBlunder?.id);

  return (
    <div className="flex flex-col lg:flex-row gap-6 w-full max-w-7xl mx-auto px-2 sm:px-4 py-3">
      {/* Sol Sütun: Etkileşimli Tekrar Tahtası */}
      <div className="flex-1 flex flex-col items-center justify-start bg-slate-900/85 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl">
        {queueFilter === 'due' &&
        dueBlunders.length === 0 &&
        status !== 'solved' &&
        status !== 'failed' ? (
          <div className="my-auto py-12 text-center space-y-3 max-w-md">
            <div className="mx-auto w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-emerald-400">
              <CheckCircle2 className="w-7 h-7" />
            </div>
            <h3 className="text-lg font-black text-white">Bugünkü Tekrarlar Tamamlandı!</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              Vadesi gelen tüm hatalarını çözdün. SM-2 takvimi her konumu doğru çözme hızına göre en uygun günde yeniden karşına getirecek.
            </p>
            <button
              type="button"
              onClick={() => setQueueFilter('all')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 border border-slate-700 px-4 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700 transition"
            >
              <span>Tüm Kayıtları Gör ({blunders.length})</span>
            </button>
          </div>
        ) : selectedBlunder ? (
          <>
            <div className="w-full flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3 mb-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {selectedMeta && (
                    <span
                      className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${selectedMeta.badgeClass}`}
                    >
                      {selectedMeta.label}
                    </span>
                  )}
                  <span className="text-xs text-slate-300 font-semibold">
                    {selectedBlunder.openingName}
                  </span>
                  {selectedBlunder.occurrenceCount > 1 && (
                    <span className="inline-flex items-center gap-0.5 rounded-md bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                      <Repeat className="w-2.5 h-2.5" />
                      {selectedBlunder.occurrenceCount}x tekrar
                    </span>
                  )}
                </div>
                <h2 className="text-sm font-bold text-white">
                  Yanlış Hamle:{' '}
                  <span className="text-rose-400 font-mono line-through">{selectedBlunder.playedSan}</span>
                  <span className="text-slate-500 mx-2">•</span>
                  <span className="text-xs font-normal text-slate-400">
                    Seri: <strong className="text-slate-200">{selectedBlunder.streak}/3</strong> •{' '}
                    {formatDueStatusTr(selectedBlunder)}
                  </span>
                </h2>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleShowHint}
                  disabled={status === 'solved'}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 text-xs font-bold text-amber-300 hover:bg-amber-500/25 transition disabled:opacity-40"
                >
                  <Lightbulb className="w-3.5 h-3.5" />
                  <span>İpucu</span>
                </button>
                <button
                  type="button"
                  onClick={handleResetCurrent}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 hover:bg-slate-700 transition"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Sıfırla</span>
                </button>
              </div>
            </div>

            <div className="w-full max-w-[450px] aspect-square mb-3.5">
              <Chessboard
                fen={chessInstance.fen()}
                orientation={turnColor}
                turnColor={turnColor}
                interactive={status !== 'solved'}
                dests={getDests()}
                onMove={handleUserMove}
                arrows={hintArrows}
                lastMove={lastMove}
                check={chessInstance.inCheck()}
              />
            </div>

            {/* Inline Promotion Picker */}
            {pendingPromotion && (
              <div className="w-full max-w-[450px] mb-3 rounded-xl border border-amber-500/50 bg-amber-950/35 p-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-amber-200">Terfi Taşını Seç:</span>
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      { code: 'q', label: '♕ Vezir' },
                      { code: 'n', label: '♘ At' },
                      { code: 'r', label: '♖ Kale' },
                      { code: 'b', label: '♗ Fil' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.code}
                      type="button"
                      onClick={() => applyMove(pendingPromotion.orig, pendingPromotion.dest, p.code)}
                      className="rounded-lg border border-amber-400/40 bg-slate-900 px-2.5 py-1 text-xs font-bold text-amber-100 hover:bg-amber-500/20"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Geri Bildirim & Sonraki Tekrar Aksiyonu */}
            <div
              className={`w-full max-w-[450px] p-3 rounded-xl border text-xs font-medium leading-relaxed space-y-2.5 ${
                status === 'solved'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                  : status === 'failed'
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                  : 'border-slate-800 bg-slate-950/70 text-slate-300'
              }`}
            >
              <p>{message}</p>
              {status === 'solved' && (nextDueAvailable || filteredBlunders.length > 1) && (
                <button
                  type="button"
                  onClick={handleGoNextDue}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-emerald-950 hover:bg-emerald-400 transition"
                >
                  <span>{nextDueAvailable ? 'Sonraki Vadesi Gelen Hataya Geç' : 'Sonraki Kayda Geç'}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
              {status === 'failed' && (
                <button
                  type="button"
                  onClick={handleResetCurrent}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-bold text-rose-200 hover:bg-rose-500/25 transition"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Şimdi Tekrar Dene</span>
                </button>
              )}
            </div>
          </>
        ) : null}
      </div>

      {/* Sağ Sütun: SM-2 Kuyruğu, İstatistikler ve Kategori Filtreleri */}
      <div className="w-full lg:w-[400px] flex flex-col gap-3.5 shrink-0">
        {/* 3'lü İstatistik Özeti */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3">
            <span className="text-[10px] font-semibold text-slate-400 block mb-1">Bugün Tekrar</span>
            <div className="flex items-center gap-1.5">
              <Flame className={`w-4 h-4 ${dueBlunders.length > 0 ? 'text-amber-400' : 'text-slate-600'}`} />
              <span className="text-lg font-black text-white">{dueBlunders.length}</span>
            </div>
          </div>

          <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3">
            <span className="text-[10px] font-semibold text-slate-400 block mb-1">Pekiştirilen</span>
            <div className="flex items-center gap-1.5">
              <Trophy className="w-4 h-4 text-emerald-400" />
              <span className="text-lg font-black text-emerald-400">{masteredCount}</span>
            </div>
          </div>

          <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3">
            <span className="text-[10px] font-semibold text-slate-400 block mb-1">Tekrarlanan</span>
            <div className="flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-rose-400" />
              <span className="text-lg font-black text-rose-300">{recurringCount}</span>
            </div>
          </div>
        </div>

        {/* Kuyruk Sekmeleri + Kategori Filtreleri */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/80 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setQueueFilter('due')}
                className={`rounded-md px-2.5 py-1 font-bold transition ${
                  queueFilter === 'due'
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Vadesi Gelen ({dueBlunders.length})
              </button>
              <button
                type="button"
                onClick={() => setQueueFilter('all')}
                className={`rounded-md px-2.5 py-1 font-bold transition ${
                  queueFilter === 'all'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Tümü ({blunders.length})
              </button>
            </div>

            <button
              type="button"
              onClick={handleClearAll}
              className="flex items-center gap-1 text-[11px] text-rose-400 hover:text-rose-300 font-semibold"
            >
              <Trash2 className="w-3 h-3" />
              <span>Temizle</span>
            </button>
          </div>

          {activeCategories.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setCategoryFilter('all')}
                className={`rounded-md border px-2 py-0.5 text-[10px] font-bold transition ${
                  categoryFilter === 'all'
                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                Tüm Motifler
              </button>
              {activeCategories.map((cat) => {
                const meta = MISTAKE_CATEGORY_META[cat];
                const active = categoryFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`rounded-md border px-2 py-0.5 text-[10px] font-bold transition ${
                      active
                        ? meta.badgeClass
                        : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {meta.shortLabel}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Hata Kartları Listesi */}
        <div className="flex flex-col gap-2 max-h-[500px] overflow-y-auto pr-1">
          {filteredBlunders.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-center text-xs text-slate-400">
              Bu filtrede bekleyen kayıt yok.
            </div>
          ) : (
            filteredBlunders.map((item) => {
              const isSelected = selectedBlunder?.id === item.id;
              const isDue = isDueForReview(item);
              const meta = MISTAKE_CATEGORY_META[item.category];
              return (
                <div
                  key={item.id}
                  onClick={() => setSelectedId(item.id)}
                  className={`p-3 rounded-xl border transition cursor-pointer flex items-start justify-between gap-2.5 ${
                    isSelected
                      ? 'border-amber-500/60 bg-amber-500/10'
                      : 'border-slate-800 bg-slate-900/75 hover:border-slate-700'
                  }`}
                >
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`rounded border px-1.5 py-0.2 text-[9px] font-bold ${meta.badgeClass}`}>
                        {meta.shortLabel}
                      </span>
                      <span className="text-xs font-bold text-white truncate">{item.openingName}</span>
                    </div>

                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="text-rose-400 font-mono font-bold line-through">
                        {item.playedSan}
                      </span>
                      <ArrowRight className="w-3 h-3 text-slate-500" />
                      <span className="text-emerald-400 font-mono font-bold">
                        {item.bestMoveSan}
                      </span>
                      {item.occurrenceCount > 1 && (
                        <span className="text-[10px] font-bold text-rose-300">
                          ({item.occurrenceCount}x)
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-[10px]">
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          isDue
                            ? 'text-amber-300'
                            : item.isMastered
                            ? 'text-emerald-400'
                            : 'text-slate-400'
                        }`}
                      >
                        <Clock className="w-2.5 h-2.5" />
                        {formatDueStatusTr(item)}
                      </span>
                      <span className="text-slate-600">•</span>
                      <span className="text-slate-400 font-mono">Seri {item.streak}/3</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => handleDelete(item.id, e)}
                    title="Listeden Kaldır"
                    className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
