import './zod-config';
import '@fontsource-variable/inter';
import '@fontsource-variable/newsreader';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import { Tooltip } from 'radix-ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AuthGate } from './auth/AuthGate';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Tooltip.Provider skipDelayDuration={600}>
      <AuthGate>
        <App />
      </AuthGate>
    </Tooltip.Provider>
  </StrictMode>,
);
