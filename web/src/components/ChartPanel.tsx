import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import { ChevronDown, X } from 'lucide-react';
import { SLOPE_WINDOWS, useStore } from '../store';
import { slopeQuality, slopeWindows } from '../lib/geo';

const fmt = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 2 });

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
  const st = useStore.getState;

  // init
  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    chart.on('updateAxisPointer', (e: any) => {
      const v = e.axesInfo?.[0]?.value;
      if (typeof v === 'number') setHoverKm(v);
    });
    chart.on('globalout', () => setHoverKm(null));
    chart.on('brushEnd', (params: any) => {
      const area = params.areas?.[0];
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
          ...(slope && { formatter: (params: any) => {
            const i = params[0]?.dataIndex;
            if (!slope[i]) return '';
            const { a, b, slope: value, drop } = slope[i];
            const { count, missing, deviation } = slopeQuality(profile, a, b);
            const warning = missing || count < 3 ? 'Poucas amostras ou lacunas no DEM'
              : deviation != null && deviation > Math.max(0.01, Math.abs(drop))
                ? `Desvio mediano (${fmt(deviation)} m) maior que o desnível` : '';
            return `<b>Km ${fmt(distKm[i])} · ${fmt(value)} m/km</b><br/>` +
              `Janela: km ${fmt(a)} a ${fmt(b)}<br/>` +
              `${drop < 0 ? 'Subida' : 'Descida'}: ${fmt(Math.abs(drop))} m em ${fmt(b - a)} km` +
              (warning ? `<br/><span style="color:#ffbf71">${warning}</span>` : '');
          }, extraCssText: 'max-width: 90%; white-space: normal; font-size: 12px;' }),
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
  }, [profile, chartMode, slopeWindowKm, chartOpen]);

  useEffect(() => {
    chartRef.current?.dispatchAction({ type: 'brush', areas: selection
      ? [{ brushType: 'lineX', xAxisIndex: 0, coordRange: selection }] : [] });
  }, [selection, profile, chartMode, slopeWindowKm]);

  // map → chart: move tooltip/cursor to hoverKm
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !profile) return;
    if (hoverKm == null) { chart.dispatchAction({ type: 'hideTip' }); return; }
    // nearest index
    const d = profile.distKm;
    let lo = 0, hi = d.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (d[m] < hoverKm) lo = m + 1; else hi = m; }
    if (lo > 0 && (hoverKm - d[lo - 1] < d[lo] - hoverKm ||
        (d[lo] === profile.upstreamFromKm && hoverKm < d[lo]))) lo--;
    chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: lo }, { silent: true });
  }, [hoverKm, profile]);

  if (!profile) return null;
  return <>
    <div className="chart-tools">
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
      <button className="icon ml-auto" title="Recolher perfil" onClick={() => st().setChartOpen(false)}><ChevronDown /></button>
    </div>
    <div ref={ref} className="min-h-0 flex-1" />
  </>;
}
