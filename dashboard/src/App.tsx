import { useEffect, useMemo, useState } from 'react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

type Sample = {
  timestamp: string
  app_gb: number
  wired_gb: number
  compressed_gb: number
  swap_used_gb: number
  free_pct: number
}

type Proc = {
  timestamp: string
  rank: number
  rss_gb: number
  pct_mem: number
  command: string
}

type GroupRow = {
  group: string
  rss: number
  command: string
  largestRss: number
  at: string
}

type RangeId = '1h' | '24h' | '7d' | 'all'
type ProcView = 'peak' | 'current'

const RANGES: { id: RangeId; label: string; ms: number | null }[] = [
  { id: '1h', label: '1H', ms: 60 * 60 * 1000 },
  { id: '24h', label: '24H', ms: 24 * 60 * 60 * 1000 },
  { id: '7d', label: '7D', ms: 7 * 24 * 60 * 60 * 1000 },
  { id: 'all', label: 'ALL', ms: null },
]

const CEILING_GB = 48
const POLL_MS = 10_000
const SWAP_WARN_GB = 0.5

const fmt = (n: number, d = 1) =>
  n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })

const fmtTimeShort = (iso: string) => {
  const d = new Date(iso)
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
}

const fmtTimeFull = (iso: string) => {
  const d = new Date(iso)
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

const totalOf = (s: Sample) => s.app_gb + s.wired_gb + s.compressed_gb

const groupKeyOf = (cmd: string) => {
  const base = cmd.split('/').pop() ?? cmd
  const stripped = base.replace(/\s*\([^)]*\)\s*$/, '').trim()
  return stripped || base
}

const truncate = (s: string, n = 26) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

const TOP_N = 15

const rollupAtTimestamp = (procs: Proc[]) => {
  const sums = new Map<string, { sum: number; largest: Proc }>()
  for (const p of procs) {
    const k = groupKeyOf(p.command)
    const cur = sums.get(k)
    if (cur) {
      cur.sum += p.rss_gb
      if (p.rss_gb > cur.largest.rss_gb) cur.largest = p
    } else {
      sums.set(k, { sum: p.rss_gb, largest: p })
    }
  }
  return sums
}

export default function App() {
  const [samples, setSamples] = useState<Sample[]>([])
  const [procs, setProcs] = useState<Proc[]>([])
  const [error, setError] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [range, setRange] = useState<RangeId>('24h')
  const [procView, setProcView] = useState<ProcView>('peak')

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const [r1, r2] = await Promise.all([
          fetch('/api/ram', { cache: 'no-store' }),
          fetch('/api/procs', { cache: 'no-store' }),
        ])
        if (!r1.ok) throw new Error(`/api/ram HTTP ${r1.status}`)
        if (!r2.ok) throw new Error(`/api/procs HTTP ${r2.status}`)
        const [j1, j2] = await Promise.all([r1.json(), r2.json()])
        if (!alive) return
        setSamples(j1.samples ?? [])
        setProcs(j2.samples ?? [])
        setLastUpdated(new Date())
        setError(null)
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      }
    }
    load()
    const id = setInterval(load, POLL_MS)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [])

  const peaks = useMemo(() => {
    let total = 0
    let swap = 0
    let totalAt = ''
    let swapAt = ''
    for (const s of samples) {
      const t = totalOf(s)
      if (t > total) {
        total = t
        totalAt = s.timestamp
      }
      if (s.swap_used_gb > swap) {
        swap = s.swap_used_gb
        swapAt = s.timestamp
      }
    }
    return { total, swap, totalAt, swapAt }
  }, [samples])

  const current = samples.at(-1)
  const currentTotal = current ? totalOf(current) : 0

  const chartData = useMemo(() => {
    const cfg = RANGES.find((r) => r.id === range)!
    if (cfg.ms == null) return samples
    const cutoff = Date.now() - cfg.ms
    return samples.filter((s) => new Date(s.timestamp).getTime() >= cutoff)
  }, [samples, range])

  const yMax = Math.max(CEILING_GB * 1.05, peaks.total * 1.1)

  // Top consumers — peak view: for each timestamp, sum RSS by group;
  // each group's bar = the highest sum it ever reached, plus the largest
  // single proc at that peak moment.
  const peakGroups = useMemo<GroupRow[]>(() => {
    const byTs = new Map<string, Proc[]>()
    for (const p of procs) {
      const list = byTs.get(p.timestamp)
      if (list) list.push(p)
      else byTs.set(p.timestamp, [p])
    }
    const peaksByGroup = new Map<string, GroupRow>()
    for (const [ts, list] of byTs) {
      const sums = rollupAtTimestamp(list)
      for (const [k, info] of sums) {
        const existing = peaksByGroup.get(k)
        if (!existing || info.sum > existing.rss) {
          peaksByGroup.set(k, {
            group: k,
            rss: info.sum,
            command: info.largest.command,
            largestRss: info.largest.rss_gb,
            at: ts,
          })
        }
      }
    }
    return Array.from(peaksByGroup.values())
      .sort((a, b) => b.rss - a.rss)
      .slice(0, TOP_N)
  }, [procs])

  // Top consumers — current view: most recent timestamp's snapshot.
  const currentGroups = useMemo<GroupRow[]>(() => {
    if (procs.length === 0) return []
    let latest = ''
    for (const p of procs) if (p.timestamp > latest) latest = p.timestamp
    const list = procs.filter((p) => p.timestamp === latest)
    const sums = rollupAtTimestamp(list)
    return Array.from(sums.entries())
      .map(([k, info]) => ({
        group: k,
        rss: info.sum,
        command: info.largest.command,
        largestRss: info.largest.rss_gb,
        at: latest,
      }))
      .sort((a, b) => b.rss - a.rss)
      .slice(0, TOP_N)
  }, [procs])

  const groupData = procView === 'peak' ? peakGroups : currentGroups
  const groupMax = groupData[0]?.rss ?? 0
  const procSnapshotAt = currentGroups[0]?.at ?? ''

  return (
    <div className='min-h-screen bg-grid'>
      <div className='mx-auto max-w-[1400px] px-6 py-8'>
        {/* HEADER */}
        <header className='mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-edge pb-6'>
          <div>
            <div className='font-mono text-[10px] uppercase tracking-[0.32em] text-muted'>
              Telemetry · Memory Pressure · MAC-LOCAL
            </div>
            <h1 className='mt-2 font-mono text-2xl tracking-tight text-ink'>
              <span className='text-app'>RAM</span>
              <span className='text-dim'>·</span>
              <span>TRACK</span>
              <span className='ml-3 text-sm font-normal text-muted'>
                /samgutentag/{CEILING_GB}gb
              </span>
            </h1>
          </div>
          <div className='flex items-center gap-6'>
            <StatusPill error={error} />
            <div className='font-mono text-[11px] tracking-wider text-muted'>
              <span className='text-dim'>LAST&nbsp;TICK&nbsp;</span>
              <span className='tabular text-ink-2'>
                {lastUpdated
                  ? lastUpdated.toLocaleTimeString(undefined, { hour12: false })
                  : '——:——:——'}
              </span>
            </div>
          </div>
        </header>

        {/* STAT ROW */}
        <section className='mb-8 grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5'>
          <Stat
            label='Current Total'
            value={current ? fmt(currentTotal, 2) : '—'}
            unit='GB'
            tone='primary'
            sub={
              current
                ? `${fmt((currentTotal / CEILING_GB) * 100, 0)}% of ${CEILING_GB} GB ceiling`
                : 'awaiting data'
            }
          />
          <Stat
            label='Current Swap'
            value={current ? fmt(current.swap_used_gb, 2) : '—'}
            unit='GB'
            tone={current && current.swap_used_gb > SWAP_WARN_GB ? 'alarm' : 'neutral'}
            sub={
              current
                ? current.swap_used_gb > SWAP_WARN_GB
                  ? 'PRESSURE — paging to disk'
                  : 'nominal'
                : '—'
            }
          />
          <Stat
            label='Free'
            value={current ? fmt(current.free_pct, 0) : '—'}
            unit='%'
            tone='neutral'
            sub='headroom'
          />
          <Stat
            emphasize
            label='Peak Total · ALL TIME'
            value={samples.length ? fmt(peaks.total, 2) : '—'}
            unit='GB'
            tone='primary'
            sub={peaks.totalAt ? fmtTimeFull(peaks.totalAt) : 'awaiting data'}
          />
          <Stat
            emphasize
            label='Peak Swap · ALL TIME'
            value={samples.length ? fmt(peaks.swap, 2) : '—'}
            unit='GB'
            tone={peaks.swap > 1 ? 'alarm' : 'primary'}
            sub={peaks.swapAt ? fmtTimeFull(peaks.swapAt) : 'awaiting data'}
          />
        </section>

        {/* CHART PANEL */}
        <section className='bracket border border-edge bg-panel'>
          <div className='flex flex-wrap items-center justify-between gap-3 border-b border-edge px-5 py-3'>
            <div className='font-mono text-[10px] uppercase tracking-[0.32em] text-muted'>
              <span className='text-app'>◆</span> Memory Composition · Stacked GB over Time
            </div>
            <div className='flex gap-px overflow-hidden border border-edge font-mono text-[11px]'>
              {RANGES.map((r) => {
                const active = range === r.id
                return (
                  <button
                    key={r.id}
                    onClick={() => setRange(r.id)}
                    className={
                      'px-3 py-1 tracking-[0.2em] transition-colors ' +
                      (active
                        ? 'bg-app text-surface'
                        : 'bg-panel-2 text-muted hover:bg-edge hover:text-ink')
                    }
                  >
                    {r.label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className='h-[480px] px-2 py-4'>
            <ResponsiveContainer width='100%' height='100%'>
              <AreaChart data={chartData} margin={{ top: 16, right: 28, left: 4, bottom: 8 }}>
                <defs>
                  <linearGradient id='g-app' x1='0' x2='0' y1='0' y2='1'>
                    <stop offset='0%' stopColor='#5BE5C9' stopOpacity={0.55} />
                    <stop offset='100%' stopColor='#5BE5C9' stopOpacity={0.05} />
                  </linearGradient>
                  <linearGradient id='g-wired' x1='0' x2='0' y1='0' y2='1'>
                    <stop offset='0%' stopColor='#38B2AC' stopOpacity={0.5} />
                    <stop offset='100%' stopColor='#38B2AC' stopOpacity={0.05} />
                  </linearGradient>
                  <linearGradient id='g-comp' x1='0' x2='0' y1='0' y2='1'>
                    <stop offset='0%' stopColor='#C9A14A' stopOpacity={0.45} />
                    <stop offset='100%' stopColor='#C9A14A' stopOpacity={0.05} />
                  </linearGradient>
                </defs>

                <CartesianGrid stroke='#15202E' strokeDasharray='2 4' vertical={false} />

                <XAxis
                  dataKey='timestamp'
                  tickFormatter={fmtTimeShort}
                  tick={{ fill: '#6B7B8C', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                  stroke='#1F2A38'
                  tickLine={false}
                  minTickGap={56}
                />
                <YAxis
                  tick={{ fill: '#6B7B8C', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                  stroke='#1F2A38'
                  tickLine={false}
                  domain={[0, yMax]}
                  tickFormatter={(v) => `${v}`}
                  width={44}
                  unit=' GB'
                />

                <Tooltip
                  cursor={{ stroke: '#5BE5C9', strokeOpacity: 0.4, strokeDasharray: '3 3' }}
                  contentStyle={{
                    background: '#0A0F14',
                    border: '1px solid #1F2A38',
                    borderRadius: 0,
                    fontFamily: 'JetBrains Mono',
                    fontSize: 12,
                    padding: '8px 12px',
                  }}
                  itemStyle={{ color: '#E6EDF3', padding: '2px 0' }}
                  labelStyle={{ color: '#6B7B8C', marginBottom: 4 }}
                  labelFormatter={(v) => fmtTimeFull(String(v))}
                  formatter={(value: number, name: string) => [`${fmt(value, 2)} GB`, name]}
                />

                <ReferenceLine
                  y={CEILING_GB}
                  stroke='#4A5568'
                  strokeDasharray='4 6'
                  strokeWidth={1}
                  label={{
                    value: `CEILING · ${CEILING_GB} GB`,
                    position: 'right',
                    fill: '#6B7B8C',
                    fontSize: 10,
                    fontFamily: 'JetBrains Mono',
                  }}
                />

                <Area
                  type='monotone'
                  dataKey='app_gb'
                  stackId='1'
                  name='App'
                  stroke='#5BE5C9'
                  strokeWidth={1.5}
                  fill='url(#g-app)'
                  isAnimationActive={false}
                />
                <Area
                  type='monotone'
                  dataKey='wired_gb'
                  stackId='1'
                  name='Wired'
                  stroke='#38B2AC'
                  strokeWidth={1.5}
                  fill='url(#g-wired)'
                  isAnimationActive={false}
                />
                <Area
                  type='monotone'
                  dataKey='compressed_gb'
                  stackId='1'
                  name='Compressed'
                  stroke='#C9A14A'
                  strokeWidth={1.5}
                  fill='url(#g-comp)'
                  isAnimationActive={false}
                />

                <Line
                  type='monotone'
                  dataKey='swap_used_gb'
                  name='Swap'
                  stroke='#FF5C5C'
                  strokeWidth={2.25}
                  dot={false}
                  activeDot={{ r: 4, stroke: '#FF5C5C', strokeWidth: 2, fill: '#0A0F14' }}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          <div className='flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-edge px-5 py-3 font-mono text-[10px] tracking-[0.2em]'>
            <LegendDot color='#5BE5C9' label='APP' />
            <LegendDot color='#38B2AC' label='WIRED' />
            <LegendDot color='#C9A14A' label='COMPRESSED' />
            <LegendDot color='#FF5C5C' label='SWAP' line />
            <LegendDot color='#4A5568' label={`${CEILING_GB} GB CEILING`} dashed />
            <span className='ml-auto text-dim'>
              <span className='tabular text-muted'>{chartData.length}</span> in view ·{' '}
              <span className='tabular text-muted'>{samples.length}</span> total · poll{' '}
              {POLL_MS / 1000}s
            </span>
          </div>
        </section>

        {/* TOP CONSUMERS PANEL */}
        <section className='bracket mt-6 border border-edge bg-panel'>
          <div className='flex flex-wrap items-center justify-between gap-3 border-b border-edge px-5 py-3'>
            <div className='font-mono text-[10px] uppercase tracking-[0.32em] text-muted'>
              <span className='text-app'>◆</span> Top Memory Consumers · grouped by binary
            </div>
            <div className='flex gap-px overflow-hidden border border-edge font-mono text-[11px]'>
              {(
                [
                  { id: 'peak', label: 'PEAK · ALL TIME' },
                  { id: 'current', label: 'CURRENT' },
                ] as { id: ProcView; label: string }[]
              ).map((b) => {
                const active = procView === b.id
                return (
                  <button
                    key={b.id}
                    onClick={() => setProcView(b.id)}
                    className={
                      'px-3 py-1 tracking-[0.2em] transition-colors ' +
                      (active
                        ? 'bg-app text-surface'
                        : 'bg-panel-2 text-muted hover:bg-edge hover:text-ink')
                    }
                  >
                    {b.label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className='h-[540px] px-2 py-4'>
            {groupData.length === 0 ? (
              <div className='flex h-full items-center justify-center font-mono text-xs tracking-[0.2em] text-dim'>
                AWAITING PROC SAMPLES
              </div>
            ) : (
              <ResponsiveContainer width='100%' height='100%'>
                <BarChart
                  layout='vertical'
                  data={groupData}
                  margin={{ top: 8, right: 56, left: 8, bottom: 16 }}
                  barCategoryGap={4}
                >
                  <CartesianGrid stroke='#15202E' strokeDasharray='2 4' horizontal={false} />
                  <XAxis
                    type='number'
                    tick={{ fill: '#6B7B8C', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                    stroke='#1F2A38'
                    tickLine={false}
                    domain={[0, Math.max(groupMax * 1.05, 0.1)]}
                    tickFormatter={(v) => `${v}`}
                    unit=' GB'
                  />
                  <YAxis
                    type='category'
                    dataKey='group'
                    tick={{ fill: '#B7C3D0', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                    stroke='#1F2A38'
                    tickLine={false}
                    width={210}
                    interval={0}
                    tickFormatter={(v) => truncate(String(v))}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(91, 229, 201, 0.06)' }}
                    content={<ProcTooltip />}
                  />
                  <Bar
                    dataKey='rss'
                    isAnimationActive={false}
                    radius={[0, 2, 2, 0]}
                  >
                    {groupData.map((_, i) => {
                      const t = groupData.length > 1 ? i / (groupData.length - 1) : 0
                      const alpha = 0.95 - t * 0.55
                      return (
                        <Cell
                          key={i}
                          fill={`rgba(91, 229, 201, ${alpha})`}
                          stroke='rgba(91, 229, 201, 0.9)'
                          strokeWidth={0.5}
                        />
                      )
                    })}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className='flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-edge px-5 py-3 font-mono text-[10px] tracking-[0.2em] text-dim'>
            {procView === 'peak' ? (
              <>
                <span>
                  <span className='text-muted'>PEAK</span> · highest summed RSS each group ever reached
                </span>
                <span className='ml-auto'>
                  <span className='tabular text-muted'>{peakGroups.length}</span> groups ·{' '}
                  <span className='tabular text-muted'>{procs.length}</span> proc rows
                </span>
              </>
            ) : (
              <>
                <span>
                  <span className='text-muted'>CURRENT</span> · most recent snapshot{' '}
                  {procSnapshotAt && (
                    <span className='text-muted'>· {fmtTimeFull(procSnapshotAt)}</span>
                  )}
                </span>
                <span className='ml-auto'>
                  <span className='tabular text-muted'>{currentGroups.length}</span> groups in snapshot
                </span>
              </>
            )}
          </div>
        </section>

        {error && (
          <div className='mt-4 border border-swap/40 bg-swap/10 px-4 py-2 font-mono text-xs text-swap'>
            ERR · {error}
          </div>
        )}
      </div>
    </div>
  )
}

function StatusPill({ error }: { error: string | null }) {
  return (
    <div className='flex items-center gap-2 border border-edge bg-panel px-3 py-1 font-mono text-[10px] tracking-[0.3em]'>
      <span
        className={
          'inline-block h-1.5 w-1.5 rounded-full ' +
          (error ? 'bg-swap pulse-dot-warn' : 'bg-app pulse-dot')
        }
      />
      <span className={error ? 'text-swap' : 'text-app'}>{error ? 'OFFLINE' : 'LIVE'}</span>
    </div>
  )
}

type Tone = 'primary' | 'neutral' | 'alarm'

function Stat({
  label,
  value,
  unit,
  sub,
  tone,
  emphasize,
}: {
  label: string
  value: string
  unit: string
  sub?: string
  tone: Tone
  emphasize?: boolean
}) {
  const valueColor =
    tone === 'alarm' ? 'text-swap' : tone === 'primary' ? 'text-app' : 'text-ink'
  const wrap = emphasize
    ? 'bracket border-edge bg-panel-2'
    : 'border-edge bg-panel'
  const bracketWarn = emphasize && tone === 'alarm' ? 'bracket-warn' : ''

  return (
    <div className={`relative border ${wrap} ${bracketWarn} px-5 py-4`}>
      {emphasize && (
        <div className='absolute right-3 top-3 font-mono text-[8px] tracking-[0.3em] text-dim'>
          PEAK
        </div>
      )}
      <div className='font-mono text-[10px] uppercase tracking-[0.28em] text-muted'>
        {label}
      </div>
      <div className='mt-2 flex items-baseline gap-1.5'>
        <span className={`tabular font-mono text-[34px] leading-none ${valueColor}`}>
          {value}
        </span>
        <span className='font-mono text-xs uppercase tracking-widest text-muted'>{unit}</span>
      </div>
      {sub && (
        <div className='mt-2 font-mono text-[10px] uppercase tracking-[0.18em] text-dim'>
          {sub}
        </div>
      )}
    </div>
  )
}

type TooltipPayload = { payload: GroupRow }

function ProcTooltip({
  active,
  payload,
}: {
  active?: boolean
  payload?: TooltipPayload[]
}) {
  if (!active || !payload || payload.length === 0) return null
  const d = payload[0].payload
  return (
    <div
      style={{
        background: '#0A0F14',
        border: '1px solid #1F2A38',
        padding: '10px 14px',
        fontFamily: 'JetBrains Mono',
        fontSize: 12,
        maxWidth: 520,
      }}
    >
      <div style={{ color: '#E6EDF3', fontWeight: 600, marginBottom: 4 }}>{d.group}</div>
      <div style={{ color: '#5BE5C9' }}>{fmt(d.rss, 2)} GB · summed</div>
      <div
        style={{
          color: '#6B7B8C',
          marginTop: 8,
          fontSize: 9,
          letterSpacing: '0.25em',
          textTransform: 'uppercase',
        }}
      >
        Largest single proc · {fmt(d.largestRss, 2)} GB
      </div>
      <div
        style={{
          color: '#B7C3D0',
          marginTop: 4,
          wordBreak: 'break-all',
          fontSize: 11,
          lineHeight: 1.45,
        }}
      >
        {d.command}
      </div>
      <div style={{ color: '#3D4A5A', marginTop: 8, fontSize: 10 }}>{fmtTimeFull(d.at)}</div>
    </div>
  )
}

function LegendDot({
  color,
  label,
  line,
  dashed,
}: {
  color: string
  label: string
  line?: boolean
  dashed?: boolean
}) {
  return (
    <div className='flex items-center gap-2'>
      {line ? (
        <span className='inline-block h-[2px] w-4' style={{ background: color }} />
      ) : dashed ? (
        <span
          className='inline-block h-[2px] w-4'
          style={{
            background: `repeating-linear-gradient(to right, ${color} 0 4px, transparent 4px 8px)`,
          }}
        />
      ) : (
        <span className='inline-block h-2 w-2 rounded-full' style={{ background: color }} />
      )}
      <span className='text-muted'>{label}</span>
    </div>
  )
}
