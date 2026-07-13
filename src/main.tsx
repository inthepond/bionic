import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { useAppStore } from './store';
import './styles.css';

// Dev-only handle for the E2E suite (harness/e2e): tests read store state
// (files, checksums, replay artifacts) instead of scraping the DOM. Absent
// from production builds.
if (import.meta.env.DEV) {
  (window as unknown as { __bionicStore?: typeof useAppStore }).__bionicStore = useAppStore;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
