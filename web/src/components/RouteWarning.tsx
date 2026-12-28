import { RefreshCw } from 'lucide-react';
import { lowOsmCoverage } from '../lib/geo';
import { useStore } from '../store';
import type { RouteData } from '../types';

export default function RouteWarning({ route }: { route: RouteData }) {
  const notice = useStore(s => s.osmNotice);
  const routing = useStore(s => s.routing);
  const busy = useStore(s => !!s.choice || s.profileLoading || !!s.picking);
  const coverage = lowOsmCoverage(route.line);
  if (coverage == null) return null;

  function retry() {
    if (route.source === 'edited' && !window.confirm('A busca pode substituir ajustes manuais. Continuar?')) return;
    void useStore.getState().retryOsm();
  }

  return <>
    <p role="alert">{route.line.properties?.osmUnavailable
      ? 'OpenStreetMap indisponível. A rota usa a BHO6.'
      : `O OpenStreetMap cobre ${coverage.toLocaleString('pt-BR', { style: 'percent', maximumFractionDigits: 1 })} da rota. Confira o traçado no mapa.`}</p>
    <button className="btn mt-2 w-full" disabled={busy || !!routing} onClick={retry}>
      <RefreshCw />{routing && !busy ? routing : 'Buscar OSM novamente'}
    </button>
    {notice && <p role="status">{notice}</p>}
  </>;
}
