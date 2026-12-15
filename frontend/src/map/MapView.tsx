import 'maplibre-gl/dist/maplibre-gl.css'
import { primaryStyle, useBasemap } from './useBasemap'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Layer,
  Map,
  Marker,
  NavigationControl,
  Popup,
  ScaleControl,
  Source,
  type MapLayerMouseEvent,
  type MapRef,
} from 'react-map-gl/maplibre'
import type { AlertsResponse, AnalyzeResponse, HeatmapResponse, Route, WeatherAlert } from '../api/types'
import { SeverityChip } from '../components/AlertsPanel'
import { alertsByPoint, SEVERITY_STYLE, topSeverity, type AlertPoint } from '../lib/alerts'
import { CheckpointDetails } from '../components/CheckpointDetails'
import { maplibregl } from './maplibre'
import { riskColorExpression, riskStyle } from '../lib/risk'
import { truckPosition } from '../lib/heatmap'
import { riskSegments } from '../lib/segments'
import { useTimeFormatter, useUi } from '../store/ui'

// deck.gl is only needed once a heatmap exists: load it on demand so it is not parsed at startup.
const HeatmapOverlay = lazy(() => import('./HeatmapOverlay').then((m) => ({ default: m.HeatmapOverlay })))

const US_VIEW = { longitude: -98.5, latitude: 39.5, zoom: 3.4 }
const INTERACTIVE = ['route-hit', 'other-checkpoints-hit']

const RECOMMENDED_COLOR = '#0369a1'
const ALTERNATE_COLOR = '#64748b'

interface Props {
  data: AnalyzeResponse | undefined
  heat?: HeatmapResponse
  /** P3-3 (informational): alert points sent to /api/alerts and the answer. */
  alerts?: { points: AlertPoint[]; data: AlertsResponse | undefined }
  /** P3-1: px of map hidden under the mobile bottom sheet (kept clear when fitting routes). */
  bottomInset?: number
  /** Driving mode: the truck's GPS position. */
  you?: { lat: number; lon: number; accuracy: number } | null
}

function findCheckpoint(routes: Route[], id: string | null) {
  if (!id) return null
  for (const r of routes) {
    const i = r.checkpoints.findIndex((c) => c.id === id)
    if (i >= 0) return { route: r, cp: r.checkpoints[i], isLast: i === r.checkpoints.length - 1 }
  }
  return null
}

export function MapView({ data, heat, alerts, bottomInset = 0, you }: Props) {
  const mapRef = useRef<MapRef>(null)
  const basemap = useBasemap(mapRef)
  const selectedRouteId = useUi((s) => s.selectedRouteId)
  const selectedCheckpointId = useUi((s) => s.selectedCheckpointId)
  const selectRoute = useUi((s) => s.selectRoute)
  const selectCheckpoint = useUi((s) => s.selectCheckpoint)
  const formatTime = useTimeFormatter()
  const units = useUi((s) => s.units)
  const selectedAlertPoint = useUi((s) => s.selectedAlertPoint)
  const selectAlertPoint = useUi((s) => s.selectAlertPoint)
  const [hoverRouteId, setHoverRouteId] = useState<string | null>(null)
  const [cursor, setCursor] = useState<string>('')

  const routes = useMemo(() => data?.routes ?? [], [data])
  const selected = routes.find((r) => r.id === selectedRouteId)

  const routeLines = useMemo(
    () => ({
      type: 'FeatureCollection' as const,
      features: routes.map((r) => ({
        type: 'Feature' as const,
        properties: { id: r.id, recommended: r.recommended, label: r.label },
        geometry: r.geometry,
      })),
    }),
    [routes],
  )

  const segments = useMemo(
    () => ({ type: 'FeatureCollection' as const, features: selected ? riskSegments(selected) : [] }),
    [selected],
  )

  // Checkpoints of the routes that are not selected: GPU circles, still clickable.
  const otherCheckpoints = useMemo(
    () => ({
      type: 'FeatureCollection' as const,
      features: routes
        .filter((r) => r.id !== selectedRouteId)
        .flatMap((r) =>
          r.checkpoints.map((c) => ({
            type: 'Feature' as const,
            properties: { id: c.id, level: c.risk.level },
            geometry: { type: 'Point' as const, coordinates: [c.lon, c.lat] },
          })),
        ),
    }),
    [routes, selectedRouteId],
  )

  // Read at fit time only: moving the sheet must not re-fit the map.
  const insetRef = useRef(bottomInset)
  useEffect(() => {
    insetRef.current = bottomInset
  }, [bottomInset])

  const fit = useCallback(() => {
    const bbox = data?.corridor.bbox
    const map = mapRef.current
    if (!bbox || !map) return
    const h = map.getContainer().clientHeight
    const pad = h < 500 ? 24 : 48
    // Never pad more than the map can give (tiny screens), or fitBounds refuses to move.
    const bottom = Math.min(pad + insetRef.current, Math.max(pad, h - pad - 80))
    map.fitBounds(
      [
        [bbox[0], bbox[1]],
        [bbox[2], bbox[3]],
      ],
      { padding: { top: pad + 40, left: pad, right: pad, bottom }, duration: 700 },
    )
  }, [data])

  useEffect(() => fit(), [fit])

  const activeCp = findCheckpoint(routes, selectedCheckpointId)

  const alertData = alerts?.data
  const alertGroups = useMemo(
    () =>
      alertData?.coverage === 'US' ? alertsByPoint(alertData.alerts) : new globalThis.Map<number, WeatherAlert[]>(),
    [alertData],
  )
  const activeAlertPoint = selectedAlertPoint !== null ? alerts?.points[selectedAlertPoint] : undefined
  const activeAlerts = selectedAlertPoint !== null ? alertGroups.get(selectedAlertPoint) : undefined

  // Bring an alert chosen from the list into view.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !activeAlertPoint) return
    if (!map.getBounds().contains([activeAlertPoint.lon, activeAlertPoint.lat])) {
      map.easeTo({ center: [activeAlertPoint.lon, activeAlertPoint.lat], duration: 500 })
    }
  }, [activeAlertPoint])

  function onClick(e: MapLayerMouseEvent) {
    const f = e.features?.[0]
    if (!f) return selectCheckpoint(null)
    if (f.layer.id === 'other-checkpoints-hit') selectCheckpoint(String(f.properties.id))
    else selectRoute(String(f.properties.id))
  }

  function onMove(e: MapLayerMouseEvent) {
    const f = e.features?.[0]
    setCursor(f ? 'pointer' : '')
    setHoverRouteId(f?.layer.id === 'route-hit' ? String(f.properties.id) : null)
  }

  const notSelected = ['!=', ['get', 'id'], selectedRouteId ?? ''] as const

  return (
    <Map
      ref={mapRef}
      mapLib={maplibregl}
      initialViewState={US_VIEW}
      mapStyle={primaryStyle}
      {...basemap.events}
      interactiveLayerIds={data ? INTERACTIVE : []}
      onClick={onClick}
      onMouseMove={onMove}
      onMouseLeave={() => {
        setCursor('')
        setHoverRouteId(null)
      }}
      onLoad={fit}
      cursor={cursor}
      style={{ width: '100%', height: '100%' }}
      attributionControl={{ compact: true }}
    >
      {basemap.message && (
        <div className="absolute left-1/2 top-3 z-10 -translate-x-1/2 rounded-lg bg-white/95 p-2 text-center text-xs text-slate-800 shadow">
          <span role="status">{basemap.message}</span>
          {basemap.message === 'Backup map active' && (
            <a
              className="block text-[10px] underline md:hidden"
              href="https://www.openstreetmap.org/copyright"
              target="_blank"
              rel="noreferrer"
            >
              © OpenStreetMap contributors
            </a>
          )}
          <button type="button" onClick={basemap.reload} className="block mx-auto font-semibold text-sky-800 underline">
            Reload map
          </button>
        </div>
      )}
      <NavigationControl position="top-right" showCompass={false} />
      <ScaleControl position="top-right" unit={units === 'metric' ? 'metric' : 'imperial'} />

      {heat && (
        <Suspense fallback={null}>
          <HeatmapOverlay heat={heat} />
        </Suspense>
      )}

      <Source id="routes" type="geojson" data={routeLines}>
        {/* Alternates: grey; the recommended route keeps a blue dashed line when not selected. */}
        <Layer
          id="route-casing"
          type="line"
          filter={notSelected as never}
          layout={{ 'line-join': 'round', 'line-cap': 'round' }}
          paint={{ 'line-color': '#ffffff', 'line-width': 7, 'line-opacity': 0.9 }}
        />
        <Layer
          id="route-alt"
          type="line"
          filter={['all', notSelected, ['!', ['get', 'recommended']]] as never}
          layout={{ 'line-join': 'round', 'line-cap': 'round' }}
          paint={{ 'line-color': ALTERNATE_COLOR, 'line-width': 4, 'line-opacity': 0.85 }}
        />
        <Layer
          id="route-rec"
          type="line"
          filter={['all', notSelected, ['get', 'recommended']] as never}
          layout={{ 'line-join': 'round' }}
          paint={{ 'line-color': RECOMMENDED_COLOR, 'line-width': 4, 'line-dasharray': [2, 1.5] }}
        />
        <Layer
          id="route-hover"
          type="line"
          filter={['all', notSelected, ['==', ['get', 'id'], hoverRouteId ?? '']] as never}
          layout={{ 'line-join': 'round', 'line-cap': 'round' }}
          paint={{ 'line-color': '#0f172a', 'line-width': 6, 'line-opacity': 0.35 }}
        />
        <Layer
          id="route-hit"
          type="line"
          filter={notSelected as never}
          paint={{ 'line-color': '#000000', 'line-width': 16, 'line-opacity': 0 }}
        />
      </Source>

      <Source id="selected-segments" type="geojson" data={segments}>
        <Layer
          id="selected-casing"
          type="line"
          layout={{ 'line-join': 'round', 'line-cap': 'round' }}
          paint={{ 'line-color': '#0f172a', 'line-width': 9 }}
        />
        <Layer
          id="selected-risk"
          type="line"
          layout={{ 'line-join': 'round', 'line-cap': 'round' }}
          paint={{ 'line-color': riskColorExpression() as never, 'line-width': 5.5 }}
        />
      </Source>

      <Source id="other-checkpoints" type="geojson" data={otherCheckpoints}>
        <Layer
          id="other-checkpoints"
          type="circle"
          paint={{
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 3, 9, 6],
            'circle-color': riskColorExpression() as never,
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': 1.5,
          }}
        />
        {/* Invisible, larger target so the small dots are easy to click or tap. */}
        <Layer id="other-checkpoints-hit" type="circle" paint={{ 'circle-radius': 11, 'circle-opacity': 0 }} />
      </Source>

      {selected?.checkpoints.map((cp, i) => {
        const s = riskStyle(cp.risk.level)
        const end = i === 0 || i === selected.checkpoints.length - 1
        const name = i === 0 ? 'Origin' : end ? 'Destination' : `Checkpoint ${cp.index}`
        return (
          <Marker
            key={cp.id}
            longitude={cp.lon}
            latitude={cp.lat}
            onClick={(e) => {
              e.originalEvent.stopPropagation()
              selectCheckpoint(cp.id)
            }}
          >
            <button
              type="button"
              data-testid="checkpoint-marker"
              aria-label={`${selected.label} ${name}: ${s.label} risk, ETA ${formatTime(cp.eta)}`}
              title={`${name} · ${s.label} · ETA ${formatTime(cp.eta)}`}
              className={`flex items-center justify-center rounded-full border-2 font-bold leading-none shadow focus:outline-none focus-visible:ring-4 focus-visible:ring-sky-500/60 ${
                end ? 'h-7 w-7 border-slate-900 text-xs' : 'h-5 w-5 border-white text-[10px]'
              } ${selectedCheckpointId === cp.id ? 'scale-125 ring-2 ring-slate-900' : ''}`}
              style={{ background: s.color, color: s.text }}
            >
              {i === 0 ? 'A' : end ? 'B' : <span aria-hidden="true">{s.icon}</span>}
            </button>
          </Marker>
        )
      })}

      {selected && heat && <TruckMarker route={selected} times={heat.times} />}

      {you && (
        <Marker longitude={you.lon} latitude={you.lat} anchor="center" style={{ zIndex: 3 }}>
          <div
            role="img"
            aria-label="Your current position"
            title={`Your position (±${Math.round(you.accuracy)} m)`}
            data-testid="you-marker"
            className="h-5 w-5 rounded-full border-[3px] border-white bg-blue-600 shadow-[0_0_0_6px_rgb(37_99_235/0.25)]"
          />
        </Marker>
      )}

      {alerts &&
        [...alertGroups.entries()].map(([i, list]) => {
          const pt = alerts.points[i]
          if (!pt) return null
          const st = SEVERITY_STYLE[topSeverity(list)]
          return (
            <Marker
              key={`alert-${i}`}
              longitude={pt.lon}
              latitude={pt.lat}
              anchor="bottom"
              offset={[0, -6]}
              onClick={(e) => {
                e.originalEvent.stopPropagation()
                selectAlertPoint(selectedAlertPoint === i ? null : i)
              }}
            >
              <button
                type="button"
                data-testid="alert-badge"
                aria-label={`Weather alerts here: ${list.map((a) => a.event).join(', ')}`}
                title={list.map((a) => a.event).join(', ')}
                className="flex h-6 min-w-6 items-center justify-center gap-0.5 rounded-md border-2 px-1 text-[11px] font-bold shadow focus:outline-none focus-visible:ring-4 focus-visible:ring-orange-400/60"
                style={{ background: st.bg, color: st.text, borderColor: st.border }}
              >
                <span aria-hidden="true">⚠</span>
                {list.length > 1 && <span aria-hidden="true">{list.length}</span>}
              </button>
            </Marker>
          )
        })}

      {activeAlertPoint && activeAlerts && (
        <Popup
          longitude={activeAlertPoint.lon}
          latitude={activeAlertPoint.lat}
          onClose={() => selectAlertPoint(null)}
          closeOnClick={false}
          maxWidth="300px"
          offset={30}
          focusAfterOpen={false}
        >
          <div className="min-w-52 space-y-1.5 text-xs">
            <p className="font-semibold text-slate-900">Weather alerts (NWS)</p>
            {activeAlerts.map((a) => (
              <div key={a.id}>
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium text-slate-900">{a.event}</span>
                  <SeverityChip alert={a} />
                </div>
                <p className="text-slate-500">
                  {a.onset ? formatTime(a.onset) : 'Now'} → {a.ends ? formatTime(a.ends) : 'further notice'}
                </p>
              </div>
            ))}
            <p className="text-[11px] text-slate-500">Informational: does not change risk or ranking.</p>
          </div>
        </Popup>
      )}

      {activeCp && (
        <Popup
          longitude={activeCp.cp.lon}
          latitude={activeCp.cp.lat}
          onClose={() => selectCheckpoint(null)}
          closeOnClick={false}
          maxWidth="320px"
          offset={14}
          focusAfterOpen={false}
        >
          <CheckpointDetails cp={activeCp.cp} routeLabel={activeCp.route.label} isLast={activeCp.isLast} />
        </Popup>
      )}
    </Map>
  )
}

/**
 * Where the truck on the selected route is at the slider hour (from checkpoint ETAs).
 * Subscribes to the hour itself so scrubbing re-renders only this marker, not the map.
 */
function TruckMarker({ route, times }: { route: Route; times: string[] }) {
  const hour = useUi((s) => s.heatHour)
  const at = times[hour]
  if (!at) return null
  const p = truckPosition(route, new Date(at).getTime())
  return (
    <Marker longitude={p.lon} latitude={p.lat} anchor="center" style={{ zIndex: 2 }}>
      <div
        role="img"
        aria-label={`Truck on ${route.label} at the selected forecast hour`}
        title="Truck position at the selected hour"
        className="pointer-events-none flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-slate-900 text-base shadow-lg"
      >
        <span aria-hidden="true">🚚</span>
      </div>
    </Marker>
  )
}
