import { ChartArea, PanelLeft, Waves } from 'lucide-react';
import { useStore } from '../store';
import AuthButton from './AuthButton';

export default function TopBar() {
  const profile = useStore((s) => s.profile);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const chartOpen = useStore((s) => s.chartOpen);
  const setChartOpen = useStore((s) => s.setChartOpen);

  return (
    <header>
      <div className="brand">
        <Waves /><span>River<strong>Planner</strong></span>
        <button className="btn" title="Painel de rotas" aria-expanded={sidebarOpen}
          onClick={() => setSidebarOpen(!sidebarOpen)}><PanelLeft />Rotas</button>
      </div>
      {profile && <button className="btn" aria-pressed={chartOpen} title="Perfil da rota"
        onClick={() => setChartOpen(!chartOpen)}><ChartArea /><span>Perfil</span></button>}
      <AuthButton />
    </header>
  );
}
