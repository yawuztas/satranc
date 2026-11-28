import { useState, useCallback } from 'react';
import './App.css';
import { Navbar, type TabType } from './components/Navbar';
import { TodayDashboard } from './components/TodayDashboard';
import { TeacherWorkspace } from './components/TeacherWorkspace';
import { FreeBoard } from './components/FreeBoard';
import { AcademyView, type AcademySubTab } from './components/AcademyView';
import { PuzzlesView, type PuzzlesSubTab } from './components/PuzzlesView';
import { SettingsView } from './components/SettingsView';
import type { AppNavigationTarget } from './components/GameDiagnosis';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { AuthModal } from './components/AuthModal';

import { ErrorBoundary } from './components/ErrorBoundary';

function AppShell() {
  const { dataRevision } = useAuth();
  const [currentTab, setCurrentTab] = useState<TabType>('today');
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(false);
  const [subTabHint, setSubTabHint] = useState<{
    academy?: AcademySubTab;
    puzzles?: PuzzlesSubTab;
  }>({});

  const handleNavigate = useCallback((target: AppNavigationTarget) => {
    if (target.tab === 'academy' && target.subTab) {
      setSubTabHint((prev) => ({ ...prev, academy: target.subTab as AcademySubTab }));
    } else if (target.tab === 'puzzles' && target.subTab) {
      setSubTabHint((prev) => ({ ...prev, puzzles: target.subTab as PuzzlesSubTab }));
    }
    setCurrentTab(target.tab);
  }, []);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col selection:bg-amber-500 selection:text-amber-950">
      {/* Top Navbar */}
      <Navbar
        currentTab={currentTab}
        onTabChange={setCurrentTab}
        onOpenAuth={() => setAuthModalOpen(true)}
      />

      {/* Main Content Area */}
      <main className="app-main flex-1 flex flex-col justify-start">
        <ErrorBoundary key={dataRevision}>
          {currentTab === 'today' && <TodayDashboard onNavigate={handleNavigate} />}
          {currentTab === 'coach' && <TeacherWorkspace />}
          {currentTab === 'free' && <FreeBoard />}
          {currentTab === 'academy' && <AcademyView initialSubTab={subTabHint.academy} />}
          {currentTab === 'puzzles' && (
            <PuzzlesView initialSubTab={subTabHint.puzzles} onNavigate={handleNavigate} />
          )}
          {currentTab === 'settings' && <SettingsView onOpenAuth={() => setAuthModalOpen(true)} />}
        </ErrorBoundary>
      </main>

      <AuthModal isOpen={authModalOpen} onClose={() => setAuthModalOpen(false)} />

      <footer className="border-t border-slate-800 px-4 py-3 text-center text-xs text-slate-500">
        Satranç Akademisi
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppShell />
    </AuthProvider>
  );
}
