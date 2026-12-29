import type { Feature, LineString, Point } from 'geojson';

export type LonLat = [number, number];

export interface RouteData {
  /** The active route geometry (imported or computed). */
  line: Feature<LineString>;
  /** Total geodesic length in km. */
  lengthKm: number;
  /** Feature name from the source file, if any. */
  name?: string;
  /** Where the geometry came from. */
  source: 'imported' | 'bho6' | 'edited';
}

/** DEM provider that produces an elevation profile. */
export type ElevationSource = 'COPERNICUS_GLO30' | 'ALOS_AW3D30';

export interface ElevationProfile {
  /** Legacy profiles were sampled every 250 m. */
  sampleStepM?: number;
  /** Provider that produced this profile; absent = legacy Copernicus. */
  elevationSource?: ElevationSource;
  /** Provider dataset version reported by the backend. */
  elevationSourceVersion?: string;
  /** Distance at which a downstream route turns upstream (zero for all-upstream). */
  upstreamFromKm?: number;
  /** Distance along the route in km, aligned with `coords`. */
  distKm: number[];
  /** Sampled coordinates along the route. */
  coords: LonLat[];
  /** Conditioned centerline DEM samples (bilinear, mask-aware), retained raw. */
  raw: (number | null)[];
  /** Nearest native DEM cell per station, unsmoothed. */
  native?: (number | null)[];
  /** Provider surface mask per station: Copernicus WBM class (0 none,
   * 1 ocean, 2 lake, 3 river) or the raw ALOS MSK byte. */
  waterMask?: (number | null)[];
  /** Native cells collected around break candidates, keyed by right index. */
  breakCells?: Record<number, [BreakSide | null, BreakSide | null]>;
  /** Bumped when the conditioning rules change; stale profiles are resampled. */
  algoVersion?: number;
  /** Processed elevations (m) — monotonic trend, same length. */
  smooth: number[];
}

export interface BreakSide {
  elev: number[] | null;
  /** Provider mask value per cell (Copernicus WBM class or ALOS MSK byte). */
  wbm: number[] | null;
}

export interface Waypoint {
  id: string;
  point: LonLat;
  /** Short label shown on the map ("corredeira", "acampamento"…). */
  note: string;
  /** Longer free-form observations, shown in the detail editor and popup. */
  obs?: string;
  /** Marker color; falls back to WAYPOINT_DEFAULT_COLOR when absent. */
  color?: string;
  /** Origem do marcador: 'bridge' = detectado automaticamente (cruzamento OSM). */
  origin?: 'bridge';
  /** Id estável da travessia OSM (`w<wayid>`) — dedupe entre buscas e
   *  registro em hiddenBridges quando o usuário exclui. */
  ref?: string;
}

export const WAYPOINT_DEFAULT_COLOR = '#f59e0b';

export type ChartMode = 'elevation' | 'slope' | 'telemetry' | 'images';

/** Foto georreferenciada (Commons, Google Places, iNaturalist, Flickr ou enviada por usuário) próxima a um ponto. */
export interface GeoPhoto {
  /** 'commons:<pageid>', 'g:<photo-name>', 'inat:<obsid>', 'flickr:<photoid>' ou 'user:<docid>'. */
  id: string;
  source: 'commons' | 'places' | 'inat' | 'flickr' | 'user';
  /** Dono do upload (só source 'user') — permite apagar. */
  ownerId?: string;
  /** Base dos arquivos no Storage (só source 'user'). */
  path?: string;
  /** Título limpo (sem "File:" nem extensão). */
  name: string;
  /** Miniatura (~480 px). */
  thumb: string;
  /** Imagem em resolução maior. */
  url: string;
  /** Página da foto (Commons ou Google Maps). */
  page: string;
  /** Coordenada registrada no arquivo. */
  point: LonLat;
  /** Ponto mais próximo da foto (atribuído na busca). */
  wpid?: string;
  /** Distância ao ponto mais próximo, em metros. */
  dist: number;
  /** Data de captura, 'YYYY-MM-DD' ou 'YYYY-MM'. */
  date?: string;
  artist?: string;
  license?: string;
}

/** Estação telemétrica da ANA (inventário Hidro) próxima à rota. */
export interface TelemetryStation {
  code: string;
  name: string;
  river: string;
  /** 'Fluviometrica' | 'Pluviometrica' */
  kind: string;
  uf: string;
  municipality: string;
  point: LonLat;
  /** Distância da estação ao ponto mais próximo da rota, em km. */
  distKm: number;
  /** Posição ao longo da rota do ponto mais próximo da estação, em km. */
  routeKm: number;
  operating: boolean;
  drainageKm2: number | null;
}

/** Amostra da série telemétrica adotada (típica: a cada 15 min). */
export interface TelemetrySample {
  /** 'YYYY-MM-DD HH:MM' no horário da estação. */
  t: string;
  /** Cota adotada em cm. */
  cota: number | null;
  /** Vazão adotada em m³/s. */
  vazao: number | null;
  /** Chuva adotada em mm. */
  chuva: number | null;
}

/** Climatologia mensal de uma variável (12 valores, jan..dez). */
export interface TelemetryStatsVar {
  median: (number | null)[];
  p10: (number | null)[];
  p90: (number | null)[];
  years?: number;
}

/** Estatísticas históricas da estação (série convencional diária ANA). */
export interface TelemetryStats {
  computedAt?: string;
  vars: { vazao?: TelemetryStatsVar; cota?: TelemetryStatsVar; chuva?: TelemetryStatsVar };
}

export interface RouteMetrics {
  lengthKm: number;
  dropM: number;
  avgSlopeMKm: number;
  startElevM: number | null;
  endElevM: number | null;
  straightKm: number;
  sinuosity: number;
}

export interface TrackImport {
  route: RouteData;
  putIn: Feature<Point> | null;
  takeOut: Feature<Point> | null;
  otherLines: Feature<LineString>[];
  /** Remaining named points, to be kept as observation markers. */
  waypoints: { point: LonLat; note: string; obs?: string }[];
}
