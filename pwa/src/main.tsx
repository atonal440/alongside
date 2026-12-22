import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './layouts.css';
import App from './App';
import { startThemeUpdates } from './domain/theme';

startThemeUpdates();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
