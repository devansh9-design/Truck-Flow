import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react'
import type { MapRef } from 'react-map-gl/maplibre'
import type { StyleSpecification, MapSourceDataEvent, ErrorEvent } from 'maplibre-gl'

export const primaryStyle = import.meta.env.VITE_MAP_STYLE_URL || 'https://tiles.openfreemap.org/styles/liberty'
const backupStyle: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
    },
  },
  layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
}

// Replace only the style. The camera, trip state and deck.gl control stay mounted.
export function useBasemap(ref: RefObject<MapRef | null>) {
  const [message, setMessage] = useState('Loading map…')
  const attempt = useRef(0)
  const timer = useRef<number | undefined>(undefined)
  const failures = useRef(0)
  const loaded = useRef(false)

  function change(next: number) {
    window.clearTimeout(timer.current)
    attempt.current = next
    failures.current = 0
    loaded.current = false
    setMessage(['Loading map…', 'Retrying map…', 'Loading backup map…'][next])
    timer.current = window.setTimeout(advance, 15000)
    ref.current?.getMap().setStyle(next === 2 ? backupStyle : primaryStyle, { diff: false })
  }
  function advance() {
    if (attempt.current < 2) change(attempt.current + 1)
    else setMessage('Map unavailable')
  }
  const initialTimeout = useEffectEvent(advance)
  useEffect(() => {
    timer.current = window.setTimeout(initialTimeout, 15000)
    return () => window.clearTimeout(timer.current)
  }, [])

  function onError(event: ErrorEvent & { sourceId?: string; source?: { type: string } }) {
    if (event.source?.type === 'geojson' || ('name' in event.error && event.error.name === 'AbortError')) return
    if (event.sourceId && (event.sourceId === 'osm') !== (attempt.current === 2)) return
    if (!event.sourceId && !event.error.message.includes(primaryStyle)) {
      console.warn(event.error)
      return
    }
    if (event.sourceId === 'ne2_shaded' || ++failures.current > 1) return
    window.clearTimeout(timer.current)
    // A single failure can emit one event per tile. Retry the whole style once.
    timer.current = window.setTimeout(advance, 1500)
  }
  function onSourceData(event: MapSourceDataEvent) {
    if (!event.tile || event.source?.type === 'geojson') return
    if ((event.sourceId === 'osm') !== (attempt.current === 2)) return
    // Shaded relief alone doesn't mean that streets or labels have loaded.
    if (event.sourceId === 'ne2_shaded') return
    loaded.current = true
  }
  function onIdle() {
    // One missing edge tile should not replace an otherwise usable map.
    if (failures.current > 1 || (failures.current && !loaded.current)) return
    const sources = Object.values(ref.current?.getStyle()?.sources ?? {})
    if (!loaded.current && sources.some((s) => s.type === 'vector' || s.type === 'raster')) return
    failures.current = 0
    window.clearTimeout(timer.current)
    setMessage(attempt.current === 2 ? 'Backup map active' : '')
  }
  return { message, reload: () => change(0), events: { onError, onSourceData, onIdle } }
}
