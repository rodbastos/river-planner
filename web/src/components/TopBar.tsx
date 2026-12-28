import { ChartArea, PanelLeft, RadioTower, Waves } from 'lucide-react';
import { useStore } from '../store';
import AuthButton from './AuthButton';
import PlaceSearch from './PlaceSearch';

export default function TopBar({ mapRef }: React.ComponentProps<typeof PlaceSearch>) {
  const profile = useStore((s) => s.profile);
  const route = useStore((s) => s.route);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const chartOpen = useStore((s) => s.chartOpen);
  const chartMode = useStore((s) => s.chartMode);
  const setChartOpen = useStore((s) => s.setChartOpen);

  return (
    <header>
      <button className="btn" title={sidebarOpen ? 'Esconder painel de rotas' : 'Mostrar painel de rotas'}
        aria-expanded={sidebarOpen} aria-label="Painel de rotas"
        onClick={() => setSidebarOpen(!sidebarOpen)}><PanelLeft /></button>
      <div className="brand">
        <Waves /><span>River<strong>Planner</strong></span>
      </div>
      <PlaceSearch mapRef={mapRef} />
      {route && <button className="btn" aria-pressed={chartMode === 'telemetry' && chartOpen}
        title="Telemetria — estações fluviométricas da ANA"
        onClick={() => {
          if (chartMode === 'telemetry') setChartOpen(!chartOpen);
          else {
            useStore.getState().setChartMode('telemetry');
            setChartOpen(true);
          }
        }}><RadioTower /><span>Telemetria</span></button>}
      {profile && <button className="btn" aria-pressed={chartOpen && chartMode !== 'telemetry'} title="Perfil da rota"
        onClick={() => {
          if (chartMode === 'telemetry') {
            useStore.getState().setChartMode('elevation');
            setChartOpen(true);
          } else setChartOpen(!chartOpen);
        }}><ChartArea /><span>Perfil</span></button>}
      <AuthButton />
    </header>
  );
}
