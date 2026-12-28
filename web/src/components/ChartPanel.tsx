import { useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts';
import { ChevronDown, Info, X, ZoomOut } from 'lucide-react';
import { SLOPE_WINDOWS, useStore } from '../store';
import { elevAtKm, slopeQuality, slopeWindows } from '../lib/geo';

const fmt = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const TELEMETRY_RANGES = [
  ['DIAS_7', '7 dias'], ['DIAS_14', '14 dias'], ['DIAS_30', '30 dias'],
  ['MESES_12', '12 meses'],
] as const;
const ts = (t: string) => new Date(t.replace(' ', 'T')).getTime();

export default function ChartPanel() {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const profile = useStore((s) => s.profile);
  const chartMode = useStore((s) => s.chartMode);
  const slopeWindowKm = useStore((s) => s.slopeWindowKm);
  const hoverKm = useStore((s) => s.hoverKm);
  const chartOpen = useStore((s) => s.chartOpen);
  const setHoverKm = useStore((s) => s.setHoverKm);
  const setSelection = useStore((s) => s.setSelection);
  const selection = useStore(s => s.selection);
  const stations = useStore(s => s.telemetryStations);
  const stationsLoading = useStore(s => s.telemetryLoading);
  const stationsError = useStore(s => s.telemetryError);
  const stationCode = useStore(s => s.stationCode);
  const telemetryRange = useStore(s => s.telemetryRange);
  const [zoomed, setZoomed] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const rainDaily = useRef(false);
  const chuvaSwitch = useRef<((daily: boolean) => void) | null>(null);
  const totalSpanMs = useRef(0);
  const telemetrySeries = useStore(s => s.telemetrySeries);
  const telemetryStats = useStore(s => s.telemetryStats);
  const statsStatus = useStore(s => s.statsStatus);
  const seriesLoading = useStore(s => s.seriesLoading);
  const seriesError = useStore(s => s.seriesError);
  const st = useStore.getState;

  // init
  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    chart.on('updateAxisPointer', (e: any) => {
      if (st().chartMode === 'telemetry') return;
      const v = e.axesInfo?.[0]?.value;
      if (typeof v === 'number') setHoverKm(v);
    });
    chart.on('globalout', () => setHoverKm(null));
    chart.on('datazoom', () => {
      const dz = (chart.getOption() as any).dataZoom?.[0];
      setZoomed(dz ? (dz.start ?? 0) > 0.5 || (dz.end ?? 100) < 99.5 : false);
      // Chuva: alterna mm/h ↔ mm/dia conforme o período visível.
      const spanFrac = ((dz?.end ?? 100) - (dz?.start ?? 0)) / 100;
      const daily = spanFrac * totalSpanMs.current > 45 * 86400_000;
      if (daily !== rainDaily.current) {
        rainDaily.current = daily;
        chuvaSwitch.current?.(daily);
      }
    });
    chart.on('brushEnd', (params: any) => {
      const area = params.areas?.[0];
      // Telemetria: arraste lineX vira zoom no período (eixo temporal → timestamps).
      if (st().chartMode === 'telemetry') {
        chart.dispatchAction({ type: 'brush', areas: [] });
        const r = area?.coordRange;
        if (r && r[1] - r[0] > 0) {
          chart.dispatchAction({ type: 'dataZoom', startValue: r[0], endValue: r[1] });
        }
        return;
      }
      if (!area) { setSelection(null); return; }
      let range: [number, number] | null = null;
      if (area.coordRange) {
        range = [area.coordRange[0], area.coordRange[1]];
      } else if (area.range) {
        range = [
          chart.convertFromPixel({ xAxisIndex: 0 }, area.range[0]),
          chart.convertFromPixel({ xAxisIndex: 0 }, area.range[1]),
        ];
      }
      if (range && Math.abs(range[1] - range[0]) > 0.05) {
        setSelection([range[0], range[1]]);
      } else setSelection(null);
    });

    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(ref.current);
    return () => { ro.disconnect(); chart.dispose(); chartRef.current = null; };
  }, []);

  // render data
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (chartMode === 'telemetry') {
      if (!telemetrySeries?.length) { chart.clear(); return; }
      const tdata = (key: 'cota' | 'vazao' | 'chuva') =>
        telemetrySeries.map(p => [ts(p.t), p[key]]);
      // A ANA reporta chuva acumulada no intervalo — converte para intensidade mm/h.
      const chuvaMmH = telemetrySeries.map((p, i, arr) => {
        if (p.chuva == null) return [ts(p.t), null];
        const prev = arr[i - 1], next = arr[i + 1];
        const dt = prev ? (ts(p.t) - ts(prev.t)) / 3_600_000
          : next ? (ts(next.t) - ts(p.t)) / 3_600_000 : 0;
        return [ts(p.t), dt > 0 ? p.chuva / dt : p.chuva];
      });
      // Climatologia: arrays de 365 posições = 1 ponto/dia; 12 = segmentos por mês.
      const vars = telemetryStats?.vars;
      const tEnd = ts(telemetrySeries[telemetrySeries.length - 1].t);
      const months: { a: number; b: number; m: number }[] = [];
      const d0 = new Date(ts(telemetrySeries[0].t));
      for (let f = new Date(d0.getFullYear(), d0.getMonth(), 1);
           f.getTime() <= tEnd;
           f = new Date(f.getFullYear(), f.getMonth() + 1, 1)) {
        months.push({ a: f.getTime(),
          b: new Date(f.getFullYear(), f.getMonth() + 1, 0, 23, 45).getTime(),
          m: f.getMonth() });
      }
      const days: { t: number; doy: number }[] = [];
      for (let d = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate());
           d.getTime() <= tEnd;
           d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
        const doy = Math.round((d.getTime() - new Date(d.getFullYear(), 0, 0).getTime()) / 86400000);
        days.push({ t: d.getTime(), doy: Math.min(doy > 59 ? doy - 1 : doy, 365) });
      }
      const seg = (vals?: (number | null)[]) => vals?.length === 12
        ? months.flatMap(({ a, b, m }) => {
            const v = vals[m];
            return v == null ? [] : [[a, v], [b, v]];
          })
        : days.flatMap(({ t, doy }) => {
            const v = vals?.[doy - 1];
            return v == null ? [] : [[t, v]];
          });
      const bandSeg = (s?: { p10: (number | null)[]; p90: (number | null)[] }) =>
        s?.p10.length === 12
          ? months.flatMap(({ a, b, m }) => {
              const lo = s.p10[m], hi = s.p90[m];
              return lo == null || hi == null ? []
                : [{ value: [a, hi - lo], band: [lo, hi] }, { value: [b, hi - lo], band: [lo, hi] }];
            })
          : days.flatMap(({ t, doy }) => {
              const lo = s?.p10[doy - 1], hi = s?.p90[doy - 1];
              return lo == null || hi == null ? []
                : [{ value: [t, hi - lo], band: [lo, hi] }];
            });
      // Chuva: em períodos longos as barras de 15 min se sobrepõem e passam a
      // impressão errada — agrega em total diário (mm/dia) e alterna com o zoom.
      const dailyRain = (() => {
        const byDay = new Map<string, number>();
        for (const p of telemetrySeries) {
          if (p.chuva == null) continue;
          const d = p.t.slice(0, 10);
          byDay.set(d, (byDay.get(d) ?? 0) + p.chuva);
        }
        return [...byDay.entries()].map(([d, v]) => [ts(d + ' 12:00'), v]);
      })();
      const totalSpan = ts(telemetrySeries[telemetrySeries.length - 1].t)
        - ts(telemetrySeries[0].t);
      totalSpanMs.current = totalSpan;
      rainDaily.current = totalSpan > 45 * 86400_000;
      const chuvaProps = (daily: boolean) => daily
        ? { name: 'Chuva (mm/dia)', data: dailyRain, barWidth: 3 }
        : { name: 'Chuva (mm/h)', data: chuvaMmH, barWidth: 5 };
      chuvaSwitch.current = (daily) => {
        chart.setOption({
          legend: { data: allSeries.map(s =>
            s.name.startsWith('Chuva') ? chuvaProps(daily).name : s.name)
            .filter(n => !n.startsWith('__')) },
          series: [{ id: 'chuva', ...chuvaProps(daily) }],
          yAxis: [{}, {}, { name: daily ? 'mm/dia' : 'mm/h' }],
        });
      };

      const statsSeries: any[] = [];
      for (const [k, label, axis, color] of [
        ['cota', 'Cota', 0, '#38bdf8'], ['vazao', 'Vazão', 1, '#52e2c0']] as const) {
        const s = vars?.[k as 'cota' | 'vazao'];
        if (!s) continue;
        statsSeries.push(
          { name: `__${k}_p10`, type: 'line', stack: `b_${k}`, yAxisIndex: axis,
            data: seg(s.p10), lineStyle: { opacity: 0 }, showSymbol: false, silent: true },
          { name: `${label} P10–P90`, type: 'line', stack: `b_${k}`, yAxisIndex: axis,
            data: bandSeg(s), lineStyle: { opacity: 0 },
            areaStyle: { color, opacity: 0.13 }, showSymbol: false, silent: true },
          { name: `${label} mediana`, type: 'line', yAxisIndex: axis, data: seg(s.median),
            lineStyle: { type: 'dashed', width: 1.5, color, opacity: 0.75 },
            showSymbol: false, silent: true },
        );
      }
      const allSeries: any[] = [
        { name: 'Cota (cm)', type: 'line', showSymbol: false, connectNulls: true,
          yAxisIndex: 0, data: tdata('cota'), sampling: 'lttb',
          lineStyle: { width: 2, color: '#38bdf8' }, itemStyle: { color: '#38bdf8' } },
        { name: 'Vazão (m³/s)', type: 'line', showSymbol: false, connectNulls: true,
          yAxisIndex: 1, data: tdata('vazao'), sampling: 'lttb',
          lineStyle: { width: 1.5, color: '#52e2c0' }, itemStyle: { color: '#52e2c0' } },
        { id: 'chuva', type: 'bar', yAxisIndex: 2, sampling: 'max',
          itemStyle: { color: '#a78bfa' }, ...chuvaProps(rainDaily.current) },
        ...statsSeries,
      ];
      chart.setOption(
        {
          animation: false,
          textStyle: { color: '#b4c7d0', fontFamily: 'Manrope Variable' },
          grid: { left: 56, right: 104, top: 40, bottom: 32 },
          xAxis: { type: 'time', axisLabel: { hideOverlap: true },
            splitLine: { lineStyle: { color: '#243744' } } },
          yAxis: [
            { type: 'value', name: 'cm', scale: true, nameLocation: 'start',
              nameMoveOverlap: true, nameGap: 22,
              splitLine: { lineStyle: { color: '#243744' } } },
            { type: 'value', name: 'm³/s', scale: true, position: 'right',
              nameLocation: 'start', splitLine: { show: false } },
            // Barras de chuva penduradas no topo (~1/3 da altura), como hietograma.
            { type: 'value', name: 'mm/h', position: 'right', offset: 52, min: 0,
              nameLocation: 'end', inverse: true, splitLine: { show: false },
              axisLabel: { formatter: (v: number) => String(Math.round(v)) },
              max: (v: { max: number }) => Math.max(v.max, 1) * 3 },
          ],
          axisPointer: { snap: true },
          tooltip: { trigger: 'axis', confine: true, backgroundColor: '#132632', textStyle: { color: '#fff' },
            formatter: (params: any[]) => {
              const items = params.filter(p => p.seriesName && !p.seriesName.startsWith('__'));
              if (!items.length) return '';
              const head = new Date(items[0].axisValue).toLocaleDateString('pt-BR',
                { day: '2-digit', month: 'short', year: 'numeric' });
              const rows = items.map(p => {
                const band = p.data?.band as number[] | undefined;
                const v = band ? `${fmt(band[0])}–${fmt(band[1])}`
                  : (Array.isArray(p.value) ? p.value[1] : p.value);
                return `${p.marker} ${p.seriesName}: ${v == null ? 'Sem dado'
                  : fmt(v as number)}`;
              });
              return `${head}<br/>${rows.join('<br/>')}`;
            } },
          legend: { top: 2, textStyle: { color: '#b4c7d0' },
            data: allSeries.map(s => s.name).filter(n => !n.startsWith('__')) },
          dataZoom: [{ type: 'inside', xAxisIndex: 0, moveOnMouseMove: false }],
          brush: { toolbox: [], xAxisIndex: 0,
            brushStyle: { color: '#ffbf4733', borderColor: '#ffbf47' } },
          // Sem isso o ECharts injeta os botões default do brush no canto.
          toolbox: { show: false },
          series: allSeries,
        },
        { notMerge: true }
      );
      chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush',
        brushOption: { brushType: 'lineX', brushMode: 'single' } });
      setZoomed(false);
      return;
    }
    if (!profile) { chart.clear(); return; }

    const { distKm, smooth, raw } = profile;
    const slope = chartMode === 'slope' ? slopeWindows(profile, slopeWindowKm) : null;

    const series: any[] = chartMode === 'elevation'
      ? [
          { name: 'Bruto', type: 'line', showSymbol: false,
            data: distKm.map((d, i) => [d, raw[i]]), lineStyle: { width: 1, opacity: 0.45, color: '#94a3b8' }, itemStyle: { color: '#94a3b8' } },
          { name: 'Tratado', type: 'line', showSymbol: false,
            data: distKm.map((d, i) => [d, smooth[i]]), lineStyle: { width: 2, color: '#52e2c0' }, itemStyle: { color: '#52e2c0' }, areaStyle: { opacity: 0.12 } },
        ]
      : [
          { name: `Declividade (${fmt(slopeWindowKm)} km)`, type: 'line', showSymbol: false,
            data: distKm.map((d, i) => [d, slope![i].slope]), lineStyle: { width: 2, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' }, areaStyle: { opacity: 0.15 } },
        ];

    chart.setOption(
      {
        animation: false,
        textStyle: { color: '#b4c7d0', fontFamily: 'Manrope Variable' },
        grid: { left: 52, right: 38, top: 38, bottom: 32 },
        xAxis: { type: 'value', name: 'km', max: distKm[distKm.length - 1],
          axisLabel: { hideOverlap: true }, splitLine: { lineStyle: { color: '#243744' } } },
        yAxis: {
          type: 'value',
          name: chartMode === 'elevation' ? 'alt (m)' : 'm/km',
          scale: true,
          splitLine: { lineStyle: { color: '#243744' } },
        },
        axisPointer: { snap: true },
        tooltip: { trigger: 'axis', confine: true, backgroundColor: '#132632', textStyle: { color: '#fff' },
          formatter: (params: any) => {
            const i = params[0]?.dataIndex;
            if (i == null || distKm[i] == null || (slope && !slope[i])) return '';
            const head = slope
              ? `<b>Km ${fmt(distKm[i])} · ${fmt(slope[i].slope)} m/km</b>`
              : `<b>Km ${fmt(distKm[i])} · ${fmt(smooth[i])} m</b>`;
            // Com trecho selecionado o corpo o descreve, não a janela móvel.
            const sel = st().selection;
            if (!sel && !slope) return head;
            const a = sel ? Math.min(...sel) : slope![i].a;
            const b = sel ? Math.max(...sel) : slope![i].b;
            const drop = sel ? elevAtKm(profile, a) - elevAtKm(profile, b) : slope![i].drop;
            const { count, missing, deviation } = slopeQuality(profile, a, b);
            const warning = missing || count < 3 ? 'Poucas amostras ou lacunas no DEM'
              : deviation != null && deviation > Math.max(0.01, Math.abs(drop))
                ? `Desvio mediano (${fmt(deviation)} m) maior que o desnível` : '';
            return head + '<br/>' +
              `${sel ? 'Trecho' : 'Janela'}: km ${fmt(a)} a ${fmt(b)}<br/>` +
              `${drop < 0 ? 'Subida' : 'Descida'}: ${fmt(Math.abs(drop))} m em ${fmt(b - a)} km` +
              (sel && b > a ? ` (média ${fmt(drop / (b - a))} m/km)` : '') +
              (warning ? `<br/><span style="color:#ffbf71">${warning}</span>` : '');
          },
          extraCssText: 'max-width: 90%; white-space: normal; font-size: 12px;',
          valueFormatter: (v: number | number[]) => {
            const n = Array.isArray(v) ? v[v.length - 1] : v;
            return n == null ? 'Sem dado' : n.toLocaleString('pt-BR',
              { maximumFractionDigits: chartMode === 'elevation' ? 1 : 2 });
          } },
        legend: { top: 2, textStyle: { color: '#b4c7d0' } },
        brush: { toolbox: [], xAxisIndex: 0, brushStyle: { color: '#ffbf4733', borderColor: '#ffbf47' } },
        toolbox: { show: false },
        series,
      },
      { notMerge: true }
    );
    chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'lineX', brushMode: 'single' } });
  }, [profile, chartMode, slopeWindowKm, chartOpen, telemetrySeries, telemetryStats]);

  useEffect(() => {
    if (chartMode === 'telemetry') return;
    chartRef.current?.dispatchAction({ type: 'brush', areas: selection
      ? [{ brushType: 'lineX', xAxisIndex: 0, coordRange: selection }] : [] });
  }, [selection, profile, chartMode, slopeWindowKm]);

  // map → chart: move tooltip/cursor to hoverKm
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !profile || chartMode === 'telemetry') return;
    if (hoverKm == null) { chart.dispatchAction({ type: 'hideTip' }); return; }
    // nearest index
    const d = profile.distKm;
    let lo = 0, hi = d.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (d[m] < hoverKm) lo = m + 1; else hi = m; }
    if (lo > 0 && (hoverKm - d[lo - 1] < d[lo] - hoverKm ||
        (d[lo] === profile.upstreamFromKm && hoverKm < d[lo]))) lo--;
    chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: lo }, { silent: true });
  }, [hoverKm, profile, chartMode]);

  if (!profile && chartMode !== 'telemetry') return null;
  const station = stations?.find(s => s.code === stationCode);
  return <>
    <div className="chart-tools">
      {chartMode === 'telemetry' ? <>
        <select aria-label="Estação telemétrica" value={stationCode ?? ''}
          onChange={e => st().selectStation(e.target.value || null)}>
          {!stations?.length && <option value="">—</option>}
          {stationCode && !stations?.some(s => s.code === stationCode) &&
            <option value={stationCode}>{stationCode}</option>}
          {stations?.map(s => <option key={s.code} value={s.code}>
            {s.name}{s.river && s.river !== 'N/A' ? ` · ${s.river}` : ''}
            {' · '}{fmt(s.distKm)} km{s.operating ? '' : ' (inativa)'}
          </option>)}
        </select>
        <select aria-label="Período da série" value={telemetryRange}
          onChange={e => st().setTelemetryRange(e.target.value)}>
          {TELEMETRY_RANGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        {zoomed && <button className="icon" title="Zoom para o período inteiro"
          onClick={() => chartRef.current?.dispatchAction({ type: 'dataZoom', start: 0, end: 100 })}>
          <ZoomOut /></button>}
        <div className="info-wrap">
          <button className="icon" title="Como ler este gráfico" aria-expanded={showInfo}
            onClick={() => setShowInfo(v => !v)}><Info /></button>
          {showInfo && <div className="telemetry-info" onClick={() => setShowInfo(false)}>
            <b>Legenda</b> — clique num item da legenda para mostrar ou esconder aquela série.
            <br /><b>Zoom</b> — arraste sobre o gráfico para ampliar um período; a roda
            aproxima/afasta e ⤺ volta ao período inteiro.
            <br /><b>Mediana</b> (tracejado) — valor típico do mês na estação: em metade dos
            {telemetryStats?.vars?.vazao?.years ?? telemetryStats?.vars?.cota?.years
              ? ` ~${telemetryStats?.vars?.vazao?.years ?? telemetryStats?.vars?.cota?.years} anos de histórico`
              : ' anos de histórico'} o valor ficou acima, em metade abaixo.
            <br /><b>P10–P90</b> (faixa sombreada) — em 80% dos anos o valor ficou dentro
            da faixa. Acima dela = anormalmente alto para a época; abaixo = anormalmente baixo.
          </div>}
        </div>
        <span>{stationsLoading ? 'Buscando estações na ANA…'
          : seriesLoading ? 'Carregando série…'
          : stationsError ?? seriesError
          ?? (station ? `${station.kind === 'Fluviometrica' ? 'Fluviométrica' : 'Pluviométrica'} · ${station.municipality}/${station.uf} · ANA/Hidro` : '')
            + (statsStatus === 'loading' ? ' · calculando climatologia…'
            : statsStatus === 'empty' ? ' · sem histórico convencional — só a série recente'
            : statsStatus === 'error' ? ' · estatísticas indisponíveis (falha na ANA)'
            : statsStatus === 'ok' && station?.kind === 'Fluviometrica'
              && (!telemetryStats?.vars?.vazao || !telemetryStats?.vars?.cota)
              ? ` · sem histórico de ${[!telemetryStats?.vars?.vazao && 'vazão',
                  !telemetryStats?.vars?.cota && 'cota'].filter(Boolean).join(' e ')}`
            : '')}</span>
      </> : <>
        {(['elevation', 'slope'] as const).map(mode => <button className="btn" key={mode}
          aria-pressed={mode === chartMode} onClick={() => st().setChartMode(mode)}>
          {mode === 'elevation' ? 'Elevação' : 'Declividade'}
        </button>)}
        {chartMode === 'slope' && <select aria-label="Janela da declividade" value={slopeWindowKm}
          onChange={e => st().setSlopeWindowKm(Number(e.target.value))}>
          {SLOPE_WINDOWS.map(w => <option key={w} value={w}>{w.toLocaleString('pt-BR')} km</option>)}
        </select>}
        {selection ? <button className="icon" title="Limpar seleção" onClick={() => setSelection(null)}><X /></button>
          : <span>{chartMode === 'slope' && slopeWindowKm <= 1
            ? 'Janelas curtas são mais sensíveis a erros de elevação.'
            : 'Arraste no gráfico para analisar um trecho'}</span>}
      </>}
      <button className="icon ml-auto" title="Recolher perfil" onClick={() => st().setChartOpen(false)}><ChevronDown /></button>
    </div>
    <div ref={ref} className="min-h-0 flex-1" />
  </>;
}
