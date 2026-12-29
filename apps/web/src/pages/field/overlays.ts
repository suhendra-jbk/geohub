// What GeoHub Field itself draws on a map.
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl'
import { BASEMAPS } from '../../services/basemaps'

export const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }
/** The background without a basemap. */
export const PLAIN = BASEMAPS.find((b) => b.id === 'offline-grid')!.styleSpec as StyleSpecification
const UNSENT = '#f59e0b'

/** Layers of Field itself, bottom to top; always above the map's layers. */
export const OVERLAYS: LayerSpecification[] = [
  {
    id: 'field-unsent-line',
    type: 'line',
    source: 'field-unsent',
    filter: ['!=', ['geometry-type'], 'Point'],
    paint: { 'line-color': UNSENT, 'line-width': 3, 'line-dasharray': [2, 1] }
  },
  {
    id: 'field-unsent-pt',
    type: 'circle',
    source: 'field-unsent',
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-radius': 13,
      'circle-opacity': 0,
      'circle-stroke-color': UNSENT,
      'circle-stroke-width': 3
    }
  },
  {
    id: 'field-draft-fill',
    type: 'fill',
    source: 'field-draft',
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': UNSENT, 'fill-opacity': 0.18 }
  },
  {
    id: 'field-draft-line',
    type: 'line',
    source: 'field-draft',
    paint: { 'line-color': UNSENT, 'line-width': 3, 'line-dasharray': [2, 1] }
  },
  {
    id: 'field-draft-pt',
    type: 'circle',
    source: 'field-draft',
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-radius': ['match', ['get', 'role'], 'picked', 10, 'point', 8, 'mid', 5, 5],
      'circle-color': ['match', ['get', 'role'], 'picked', '#2563eb', 'mid', '#fff', UNSENT],
      'circle-stroke-color': ['match', ['get', 'role'], 'mid', UNSENT, '#fff'],
      'circle-stroke-width': 2
    }
  },
  {
    id: 'field-gps-acc',
    type: 'circle',
    source: 'field-gps',
    paint: { 'circle-radius': ['get', 'px'], 'circle-color': '#3b82f6', 'circle-opacity': 0.12 }
  },
  {
    id: 'field-gps-dot',
    type: 'circle',
    source: 'field-gps',
    paint: {
      'circle-radius': 7,
      'circle-color': '#2563eb',
      'circle-stroke-color': '#fff',
      'circle-stroke-width': 2
    }
  }
]
