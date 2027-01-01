import { useState } from 'react';
import { ChartArea, Images, PanelLeft, RadioTower, WifiOff } from 'lucide-react';
import { useStore } from '../store';
import { useOnline } from '../lib/online';
import AuthButton from './AuthButton';
import Logo from './Logo';
import PlaceSearch from './PlaceSearch';

export default function TopBar({ mapRef }: React.ComponentProps<typeof PlaceSearch>) {
  const profile = useStore((s) => s.profile);
  const route = useStore((s) => s.route);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const chartOpen = useStore((s) => s.chartOpen);
  const chartMode = useStore((s) => s.chartMode);
  const setChartOpen = useStore((s) => s.setChartOpen);
  const hasPoints = useStore((s) => s.waypoints.length > 0 || !!s.putIn || !!s.takeOut);
  const online = useOnline();
  const [offlineTip, setOfflineTip] = useState(false);

  return (
    <header>
      <button className="btn" title={sidebarOpen ? 'Esconder painel de rotas' : 'Mostrar painel de rotas'}
        aria-expanded={sidebarOpen} aria-label="Painel de rotas"
        onClick={() => setSidebarOpen(!sidebarOpen)}><PanelLeft /></button>
      <div className="brand">
        <Logo /><span>Y<strong>gara</strong></span>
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
      {hasPoints && <button className="btn" aria-pressed={chartMode === 'images' && chartOpen}
        title="Imagens — fotos do Wikimedia Commons próximas aos pontos da rota"
        onClick={() => {
          if (chartMode === 'images') setChartOpen(!chartOpen);
          else {
            useStore.getState().setChartMode('images');
            setChartOpen(true);
          }
        }}><Images /><span>Imagens</span></button>}
      {profile && <button className="btn" title="Perfil da rota"
        aria-pressed={chartOpen && chartMode !== 'telemetry' && chartMode !== 'images'}
        onClick={() => {
          if (chartMode === 'telemetry' || chartMode === 'images') {
            useStore.getState().setChartMode('elevation');
            setChartOpen(true);
          } else setChartOpen(!chartOpen);
        }}><ChartArea /><span>Perfil</span></button>}
      {!online && <span className="offline-mark">
        <button className="icon" title="Sem internet — telemetria, fotos novas e recálculos remotos indisponíveis"
          aria-label="Sem internet" aria-expanded={offlineTip}
          onClick={() => setOfflineTip(v => !v)}><WifiOff /></button>
        {offlineTip && <p className="offline-tip" role="status">
          Sem internet — telemetria ao vivo, fotos novas e recálculos remotos
          ficam indisponíveis até a conexão voltar.</p>}
      </span>}
      <AuthButton />
    </header>
  );
}
