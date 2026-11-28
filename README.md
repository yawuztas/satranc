# ♟️ Satranç Akademisi — Interactive Chess Academy & XAI Coach

<p align="center">
  <strong>Local-first, zero-backend chess training platform with DecodeChess-style Explainable AI (XAI), Chess.com-style move classification, an unlimited visual opening tree, auto-play opening previews, and a 3,815-opening &amp; 1,312-gambit encyclopedia — all running directly in your browser.</strong>
</p>

<p align="center">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white&style=flat-square" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white&style=flat-square" />
  <img alt="Vite 8" src="https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white&style=flat-square" />
  <img alt="Tailwind CSS 4" src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white&style=flat-square" />
  <img alt="Stockfish WASM" src="https://img.shields.io/badge/Engine-Stockfish_WASM-10B981?style=flat-square" />
  <img alt="Local First" src="https://img.shields.io/badge/Architecture-100%25_Browser_Local--First-F59E0B?style=flat-square" />
</p>

> 🇹🇷 **Detaylı Türkçe dokümantasyon için aşağı kaydırın veya [README_TR.md](./README_TR.md) dosyasına göz atın.**

---

## 🌟 Highlights & Core Modules

### 0. 🎯 Daily Learning Loop & Personal Diagnosis (`Bugün` & `Oyun Teşhisi`)
Connects every module in the app into one closed training cycle:
- **"Bugün Ne Çalışayım?" (`TodayDashboard`):** Opens with one concrete daily target and a 3-step, **10-minute recommended plan** (`4 + 3 + 3` min) that adapts automatically between starter onboarding and personalized drills.
- **PGN & Lichess Game Diagnosis (`GameDiagnosis`):** Paste 1–5 PGNs or enter any public Lichess username (no token required). An isolated 2-pass Stockfish analyzer (depth-8 scan skipping book moves → depth-11 verification on turning points) detects your top 2–3 recurring weaknesses (`Boşta Taş`, `Açılış`, `Taktik`, `Oyunsonu`, `Şah Güvenliği`, `Konumsal`) and feeds verified mistakes straight into your SM-2 Blunder Book.
- **True SM-2 Spaced Repetition (`Hata Defteri`):** Replaces simple solve counters with real interval expansion (`1d → 4d → 10d+`), 10-minute retry on mistakes, speed-sensitive ease adjustment, and `streak >= 3` + `interval >= 7d` mastery.
- **Recurrence Progress Tracking:** Measures not only `% Accuracy`, but whether the **same mistake category per game** is decreasing (`Azalıyor` / `Artıyor` / `Sabit`) across recent vs earlier matches.

### 1. 🎯 Opening School & Live XAI Coach (`Açılış Okulu & Koç`)
A clean, real-time coaching cockpit powered by algorithmic chess intelligence rather than canned text:
- **🌳 Unlimited Visual Opening Tree (`Görsel Açılış Ağacı`)**
  - Filter continuations by **⭐ Mainline (`Ana Hat`)**, **🔥 Gambits (`Gambitler`)**, or **🌐 All (`Tümü`)**, with expandable full-branch coverage (no arbitrary 4-move cap).
  - **Clickable 2nd-Level Sub-Branches:** See the opponent's top responses right beneath each move and click any sub-branch to play both plies atomically into that variation.
  - Master-game win/draw/loss distribution bars for every candidate branch.
- **🎬 Auto-Play Preview Mode (`Açılışın Devamını İzle` ↔ `İlk Haline Dön`)**
  - Click **`▶ İzle`** on any branch or the root position to snapshot your current game, pause engine/bot noise, and watch 6–10 plies of that opening or gambit animate smoothly on the board with sound.
  - One click on **`↩ İlk Haline Dön`** restores your exact pre-preview board and move history; or click **`🎯 Buradan Devam Et`** to take over right from the previewed position.
- **🧭 Focused 3-Tab Coach Cockpit:** Always-visible At-a-Glance strip (`🟢 En İyi Plan` + `🔴 Rakip Tehdidi`) above three clean tabs — **🌳 Opening Tree (`Açılış Ağacı`)**, **🧠 Deep Analysis (`Detaylı Analiz`)**, and **💬 Ask Coach (`Koça Sor`)** with 1-click tactical prompts that work both offline (local Stockfish/bitboard coach) and live with Google Gemini.
- **🧠 DecodeChess-Style Explainable AI (XAI)**
  - **Null-Move Threat Radar (`Rakip Ne İstiyor?` — 🔴 Red Arrow):** Thresholded null-move search reveals concrete opponent threats (checkmates, captures, tactical strikes) instead of noisy positional moves.
  - **Classical Evaluation Deltas (`En İyi Plan & Nedeni` — 🟢 Green Arrow):** Uses pre-NNUE Stockfish `eval` term deltas (`Mobility`, `King Safety`, `Threats`, `Space`, `Pawns`, `Passed Pawns`) combined with `chessops` bitboard/ray-tracing geometry to explain *why* a move works.
  - **Board Tactical Radar (`Tahta Taktik Radarı`):** Instant bitboard detection of hanging pieces, absolute/relative pins, and active forks highlighted directly on the board.
  - **Optional Gemini Coach Synthesis:** Bring your own Google AI Studio API key (`localStorage`) for concise, debounced natural-language coaching summaries. Everything works 100% offline without a key.

### 2. 📚 3,815 Opening & 1,312 Gambit Encyclopedia (`Kütüphane`)
Integrated directly as a sub-tab inside `Açılış Okulu & Koç`:
- **🌟 Daily Opening & 🔥 Daily Gambit (`Günün Keşifleri`):** Deterministic daily picks that refresh every calendar day, plus **`Rastgele Gambit`** and **`Rastgele Keşfet`** buttons for unlimited discovery.
- **Instant Search & Smart Filters:** Search across Turkish names, English names, ECO codes, or move sequences (e.g., `Muzio`, `Sicilya`, `Stafford`, `C50`, `f4`), filter by `🔥 Gambit & Saldırı (1.312)`, `1. e4`, `1. d4`, `1. Nf3 / c4`, or `⭐ Favorilerim`, and sort by Popularity, ECO, or Depth.
- **⭐ Personal Repertoire (Favorites):** Star any opening or gambit to build a persistent personal repertoire saved in `localStorage`.
- **Live Interactive Preview Board & 1-Click Coach Handoff:** Click any entry to watch it play out step-by-step (`▶ Oynat` / `⏸ Duraklat` / `◀` / `▶` / flip board), then hit **`🎯 Bu Açılışı Canlı Koçta Çalış`** to load it straight into the Live Coach workspace.

### 3. 📊 Chess.com-Style Move Classification & Accuracy Score
Active across both **Opening School & Coach** and **Free Play Arena**:
- Every move is automatically graded using book lookup + centipawn loss + mate detection:

| Badge | Category (TR) | Criteria |
|---|---|---|
| `📖` | **Kitap Hamlesi** | Theoretical continuation in the 3,815-opening ECO tree |
| `⭐` | **En İyi Hamle** | Engine top choice or $\le 15$ cp loss |
| `✅` | **İyi Hamle** | Solid continuation ($16\text{–}50$ cp loss) |
| `?!` | **Orta / Şüpheli** | Inaccuracy ($51\text{–}110$ cp loss) |
| `?` | **Hata** | Mistake ($111\text{–}220$ cp loss) |
| `??` | **Büyük Hata** | Blunder ($> 220$ cp loss or walks into forced mate) |

- **Live Move Rating Strip** directly beneath the board shows the move badge, pawn loss, engine's best alternative, and live **`Doğruluk: %XX`** accuracy score.
- **Persistent PGN Badges & Category Counters** beside every move in the notation list.

### 4. ⚔️ Free Play & Match Arena (`Serbest Oyun`)
- Play against **4 Stockfish depth tiers** (`Seviye 1–4`, depth 3–12, clearly labeled as non-ELO-calibrated engine depths) or **2-Player Local Mode (`2 Kişilik`)**.
- Configurable chess clocks (`3 dk Blitz`, `5 dk Blitz`, `10 dk Rapid`, `Süresiz`), toggleable Evaluation Bar, instant Move Hints, Undo, FEN/PGN clipboard export, live Chess.com accuracy tracking, and 1-click **Save to Blunder Book** (with automatic motif classification).

### 5. 🎓 Grandmaster Academy & Tactical Traps (`Akademi & Strateji` / `Tuzaklar & Taktik`)
- **Endgame Academy (`Oyunsonu — Syzygy`):** 8 interactive multi-step endgame lessons with hints, Stockfish continuation, and Syzygy 7-piece tablebase support.
- **Middlegame Coach (`Oyun Ortası & Taktik`):** 6 structured middlegame scenarios with editorial plan labels, live Stockfish current-position analysis, and playable bot continuation.
- **Interactive Strategy Guide (`Strateji Rehberi`):** 8 core positional concepts with step-by-step interactive board demonstrations.
- **Trap Trainer (`Tuzaklar & Taktik`):** 12 validated opening traps with difficulty/side filters, promotion picker (for underpromotion traps), and interactive verification, paired with your **SM-2 Blunder Book (`Hata Defteri`)** and **Game Diagnosis (`Oyun Teşhisi`)**.

---

## 🏗️ Architecture Overview

```mermaid
flowchart LR
    UI["React 19 + Chessground UI"] --> DB["ECO Catalog & Tree Engine (3,815 Openings / 1,312 Gambits)"]
    UI --> XAI["Board Feature Extractor (chessops Bitboards)"]
    UI --> SF["Stockfish Web Worker (Best Move & MultiPV)"]
    UI --> CE["Classic Eval Service (Pre-NNUE UCI eval Deltas)"]
    UI --> NM["Null-Move Threat Service (Thresholded Red Arrows)"]
    UI --> MC["Move Classifier & Accuracy Engine"]
    SF --> MC
    DB --> MC
    UI -. Optional BYOK .-> GM["Google Gemini Coach API"]
```

---

## 🛠️ Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript 6, Vite 8, Tailwind CSS 4, Lucide Icons |
| **Chess Core** | [`chess.js`](https://github.com/jhlywa/chess.js), [`chessops`](https://github.com/niklasf/chessops), [`chessground`](https://github.com/lichess-org/chessground) |
| **Engines** | Local Stockfish WASM/JS Web Workers (Main Analysis, Null-Move Threat, Pre-NNUE Classical `eval`) |
| **Opening Data** | Embedded 3,815-entry ECO & Gambit catalog + optional Lichess Masters Explorer & Syzygy 7-piece tablebases |
| **AI Synthesis** | Optional Google Gemini API (Bring Your Own Key in `localStorage`) |
| **Audio** | Synthesized Web Audio API chess sounds (zero external audio files) |

---

## 🚀 Getting Started

Requires **Node.js `22.6+`** (recommended `v24+` for native `.ts` test execution).

```bash
git clone https://github.com/yawuztas/satranc.git
cd satranc
npm install
npm run dev      # Start local dev server (http://localhost:5173)
npm test         # Run content integrity, SM-2, diagnosis & threat tests
npm run build    # Type-check & production bundle (dist/)
npm run lint     # Run oxlint checks
```

> **Optional AI Coach:** Open **⚙️ Ayarlar** (or click `API Anahtarı` inside Live Coach) and paste a free [Google AI Studio](https://aistudio.google.com/) API key. Keys stay strictly in your browser's `localStorage`. Without a key, all chess engines, opening trees, gambit previews, move classifications, and tactical radars work completely offline.

> **Optional Multi-User Cloud Sync (Firebase Spark Free Tier):** Without Firebase config, everything saves locally in guest mode. To enable personal accounts (Email/Password & Google Sign-In) with Firestore cross-device sync, create a free Firebase Spark project, enable Authentication (Email/Password + Google) & Firestore, publish [`firestore.rules`](./firestore.rules), copy [`.env.example`](./.env.example) to `.env.local`, and fill in your `VITE_FIREBASE_*` keys.

---

## 📁 Project Structure

```text
src/
├── components/
│   ├── TeacherWorkspace.tsx   # Live XAI Coach, Unlimited Opening Tree, Auto-Play Preview, Move Scoring
│   ├── OpeningLibrary.tsx     # 3,815 Opening & 1,312 Gambit Encyclopedia, Daily Picks, Favorites, Preview Board
│   ├── FreeBoard.tsx          # Free Play Arena (800–2200+ ELO Bots, 2P Local, Clocks, Accuracy Scoring)
│   ├── Chessboard.tsx         # Chessground React wrapper with auto-legal dests & safe arrow rendering
│   ├── EvaluationBar.tsx      # Smooth Stockfish centipawn / mate evaluation bar
│   ├── AcademyView.tsx        # Endgame Academy, Middlegame Coach & Strategy Guide
│   ├── PuzzlesView.tsx        # Trap Trainer (12 validated traps) & Blunder Book
│   └── Navbar.tsx / SettingsView.tsx
├── data/
│   ├── openingsDatabase.ts    # Catalog indexer, Daily selector, Preview line engine, Branch directory
│   ├── allOpenings.json       # Complete ECO & Gambit dataset
│   ├── trapsData.ts / endgameData.ts / middlegameData.ts / strategyTipsData.ts
├── services/
│   ├── stockfishService.ts    # Main UCI engine & MultiPV worker
│   ├── nullMoveService.ts     # Deadlock-free Null-Move severe threat detector
│   ├── classicEvalService.ts  # Pre-NNUE Stockfish classical eval term delta extractor
│   ├── favoritesService.ts    # Persistent personal repertoire storage
│   ├── blunderBookService.ts  # Saved mistakes review storage
│   ├── lichessService.ts      # Offline-safe master stats & optional Lichess Explorer
│   └── geminiCoachService.ts  # Optional debounced Gemini coaching synthesis
└── utils/
    ├── moveClassifier.ts      # Chess.com-style move rating & accuracy percentage engine
    ├── boardFeatureExtractor.ts # chessops bitboard pins, hanging pieces, forks & move geometry
    ├── tacticalSafety.ts / sound.ts / speechCoach.ts
public/stockfish/              # Local Stockfish WASM/JS worker assets
```

---

## 🇹🇷 Türkçe Özet

**Satranç Akademisi**, tamamen tarayıcıda çalışan (**sunucusuz / yerel öncelikli**), açıklanabilir yapay zekâ (XAI) destekli kapsamlı bir satranç eğitim ve maç platformudur.

- **🎯 Günlük Öğrenme Döngüsü (`Bugün` & `Oyun Teşhisi`):** "Bugün Ne Çalışayım?" 10 dakikalık kişisel plan (`4 + 3 + 3` dk), 2 aşamalı PGN / Lichess maç teşhisi, SM-2 aralıklı tekrar (`Hata Defteri`) ve aynı hatanın maç başına azalma trendi.
- **🎯 Açılış Okulu & Canlı Koç:** Sınırsız **Görsel Açılış Ağacı** (`Ana Hat`, `Gambitler`, `Tümü`), tek tıkla 2 hamle oynatan **tıklanabilir 2. seviye alt dallar**, **`▶ Devamını İzle` ↔ `↩ İlk Haline Dön`** otomatik önizleme modu, **Null-Move Tehdit Radarı (🔴)** ve **Klasik Stockfish `eval` Fark Analizi (🟢)**.
- **📚 3.815 Açılış & 1.312 Gambit Kütüphanesi:** Her gün otomatik yenilenen **🌟 Günün Açılışı** ve **🔥 Günün Gambiti**, `🎲 Rastgele Keşfet`, anlık arama (isim / ECO / hamle), **⭐ Favorilerim (Kişisel Repertuvar)**, canlı önizleme tahtası ve tek tıkla **`🎯 Canlı Koçta Çalış`** aktarımı.
- **📊 Chess.com Tarzı Hamle Puanlama & Doğruluk Yüzdesi:** Hem `Açılış Okulu` hem `Serbest Oyun` ekranlarında her hamleye anlık kalite rozeti (`📖 Kitap`, `⭐ En İyi`, `✅ İyi`, `?! Orta`, `? Hata`, `?? Büyük Hata`, eksik kıyaslamada dürüst `— Değerlendirme Yok`), piyon kaybı, motorun en iyi önerisi ve canlı **`% Doğruluk`** karnesi.
- **⚔️ Serbest Oyun Arenası:** `Seviye 1–4 (D3–D12)` botlar veya `2 Kişilik` yerel mod, satranç saatleri, Eval çubuğu, İpucu, PGN/FEN kopyalama ve **Hata Defterine Kaydet**.
- **🎓 Akademi & Tuzaklar:** Oyunsonu (Syzygy), Oyun Ortası senaryoları, interaktif Strateji Rehberi ve 12 doğrulanmış açılış tuzağı.

> Ayrıntılı Türkçe rehber için: [README_TR.md](./README_TR.md)

---

## 📄 License

All rights reserved. Personal educational project — see repository settings.
