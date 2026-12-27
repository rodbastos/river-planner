import { useRef } from 'react';
import type { Map } from 'maplibre-gl';
import { useStore } from './store';
import TopBar from './components/TopBar';
import SidePanel from './components/SidePanel';
import MapView from './components/MapView';
import ChartPanel from './components/ChartPanel';

export default function App() {
  const mapRef = useRef<Map | null>(null);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const chartOpen = useStore((s) => s.chartOpen);
  const profile = useStore((s) => s.profile);
  const editing = useStore(s => s.editing);

  return (
    <div className="app">
      <TopBar mapRef={mapRef} />
      <div className="workspace">
        <div className="sidebar" hidden={!sidebarOpen || editing}><SidePanel /></div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1"><MapView mapRef={mapRef} /></div>
          {!editing && chartOpen && profile && (
            <div className="chart">
              <ChartPanel />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
