import { useRef } from 'react';
import type { Map } from 'maplibre-gl';
import { useStore } from './store';
import TopBar from './components/TopBar';
import SidePanel from './components/SidePanel';
import ViewerPanel from './components/ViewerPanel';
import MapView from './components/MapView';
import ChartPanel from './components/ChartPanel';
import ImagesPanel, { PhotoLightbox } from './components/ImagesPanel';

export default function App() {
  const mapRef = useRef<Map | null>(null);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const chartOpen = useStore((s) => s.chartOpen);
  const profile = useStore((s) => s.profile);
  const chartMode = useStore((s) => s.chartMode);
  const telemetryPanel = useStore((s) => s.chartMode === 'telemetry' && !!s.route);
  const imagesPanel = useStore((s) =>
    s.chartMode === 'images' && (!!s.route || s.waypoints.length > 0 || !!s.putIn || !!s.takeOut));
  const readOnly = useStore((s) => s.readOnly);

  return (
    <div className="app">
      <TopBar mapRef={mapRef} />
      <div className="workspace">
        <div className="sidebar" hidden={!sidebarOpen}>{readOnly ? <ViewerPanel /> : <SidePanel />}</div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1"><MapView mapRef={mapRef} /></div>
          {chartOpen && (chartMode === 'images'
            ? imagesPanel && <div className="chart"><ImagesPanel /></div>
            : (profile || telemetryPanel) && <div className="chart"><ChartPanel /></div>)}
        </div>
      </div>
      <PhotoLightbox />
    </div>
  );
}
