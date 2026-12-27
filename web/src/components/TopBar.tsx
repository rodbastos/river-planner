import { useState } from 'react';
import { auth } from '../lib/firebase';
import { useStore } from '../store';
import { saveExpedition } from '../lib/expeditions';
import { exportKml, downloadText } from '../lib/kmlExport';
import { metricsFor } from '../lib/geo';
import AuthButton from './AuthButton';

export default function TopBar() {
  const name = useStore((s) => s.expeditionName);
  const setName = useStore((s) => s.setExpeditionName);
  const route = useStore((s) => s.route);
  const profile = useStore((s) => s.profile);
  const putIn = useStore((s) => s.putIn);
  const takeOut = useStore((s) => s.takeOut);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const chartOpen = useStore((s) => s.chartOpen);
  const setChartOpen = useStore((s) => s.setChartOpen);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const totalMetrics = () => {
    if (!route || !profile) return null;
    const n = profile.smooth.length - 1;
    return metricsFor(route.line, 0, route.lengthKm, profile.smooth[0], profile.smooth[n]);
  };

  const onSave = async () => {
    if (!route || !auth?.currentUser) { setMsg('Entre para salvar.'); return; }
    setSaving(true);
    try {
      await saveExpedition(auth.currentUser.uid, {
        name,
        route: route.line,
        routeSource: route.source,
        putIn, takeOut,
        metrics: totalMetrics(),
        profile,
      });
      setMsg('Expedição salva.');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally { setSaving(false); }
  };

  const onExport = () => {
    if (!route) return;
    downloadText(`${name.replace(/\s+/g, '-')}.kml`, exportKml({ name, line: route.line, putIn, takeOut }));
  };

  return (
    <header className="flex h-11 items-center gap-3 border-b border-slate-700 bg-slate-900 px-3">
      <button
        onClick={() => setSidebarOpen(!sidebarOpen)}
        title="Painel lateral"
        className="rounded p-1 text-slate-300 hover:bg-slate-700"
      >☰</button>
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="w-56 rounded border border-slate-600 bg-slate-800 px-2 py-1 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
      />
      <button
        onClick={() => setChartOpen(!chartOpen)}
        className="rounded bg-slate-700 px-2 py-1 text-xs text-slate-200 hover:bg-slate-600"
      >
        {chartOpen ? 'Ocultar gráfico' : 'Mostrar gráfico'}
      </button>
      <div className="flex-1" />
      {msg && <span className="text-xs text-amber-300">{msg}</span>}
      <button
        disabled={!route || saving}
        onClick={onSave}
        className="rounded bg-slate-700 px-3 py-1 text-xs text-slate-200 hover:bg-slate-600 disabled:opacity-40"
      >{saving ? 'Salvando…' : 'Salvar'}</button>
      <button
        disabled={!route}
        onClick={onExport}
        className="rounded bg-slate-700 px-3 py-1 text-xs text-slate-200 hover:bg-slate-600 disabled:opacity-40"
      >Exportar KML</button>
      <AuthButton />
    </header>
  );
}
