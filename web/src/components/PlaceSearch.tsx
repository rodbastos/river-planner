import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MapPin, Search, X } from 'lucide-react';
import maplibregl from 'maplibre-gl';

type Place = {
  place_id: number;
  display_name: string;
  lon: string;
  lat: string;
  boundingbox: [string, string, string, string];
};

const endpoint = import.meta.env.VITE_NOMINATIM_URL || 'https://nominatim.openstreetmap.org/search';
const cache = new Map<string, Place[]>();
let nextRequest = 0;

export default function PlaceSearch({ mapRef }: { mapRef: React.RefObject<maplibregl.Map> }) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<Place[]>([]);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController>();
  const marker = useRef<maplibregl.Marker>();

  useEffect(() => () => {
    request.current?.abort();
    marker.current?.remove();
  }, []);

  function edit(value: string) {
    request.current?.abort();
    marker.current?.remove();
    setQuery(value);
    setPlaces([]);
    setMessage('');
    setLoading(false);
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    const q = query.trim();
    if (!q || loading) return;
    edit(q);
    const key = q.toLocaleLowerCase('pt-BR');
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    try {
      let results = cache.get(key);
      if (!results) {
        // Public Nominatim accepts explicit searches only, at most one per second.
        if (Date.now() < nextRequest) {
          setMessage('Aguarde um segundo antes de buscar novamente.');
          return;
        }
        nextRequest = Date.now() + 1000;
        const params = new URLSearchParams({ q, format: 'jsonv2', limit: '6', 'accept-language': 'pt-BR,pt' });
        const response = await fetch(`${endpoint}?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: Place[] = await response.json();
        if (!Array.isArray(data) || controller.signal.aborted) return;
        results = data;
        if (cache.size >= 50) cache.delete(cache.keys().next().value!);
        cache.set(key, results);
      }
      setPlaces(results);
      if (!results.length) setMessage('Nenhum lugar encontrado. Tente incluir o município ou estado.');
    } catch {
      if (!controller.signal.aborted) setMessage('Busca indisponível. Tente novamente em instantes.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function select(place: Place) {
    const map = mapRef.current;
    if (!map) return;
    edit(place.display_name);
    const [south, north, west, east] = place.boundingbox.map(Number);
    const { clientWidth, clientHeight } = map.getContainer();
    map.fitBounds([west, south, east, north], {
      padding: Math.min(80, clientWidth / 4, clientHeight / 4), maxZoom: 16, duration: 650,
    });
    marker.current = new maplibregl.Marker({ color: '#ffbc71' })
      .setLngLat([Number(place.lon), Number(place.lat)]).addTo(map);
    marker.current.getElement().title = place.display_name;
    marker.current.getElement().style.pointerEvents = 'none';
    map.getCanvas().focus();
  }

  return <div className="place-search" onKeyDown={e => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    edit('');
    mapRef.current?.getCanvas().focus();
  }}>
    <form role="search" onSubmit={search}>
      <input ref={input} aria-label="Buscar no OpenStreetMap" placeholder="Buscar rios e lugares"
        value={query} onChange={e => edit(e.target.value)} enterKeyHint="search" />
      {query && <button className="icon" type="button" onClick={() => { edit(''); input.current?.focus(); }}
        aria-label="Limpar busca"><X /></button>}
      <button className="icon" aria-label="Buscar" onClick={() => input.current?.focus()}><Search /></button>
    </form>
    <div className="place-results">
      <div role="status">{loading ? 'Buscando…' : message}</div>
      {places.map(place => <button key={place.place_id} onClick={() => select(place)}>
        <MapPin />{place.display_name}
      </button>)}
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
        © OpenStreetMap contributors · Nominatim
      </a>
    </div>
  </div>;
}
