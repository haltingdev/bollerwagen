import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError } from './api';
import { ATTENTION_KEY } from './lib/attention';
import { registerServiceWorker } from './lib/push';
import './index.css';
import { router } from './router';

const queryClient: QueryClient = new QueryClient({
  // Attention items depend on the state of the data: reload after every change
  mutationCache: new MutationCache({ onSuccess: () => void queryClient.invalidateQueries({ queryKey: ATTENTION_KEY }) }),
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // don't retry client errors (4xx)
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    },
  },
});

// PWA: web push and offline notice (public/sw.js)
registerServiceWorker((path) => router.history.push(path));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
