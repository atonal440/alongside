import { lazy, Suspense, useCallback, useState } from 'react';
import { AppProvider } from './context/AppContext';
import { SettingsBanner } from './components/common/SettingsBanner';
import { ProjectDialog } from './components/projects/ProjectDialog';
import { Toast } from './components/common/Toast';
import { TopBar } from './components/layout/TopBar';
import { MenuDrawer } from './components/layout/MenuDrawer';
import { TasksView } from './components/tasks/TasksView';
import { SettingsView } from './components/views/SettingsView';
import { TagsView } from './components/views/TagsView';
import { EditView } from './components/views/EditView';
import { useAppState } from './hooks/useAppState';
import { useSync } from './hooks/useSync';
import { useHistory } from './hooks/useHistory';
import { useCalendar } from './hooks/useCalendar';
import { useNavigate } from './hooks/useNavigate';
import { useShortcuts } from './hooks/useShortcuts';
import { ShortcutHelp } from './components/common/ShortcutHelp';
import { nextLayout } from './domain/layout';
import { RetainedOps } from './components/layout/RetainedOps';

// Lazy-loaded so the rrule library is only fetched when the Routines view is opened.
const RoutinesView = lazy(() => import('./components/views/RoutinesView').then(m => ({ default: m.RoutinesView })));

function AppShell() {
  useSync();
  useHistory();
  useCalendar();
  const { state } = useAppState();
  const { goTo, showLayout } = useNavigate();
  const { currentView, editingTaskId, taskLayout } = state;
  const [helpOpen, setHelpOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [addingProject, setAddingProject] = useState(false);
  const closeNewProject = useCallback(() => setAddingProject(false), []);

  function focusCapture() {
    document.querySelector<HTMLInputElement>('.capture-input')?.focus();
  }

  // Global keys. Bare keys never fire while typing; an open dialog (menu, help) owns the keyboard.
  useShortcuts([
    { keys: 'g t', run: () => goTo('tasks') },
    { keys: 'g o', run: () => goTo('routines') },
    { keys: 'v', run: () => showLayout(nextLayout(taskLayout)) },
    { keys: 'm', run: () => setMenuOpen(true) },
    { keys: 'c', run: focusCapture },
    { keys: '?', run: () => setHelpOpen(true) },
  ], !helpOpen && !editingTaskId);

  function renderMain() {
    if (editingTaskId) return <EditView />;
    switch (currentView) {
      case 'tasks': return <TasksView />;
      case 'routines': return <Suspense fallback={null}><RoutinesView /></Suspense>;
      case 'tags': return <TagsView />;
      case 'settings': return <SettingsView />;
    }
  }

  return (
    <div className="app-shell">
      <TopBar onMenu={() => setMenuOpen(true)} menuOpen={menuOpen} />
      <main id="app">
        <SettingsBanner />
        <RetainedOps />
        {renderMain()}
      </main>
      <Toast />
      {menuOpen && <MenuDrawer onClose={() => setMenuOpen(false)} onShowHelp={() => setHelpOpen(true)} onNewProject={() => { setMenuOpen(false); setAddingProject(true); }} />}
      {addingProject && <ProjectDialog project={null} onClose={closeNewProject} />}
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
