import { useEffect } from 'react';
import { signInAnonymously } from 'firebase/auth';
import { auth } from './lib/firebase';
import { useStore } from './store';
import TopBar from './components/TopBar';
import SidePanel from './components/SidePanel';
import MapView from './components/MapView';
import ChartPanel from './components/ChartPanel';

export default function App() {
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const chartOpen = useStore((s) => s.chartOpen);
  const profile = useStore((s) => s.profile);

  // The elevation function requires auth; anonymous auth keeps v0.1 frictionless.
  useEffect(() => {
    if (auth && !auth.currentUser) {
      signInAnonymously(auth).catch(() => {/* provider may be disabled */});
    }
  }, []);

  return (
    <div className="app">
      <TopBar />
      <div className="workspace">
        <div className="sidebar" hidden={!sidebarOpen}><SidePanel /></div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1"><MapView /></div>
          {chartOpen && profile && (
            <div className="chart">
              <ChartPanel />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
