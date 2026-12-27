import { ChartArea, PanelLeft, Waves } from 'lucide-react';
import { useStore } from '../store';
import AuthButton from './AuthButton';
import PlaceSearch from './PlaceSearch';

export default function TopBar({ mapRef }: React.ComponentProps<typeof PlaceSearch>) {
  const profile = useStore((s) => s.profile);
  const editing = useStore(s => s.editing);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const chartOpen = useStore((s) => s.chartOpen);
  const setChartOpen = useStore((s) => s.setChartOpen);

  return (
    <header>
      <button className="btn" disabled={editing} title={sidebarOpen ? 'Esconder painel de rotas' : 'Mostrar painel de rotas'}
        aria-expanded={sidebarOpen} aria-label="Painel de rotas"
        onClick={() => setSidebarOpen(!sidebarOpen)}><PanelLeft /></button>
      <div className="brand">
        <Waves /><span>River<strong>Planner</strong></span>
      </div>
      <PlaceSearch mapRef={mapRef} />
      {profile && !editing && <button className="btn" aria-pressed={chartOpen} title="Perfil da rota"
        onClick={() => setChartOpen(!chartOpen)}><ChartArea /><span>Perfil</span></button>}
      <AuthButton />
    </header>
  );
}
