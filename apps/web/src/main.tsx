import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
const Page = /^\/broadcast\/?$/.test(location.pathname)
  ? lazy(() => import('./broadcast/Broadcast'))
  : lazy(() => import('./App').then((m) => ({ default: m.App })));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  </StrictMode>,
);
