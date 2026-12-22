import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { RequestError } from './api.js';
import { Layout, NotFound } from './layout.js';
import { ComparisonPage } from './pages/comparison.js';
import { OverviewPage } from './pages/overview.js';
import {
  ComparisonsTab,
  ExceptionsTab,
  ProjectLayout,
  ProjectRulesTab,
  ProjectSettingsTab,
  SummaryTab,
  VersionsTab,
} from './pages/project.js';
import { RulesPage } from './pages/rules.js';
import { AuditTab, IntegrationsTab, SettingsLayout, TeamTab, TokensTab } from './pages/settings.js';
import './styles.css';

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      // Trying again helps with an unreachable server, not with an answer it gave on purpose.
      retry: (failures, error) =>
        failures < 2 && !(error instanceof RequestError && error.status >= 400 && error.status < 500),
    },
  },
});

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <OverviewPage /> },
      {
        path: '/projects/:project',
        element: <ProjectLayout />,
        children: [
          { index: true, element: <SummaryTab /> },
          { path: 'comparisons', element: <ComparisonsTab /> },
          { path: 'versions', element: <VersionsTab /> },
          { path: 'exceptions', element: <ExceptionsTab /> },
          { path: 'rules', element: <ProjectRulesTab /> },
          { path: 'settings', element: <ProjectSettingsTab /> },
        ],
      },
      { path: '/projects/:project/comparisons/:id', element: <ComparisonPage /> },
      { path: '/rules', element: <RulesPage /> },
      {
        path: '/settings',
        element: <SettingsLayout />,
        children: [
          { index: true, element: <TeamTab /> },
          { path: 'tokens', element: <TokensTab /> },
          { path: 'integrations', element: <IntegrationsTab /> },
          { path: 'audit', element: <AuditTab /> },
        ],
      },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
