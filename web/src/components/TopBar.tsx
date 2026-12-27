import { useEffect, useState } from 'react';
import { ChartArea, Download, PanelLeft, Pencil, Save, Waves, X } from 'lucide-react';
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
  useEffect(() => {
    if (!msg) return;
    const timer = setTimeout(() => setMsg(null), 5000);
    return () => clearTimeout(timer);
  }, [msg]);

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
    <header>
      <div className="brand">
        <Waves /><span>River<strong>Planner</strong></span>
        <button className="icon" title="Painel de planejamento" aria-expanded={sidebarOpen}
          onClick={() => setSidebarOpen(!sidebarOpen)}><PanelLeft /></button>
      </div>
      <label className="name">
        <input aria-label="Nome da expedição" value={name} size={Math.max(1, name.length)}
          onChange={(e) => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        <Pencil />
      </label>
      {msg && <button className="toast" role="status" onClick={() => setMsg(null)}>{msg}<X /></button>}
      {profile && <button className="btn" aria-pressed={chartOpen} title="Perfil do percurso"
        onClick={() => setChartOpen(!chartOpen)}><ChartArea /><span>Perfil</span></button>}
      <button title="Salvar expedição" className="btn" disabled={!route || saving} onClick={onSave}
      ><Save /><span>{saving ? 'Salvando…' : 'Salvar'}</span></button>
      <button
        disabled={!route}
        onClick={onExport}
        title="Exportar KML" className="btn"
      ><Download /><span>Exportar KML</span></button>
      <AuthButton />
    </header>
  );
}
