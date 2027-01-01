import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import HomeEntry from './entries/HomeEntry';
import PlannerEntry from './entries/PlannerEntry';
import ExpeditionEntry from './entries/ExpeditionEntry';
import NotFound from './entries/NotFound';
import './index.css';

if (import.meta.env.PROD) {
  import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true })).catch(() => {});
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<HomeEntry />} />
        <Route path="/app" element={<PlannerEntry />} />
        <Route path="/e/:id" element={<ExpeditionEntry />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </BrowserRouter>
  </React.StrictMode>
);
