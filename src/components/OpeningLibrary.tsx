import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { Chess } from 'chess.js';
import type { Key } from 'chessground/types';
import { Chessboard } from './Chessboard';
import {
  OPENING_CATALOG,
  GAMBIT_CATALOG_COUNT,
  getDailyOpenings,
  getRandomOpening,
  type OpeningCatalogEntry,
} from '../data/openingsDatabase';
import { soundManager } from '../utils/sound';
import {
  Search,
  Star,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  ChevronLeft,
  ChevronRight,
  Flame,
  Shuffle,
  Sparkles,
  BookOpen,
  ArrowRight,
  RefreshCw,
  X,
} from 'lucide-react';

type LibraryFilter = 'all' | 'gambit' | 'e4' | 'd4' | 'flank' | 'favorites';
type LibrarySort = 'popular' | 'eco' | 'length';

interface OpeningLibraryProps {
  onStudyOpening: (moves: string[], autoPreview?: boolean) => void;
  favoriteIds: string[];
  onToggleFavorite: (id: string) => void;
}

interface PreviewFrame {
  fen: string;
  san?: string;
  lastMove?: [Key, Key];
  isCapture: boolean;
  isCheck: boolean;
}

const PAGE_SIZE = 30;

export const OpeningLibrary: React.FC<OpeningLibraryProps> = ({
  onStudyOpening,
  favoriteIds,
  onToggleFavorite,
}) => {
  const daily = useMemo(() => getDailyOpenings(), []);
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);

  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [sortBy, setSortBy] = useState<LibrarySort>('popular');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Preview player state
  const [selectedEntry, setSelectedEntry] = useState<OpeningCatalogEntry>(daily.dailyGambit);
  const [stepIndex, setStepIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');

  // Precompute all FEN frames for the currently selected opening
  const frames = useMemo<PreviewFrame[]>(() => {
    const chess = new Chess();
    const list: PreviewFrame[] = [
      { fen: chess.fen(), isCapture: false, isCheck: false },
    ];
    for (const san of selectedEntry.moves) {
      try {
        const mv = chess.move(san);
        if (!mv) break;
        list.push({
          fen: chess.fen(),
          san: mv.san,
          lastMove: [mv.from as Key, mv.to as Key],
          isCapture: Boolean(mv.captured),
          isCheck: chess.inCheck(),
        });
      } catch {
        break;
      }
    }
    return list;
  }, [selectedEntry]);

  // Auto-play timer for preview board
  useEffect(() => {
    if (!isPlaying) return;
    if (stepIndex >= frames.length - 1) {
      setIsPlaying(false);
      return;
    }

    const timer = window.setTimeout(() => {
      setStepIndex((prev) => {
        const nextIdx = Math.min(prev + 1, frames.length - 1);
        const frame = frames[nextIdx];
        if (frame) {
          if (frame.isCapture) soundManager.playCapture();
          else soundManager.playMove();
          if (frame.isCheck) soundManager.playCheck();
        }
        if (nextIdx >= frames.length - 1) {
          setIsPlaying(false);
        }
        return nextIdx;
      });
    }, 650);

    return () => window.clearTimeout(timer);
  }, [isPlaying, stepIndex, frames]);

  const selectAndPreview = useCallback((entry: OpeningCatalogEntry, autoPlay: boolean = true) => {
    setSelectedEntry(entry);
    setStepIndex(0);
    setIsPlaying(autoPlay);
  }, []);

  const handleTogglePlay = () => {
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    if (stepIndex >= frames.length - 1) {
      setStepIndex(0);
    }
    setIsPlaying(true);
  };

  const handleRandomDiscovery = (kind: 'all' | 'gambit' = 'all') => {
    const pick = getRandomOpening(kind, selectedEntry.id);
    selectAndPreview(pick, true);
  };

  // Filtered & sorted catalog
  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const list = OPENING_CATALOG.filter((entry) => {
      if (filter === 'gambit' && !entry.isSharpAttack) return false;
      if (filter === 'e4' && entry.firstMove !== 'e4') return false;
      if (filter === 'd4' && entry.firstMove !== 'd4') return false;
      if (filter === 'flank' && (entry.firstMove === 'e4' || entry.firstMove === 'd4')) return false;
      if (filter === 'favorites' && !favoriteSet.has(entry.id)) return false;

      if (!q) return true;
      return (
        entry.nameTr.toLowerCase().includes(q) ||
        entry.name.toLowerCase().includes(q) ||
        entry.eco.toLowerCase().includes(q) ||
        entry.pgn.toLowerCase().includes(q)
      );
    });

    const sorted = [...list];
    if (sortBy === 'popular') {
      sorted.sort((a, b) => b.popularity - a.popularity || a.plyCount - b.plyCount);
    } else if (sortBy === 'eco') {
      sorted.sort((a, b) => a.eco.localeCompare(b.eco) || a.plyCount - b.plyCount);
    } else {
      sorted.sort((a, b) => b.plyCount - a.plyCount || b.popularity - a.popularity);
    }
    return sorted;
  }, [searchQuery, filter, sortBy, favoriteSet]);

  // Reset pagination when filter or query changes
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, filter, sortBy]);

  const visibleItems = useMemo(
    () => filteredCatalog.slice(0, visibleCount),
    [filteredCatalog, visibleCount]
  );

  const currentFrame = frames[Math.min(stepIndex, frames.length - 1)] || frames[0];
  const isSelectedFavorite = favoriteSet.has(selectedEntry.id);

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 text-slate-100">
      {/* ========================================================== */}
      {/* ÜST VİTRİN: GÜNÜN AÇILIŞI + GÜNÜN GAMBİTİ + RASTGELE KEŞİF */}
      {/* ========================================================== */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 sm:p-5 shadow-xl space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-black text-white">Günün Keşifleri</h2>
            <span className="text-[11px] font-mono text-slate-400 bg-slate-950/80 border border-slate-800 px-2 py-0.5 rounded-md">
              {daily.dateKey}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleRandomDiscovery('gambit')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-bold text-rose-200 hover:bg-rose-500/25 transition"
            >
              <Flame className="h-3.5 w-3.5 text-rose-400" />
              <span>Rastgele Gambit</span>
            </button>
            <button
              type="button"
              onClick={() => handleRandomDiscovery('all')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 transition"
            >
              <Shuffle className="h-3.5 w-3.5 text-cyan-400" />
              <span>Rastgele Keşfet</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Günün Açılışı */}
          {[
            {
              tag: '🌟 Günün Açılışı',
              entry: daily.dailyOpening,
              border: 'border-amber-500/30 bg-amber-950/15',
              badge: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
            },
            {
              tag: '🔥 Günün Gambiti',
              entry: daily.dailyGambit,
              border: 'border-rose-500/35 bg-rose-950/20',
              badge: 'bg-rose-500/20 text-rose-200 border-rose-500/40',
            },
          ].map(({ tag, entry, border, badge }) => {
            const fav = favoriteSet.has(entry.id);
            return (
              <div
                key={tag}
                className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${border}`}
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${badge}`}>
                      {tag}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[11px] text-slate-400">{entry.eco}</span>
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(entry.id)}
                        aria-label="Favorilere ekle veya çıkar"
                        className={`rounded-md p-1 transition ${
                          fav
                            ? 'text-amber-400 bg-amber-500/15'
                            : 'text-slate-500 hover:text-amber-300 hover:bg-slate-800'
                        }`}
                      >
                        <Star className={`h-3.5 w-3.5 ${fav ? 'fill-amber-400' : ''}`} />
                      </button>
                    </div>
                  </div>
                  <div className="text-sm font-bold text-white leading-snug">{entry.nameTr}</div>
                  <div className="font-mono text-[11px] text-slate-400 truncate">{entry.pgn}</div>
                </div>

                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => selectAndPreview(entry, true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900/90 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:border-cyan-500/50 hover:text-cyan-200 transition"
                  >
                    <Play className="h-3 w-3 text-cyan-400" />
                    <span>Tahtada İzle</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onStudyOpening(entry.moves, false)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 px-2.5 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/30 transition"
                  >
                    <span>Koçta Çalış</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ========================================================== */}
      {/* ANA STÜDYO: SOLDA 3.820 KATALOG | SAĞDA CANLI ÖNİZLEME     */}
      {/* ========================================================== */}
      <div className="flex flex-col lg:flex-row gap-5 items-start">
        {/* SOL SÜTUN: ARAMA + FİLTRELER + KATALOG LİSTESİ */}
        <div className="w-full lg:flex-1 rounded-2xl border border-slate-800 bg-slate-900/80 p-4 sm:p-5 shadow-xl space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-cyan-400" />
              <h3 className="text-sm font-black text-white">
                Açılış & Gambit Ansiklopedisi ({OPENING_CATALOG.length.toLocaleString('tr-TR')})
              </h3>
            </div>
            <div className="flex items-center gap-1 text-[11px] bg-slate-950/80 border border-slate-800 rounded-lg p-0.5">
              {(
                [
                  { id: 'popular', label: 'Popüler' },
                  { id: 'eco', label: 'ECO' },
                  { id: 'length', label: 'Derinlik' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSortBy(s.id)}
                  className={`px-2 py-1 rounded-md font-semibold transition ${
                    sortBy === s.id
                      ? 'bg-slate-800 text-cyan-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {/* Arama Çubuğu */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Açılış adı, gambit, ECO kodu veya hamle ara (örn: Muzio, Sicilya, Stafford, C50, f4)..."
              className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 py-2.5 pl-9 pr-9 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500/60 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Kategori Filtreleri */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `Tümü (${OPENING_CATALOG.length.toLocaleString('tr-TR')})` },
                { id: 'gambit', label: `🔥 Gambit & Saldırı (${GAMBIT_CATALOG_COUNT.toLocaleString('tr-TR')})` },
                { id: 'e4', label: '1. e4' },
                { id: 'd4', label: '1. d4' },
                { id: 'flank', label: '1. Nf3 / c4 / Diğer' },
                { id: 'favorites', label: `⭐ Favorilerim (${favoriteIds.length})` },
              ] as const
            ).map((pill) => {
              const active = filter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setFilter(pill.id)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                    active
                      ? pill.id === 'gambit'
                        ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                        : pill.id === 'favorites'
                        ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                        : 'border-cyan-500/50 bg-cyan-500/20 text-cyan-200'
                      : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          <div className="text-[11px] text-slate-400 flex items-center justify-between">
            <span>
              Gösterilen: <strong className="text-slate-200">{filteredCatalog.length.toLocaleString('tr-TR')}</strong> açılış
            </span>
            <span>İzlemek için herhangi bir satıra tıklayın</span>
          </div>

          {/* Katalog Listesi */}
          <div className="max-h-[540px] overflow-y-auto space-y-2 pr-1">
            {visibleItems.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-8 text-center space-y-2">
                <p className="text-sm font-semibold text-slate-300">
                  {filter === 'favorites'
                    ? 'Henüz favori açılış eklemediniz.'
                    : 'Aramanızla eşleşen açılış bulunamadı.'}
                </p>
                <p className="text-xs text-slate-500">
                  {filter === 'favorites'
                    ? 'Beğendiğiniz açılış ve gambitlerin yanındaki ⭐ yıldızına tıklayarak kendi repertuvarınızı oluşturabilirsiniz.'
                    : 'Farklı bir anahtar kelime (ör. "Gambit", "Sicilya", "C37") veya filtre deneyin.'}
                </p>
              </div>
            ) : (
              visibleItems.map((entry) => {
                const isSelected = selectedEntry.id === entry.id;
                const fav = favoriteSet.has(entry.id);
                return (
                  <div
                    key={entry.id}
                    onClick={() => selectAndPreview(entry, true)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectAndPreview(entry, true);
                      }
                    }}
                    className={`group w-full cursor-pointer rounded-xl border p-3 transition flex items-start justify-between gap-2.5 ${
                      isSelected
                        ? 'border-cyan-500/60 bg-cyan-950/25 shadow-md'
                        : 'border-slate-800/90 bg-slate-950/65 hover:border-slate-700 hover:bg-slate-900'
                    }`}
                  >
                    <div className="min-w-0 space-y-1 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[10px] font-bold rounded bg-slate-800 text-cyan-300 px-1.5 py-0.5 border border-slate-700">
                          {entry.eco}
                        </span>
                        {entry.isGambit && (
                          <span className="rounded bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                            🔥 Gambit
                          </span>
                        )}
                        <span className="text-xs font-bold text-slate-100 group-hover:text-white truncate">
                          {entry.nameTr}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 truncate">
                        {entry.pgn}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10px] text-slate-500 font-mono">
                        {entry.plyCount} hm
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavorite(entry.id);
                        }}
                        title={fav ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                        className={`rounded-lg p-1.5 transition ${
                          fav
                            ? 'text-amber-400 bg-amber-500/15'
                            : 'text-slate-500 hover:text-amber-300 hover:bg-slate-800'
                        }`}
                      >
                        <Star className={`h-3.5 w-3.5 ${fav ? 'fill-amber-400' : ''}`} />
                      </button>
                    </div>
                  </div>
                );
              })
            )}

            {visibleCount < filteredCatalog.length && (
              <button
                type="button"
                onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                className="w-full rounded-xl border border-slate-700 bg-slate-800/80 py-2.5 text-xs font-bold text-cyan-300 hover:bg-slate-800 transition"
              >
                Daha Fazla Göster (+{Math.min(PAGE_SIZE, filteredCatalog.length - visibleCount)} / Kalan {(filteredCatalog.length - visibleCount).toLocaleString('tr-TR')})
              </button>
            )}
          </div>
        </div>

        {/* SAĞ SÜTUN: SABİT CANLI ÖNİZLEME TAHTASI */}
        <div className="w-full lg:w-[460px] shrink-0 lg:sticky lg:top-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-2xl space-y-3.5">
          {/* Seçili Açılış Başlığı */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[11px] font-bold rounded-md bg-amber-500/15 border border-amber-500/35 px-2 py-0.5 text-amber-300">
                  {selectedEntry.eco}
                </span>
                {selectedEntry.isGambit && (
                  <span className="rounded-md bg-rose-500/20 border border-rose-500/40 px-2 py-0.5 text-[11px] font-bold text-rose-200">
                    🔥 Gambit
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => onToggleFavorite(selectedEntry.id)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                  isSelectedFavorite
                    ? 'border-amber-500/40 bg-amber-500/20 text-amber-300'
                    : 'border-slate-700 bg-slate-800 text-slate-300 hover:text-amber-300'
                }`}
              >
                <Star className={`h-3.5 w-3.5 ${isSelectedFavorite ? 'fill-amber-400' : ''}`} />
                <span>{isSelectedFavorite ? 'Favoride' : 'Favoriye Ekle'}</span>
              </button>
            </div>
            <h3 className="text-sm font-black text-white leading-snug">{selectedEntry.nameTr}</h3>
            {selectedEntry.nameTr !== selectedEntry.name && (
              <p className="text-[11px] text-slate-400">{selectedEntry.name}</p>
            )}
          </div>

          {/* Önizleme Tahtası */}
          <div className="mx-auto w-full max-w-[390px] aspect-square">
            <Chessboard
              fen={currentFrame.fen}
              orientation={orientation}
              interactive={false}
              lastMove={currentFrame.lastMove}
              check={currentFrame.isCheck}
            />
          </div>

          {/* Oynatma Kontrolleri */}
          <div className="flex items-center justify-between gap-1.5 rounded-xl border border-slate-800 bg-slate-950/80 p-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setStepIndex(0);
                }}
                disabled={stepIndex === 0}
                title="Başa sar"
                className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
              >
                <SkipBack className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setStepIndex((s) => Math.max(0, s - 1));
                }}
                disabled={stepIndex === 0}
                title="Önceki hamle"
                className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleTogglePlay}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                  isPlaying
                    ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                    : 'border-cyan-500/50 bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30'
                }`}
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                <span>{isPlaying ? 'Duraklat' : stepIndex >= frames.length - 1 ? 'Tekrar İzle' : 'Oynat'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setStepIndex((s) => Math.min(frames.length - 1, s + 1));
                }}
                disabled={stepIndex >= frames.length - 1}
                title="Sonraki hamle"
                className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setStepIndex(frames.length - 1);
                }}
                disabled={stepIndex >= frames.length - 1}
                title="Sona git"
                className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
              >
                <SkipForward className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] text-slate-400">
                {stepIndex}/{frames.length - 1}
              </span>
              <button
                type="button"
                onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))}
                title="Tahtayı çevir"
                className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Tıklanabilir Hamle Dizisi */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 flex flex-wrap gap-1 font-mono text-xs max-h-24 overflow-y-auto">
            {selectedEntry.moves.map((san, idx) => {
              const ply = idx + 1;
              const isWhite = idx % 2 === 0;
              const moveNum = Math.floor(idx / 2) + 1;
              const active = stepIndex === ply;
              const played = stepIndex > ply;
              return (
                <button
                  key={`${idx}-${san}`}
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setStepIndex(ply);
                  }}
                  className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 transition ${
                    active
                      ? 'bg-cyan-500/25 text-cyan-200 font-bold border border-cyan-500/40'
                      : played
                      ? 'text-slate-200 hover:bg-slate-800'
                      : 'text-slate-500 hover:bg-slate-800 hover:text-slate-300'
                  }`}
                >
                  {isWhite && <span className="text-slate-500">{moveNum}.</span>}
                  <span>{san}</span>
                </button>
              );
            })}
          </div>

          {/* Koçta Çalış CTA */}
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onStudyOpening(selectedEntry.moves, false);
            }}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-2.5 text-xs font-black text-slate-950 shadow-lg hover:brightness-110 transition"
          >
            <span>🎯 Bu Açılışı Canlı Koçta Çalış</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
