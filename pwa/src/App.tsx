import { useEffect, useState } from 'react';
import { AppProvider } from './context/AppContext';
import { SettingsBanner } from './components/common/SettingsBanner';
import { Toast } from './components/common/Toast';
import { CompactNavigation, Sidebar } from './components/layout/Sidebar';
import { SuggestView } from './components/views/SuggestView';
import { AllView } from './components/views/AllView';
import { ReviewView } from './components/views/ReviewView';
import { RoutinesView } from './components/views/RoutinesView';
import { SettingsView } from './components/views/SettingsView';
import { DetailView } from './components/views/DetailView';
import { EditView } from './components/views/EditView';
import { useAppState } from './hooks/useAppState';
import { useSync } from './hooks/useSync';
import { useHistory, pushNav } from './hooks/useHistory';
import { useShortcuts, isTypingTarget } from './hooks/useShortcuts';
import { ShortcutHelp } from './components/common/ShortcutHelp';
import type { AppState } from './context/reducer';

function AppShell() {
  useSync();
  useHistory();
  const [isSingleColumn, setIsSingleColumn] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 680px)').matches : false,
  );

  const { state, dispatch } = useAppState();
  const { currentView, editingTaskId, detailTaskId } = state;
  const [helpOpen, setHelpOpen] = useState(false);

  function goTo(view: AppState['currentView']) {
    dispatch({ type: 'SET_PROJECT_FILTER', id: null });
    dispatch({ type: 'SET_VIEW', view });
    pushNav({ view, detailId: null, editId: null });
  }

  // Global keys. Bare keys never fire while typing; the help sheet owns the keyboard while open.
  useShortcuts([
    { keys: 'g t', run: () => goTo('suggest') },
    { keys: 'g a', run: () => goTo('all') },
    { keys: 'g r', run: () => goTo('review') },
    { keys: 'g o', run: () => goTo('routines') },
    { keys: '?', run: () => setHelpOpen(true) },
  ], !helpOpen && !editingTaskId);

  // Escape backs out of a task opened full-width.
  useEffect(() => {
    function onEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || isTypingTarget(event.target)) return;
      if (helpOpen || editingTaskId || !detailTaskId) return;
      dispatch({ type: 'SET_DETAIL', id: null });
      pushNav({ view: currentView, detailId: null, editId: null });
    }
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [helpOpen, editingTaskId, detailTaskId, currentView, dispatch]);

  // Register service worker
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(err =>
        console.warn('SW registration failed:', err),
      );
    }
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 680px)');
    const legacyMedia = media as MediaQueryList & {
      addListener?: (listener: (this: MediaQueryList, ev: MediaQueryListEvent) => unknown) => void;
      removeListener?: (listener: (this: MediaQueryList, ev: MediaQueryListEvent) => unknown) => void;
    };
    const updateLayout = () => setIsSingleColumn(media.matches);
    updateLayout();

    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', updateLayout);
      return () => media.removeEventListener('change', updateLayout);
    }

    if (typeof legacyMedia.addListener === 'function') {
      legacyMedia.addListener(updateLayout);
      return () => legacyMedia.removeListener?.(updateLayout);
    }

    return undefined;
  }, []);

  function renderMain() {
    if (editingTaskId) return <EditView />;
    if (detailTaskId && (currentView !== 'all' || isSingleColumn)) return <DetailView />;
    switch (currentView) {
      case 'suggest': return <SuggestView />;
      case 'all': return <AllView />;
      case 'review': return <ReviewView />;
      case 'routines': return <RoutinesView />;
      case 'settings': return <SettingsView />;
    }
  }

  return (
    <div className={`app-shell app-shell-${currentView}`}>
      <Sidebar onShowHelp={() => setHelpOpen(true)} />
      <CompactNavigation />
      <main id="app">
        <SettingsBanner />
        {renderMain()}
      </main>
      <Toast />
      {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}
