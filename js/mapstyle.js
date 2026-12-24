// What the map looks like: colours, line widths and lettering.
// Warm land and teal water, to match the famous places on the start screen.
import { TILE_MAX_ZOOM } from './tiles.js';

const DAY = {
  land: '#fbeedd', town: '#f8e6d0', park: '#b9dc94', wood: '#9fce7f', sand: '#f8dfa6', pitch: '#a3d483',
  water: '#58c1c4', waterText: '#0d5a60', building: '#eec3a0', buildingEdge: '#d79f78', shadow: '#c98f68',
  road: '#ffffff', roadEdge: '#d5bfa9', main: '#ffd873', mainEdge: '#dba53a', path: '#b98a63', rail: '#a79a94',
  text: '#3a2c24', halo: '#fff8ee', placeText: '#7a3b18',
};
const NIGHT = {
  land: '#1d232d', town: '#202733', park: '#24402f', wood: '#1f3a2b', sand: '#3a3527', pitch: '#2a4a35',
  water: '#12454f', waterText: '#8fd6dc', building: '#38414f', buildingEdge: '#4d586a', shadow: '#12161c',
  road: '#566173', roadEdge: '#161b22', main: '#9b7c33', mainEdge: '#161b22', path: '#8a7a68', rail: '#5a6270',
  text: '#eef1f5', halo: '#12161c', placeText: '#ffd98a',
};

const CREDIT = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> ' +
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>';

const NAME = ['coalesce', ['get', 'name:latin'], ['get', 'name']];
const REGULAR = ['Noto Sans Regular'];
const BOLD = ['Noto Sans Bold'];
const is = (key, ...values) => ['in', ['get', key], ['literal', values]];
const all = (...tests) => ['all', ...tests];
const LINE = ['==', ['geometry-type'], 'LineString'];
/** Widths in pixels at zooms 10, 14, 16 and 19. */
const width = (a, b, c, d) => ['interpolate', ['exponential', 1.6], ['zoom'], 10, a, 14, b, 16, c, 19, d];

export function mapStyle(night) {
  const c = night ? NIGHT : DAY;
  const layer = (id, type, source, extra) => ({ id, type, source: 'osm', 'source-layer': source, ...extra });
  const fill = (id, source, filter, paint, more = {}) => layer(id, 'fill', source, { ...(filter && { filter }), paint, ...more });
  const line = (id, source, filter, paint, more = {}) => layer(id, 'line', source, {
    filter, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint, ...more,
  });
  const text = (id, source, filter, size, color, more = {}, layout = {}) => layer(id, 'symbol', source, {
    ...(filter && { filter }),
    layout: { 'text-field': NAME, 'text-font': REGULAR, 'text-size': size, 'text-max-width': 8, ...layout },
    paint: { 'text-color': color, 'text-halo-color': c.halo, 'text-halo-width': 1.6 },
    ...more,
  });

  // Each kind of road is drawn twice: a dark edge, then a lighter middle.
  const roads = [
    ['small', is('class', 'service', 'track', 'raceway'), [0, 1.5, 5, 22], 14, c.road, c.roadEdge],
    ['street', is('class', 'minor', 'busway'), [0, 3, 10, 46], 12, c.road, c.roadEdge],
    ['big', is('class', 'tertiary', 'secondary'), [1, 5, 14, 62], 9, c.road, c.roadEdge],
    ['main', is('class', 'primary', 'trunk', 'motorway'), [1.6, 6.5, 17, 74], 5, c.main, c.mainEdge],
  ];
  const tunnel = ['==', ['get', 'brunnel'], 'tunnel'];
  const solid = ['case', tunnel, 0.35, 1];

  return {
    version: 8,
    glyphs: 'ping://font/{fontstack}/{range}',
    sources: {
      osm: { type: 'vector', tiles: ['ping://tile/{z}/{x}/{y}'], maxzoom: TILE_MAX_ZOOM, attribution: CREDIT },
    },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': c.land } },
      fill('town', 'landuse', is('class', 'residential', 'commercial', 'retail', 'industrial', 'school', 'university', 'hospital'), { 'fill-color': c.town }),
      fill('grass', 'landcover', is('class', 'grass', 'farmland', 'wetland'), { 'fill-color': c.park, 'fill-opacity': 0.75 }),
      fill('wood', 'landcover', is('class', 'wood'), { 'fill-color': c.wood }),
      fill('sand', 'landcover', is('class', 'sand', 'rock'), { 'fill-color': c.sand }),
      fill('park', 'park', null, { 'fill-color': c.park, 'fill-opacity': 0.5 }),
      fill('pitch', 'landuse', is('class', 'pitch', 'playground', 'stadium', 'track', 'cemetery'), { 'fill-color': c.pitch }),
      fill('water', 'water', ['!=', ['get', 'brunnel'], 'tunnel'], { 'fill-color': c.water }),
      line('stream', 'waterway', ['!=', ['get', 'brunnel'], 'tunnel'], { 'line-color': c.water, 'line-width': width(0.5, 2, 4, 14) }),

      line('path', 'transportation', all(LINE, is('class', 'path', 'pedestrian')), {
        'line-color': c.path, 'line-width': width(0, 0.7, 1.4, 3), 'line-dasharray': [1.5, 2], 'line-opacity': ['case', tunnel, 0.2, 0.6],
      }, { minzoom: 14.5, layout: { 'line-join': 'round' } }),
      ...roads.map(([id, test, w, minzoom, , edge]) => line(`${id}-edge`, 'transportation', all(LINE, test), {
        'line-color': edge, 'line-width': width(...w.map((v) => (v ? v + 2 : 0))), 'line-opacity': solid,
      }, { minzoom })),
      ...roads.map(([id, test, w, minzoom, middle]) => line(id, 'transportation', all(LINE, test), {
        'line-color': middle, 'line-width': width(...w),
      }, { minzoom })),
      line('rail', 'transportation', is('class', 'rail', 'transit'), {
        'line-color': c.rail, 'line-width': width(0.6, 1.5, 3, 6), 'line-dasharray': [3, 1.2],
        'line-opacity': ['case', tunnel, 0.25, 1],
      }, { minzoom: 11, layout: {} }),

      // A soft shadow to one side gives buildings a little height.
      fill('building-shadow', 'building', null, {
        'fill-color': c.shadow, 'fill-opacity': 0.55,
        'fill-translate': ['interpolate', ['linear'], ['zoom'], 14, ['literal', [0.5, 0.5]], 19, ['literal', [6, 7]]],
      }, { minzoom: 14.5 }),
      fill('building', 'building', null, { 'fill-color': c.building, 'fill-outline-color': c.buildingEdge }, { minzoom: 13.5 }),

      text('house-number', 'housenumber', null, 11, c.text, { minzoom: 17.5 }, { 'text-field': ['get', 'housenumber'] }),
      text('landmark', 'poi', ['<=', ['get', 'rank'], 14], 12, c.placeText, { minzoom: 15.5 }, {
        'text-padding': 8, 'symbol-sort-key': ['get', 'rank'],
      }),
      text('landmark-more', 'poi', ['>', ['get', 'rank'], 14], 12, c.placeText, { minzoom: 17 }, {
        'text-padding': 6, 'symbol-sort-key': ['get', 'rank'],
      }),
      text('water-name', 'water_name', null, 13, c.waterText),
      text('river-name', 'waterway', null, 12, c.waterText, { minzoom: 13 }, { 'symbol-placement': 'line', 'symbol-spacing': 400 }),
      text('street-name', 'transportation_name', is('class', 'minor', 'service', 'path', 'track'),
        ['interpolate', ['linear'], ['zoom'], 14, 11, 18, 15], c.text, { minzoom: 14.5 }, { 'symbol-placement': 'line', 'symbol-spacing': 300 }),
      text('main-name', 'transportation_name', is('class', 'primary', 'secondary', 'tertiary', 'trunk', 'motorway'),
        ['interpolate', ['linear'], ['zoom'], 12, 11, 18, 16], c.text, { minzoom: 12.5 }, { 'symbol-placement': 'line', 'symbol-spacing': 320 }),
      text('area-name', 'place', is('class', 'suburb', 'neighbourhood', 'quarter', 'hamlet', 'island'), 13, c.placeText,
        { minzoom: 11.5, maxzoom: 16 }, { 'text-padding': 12 }),
      text('town-name', 'place', is('class', 'city', 'town', 'village'),
        ['interpolate', ['linear'], ['zoom'], 6, 12, 14, 19], c.text, { maxzoom: 15 }, { 'text-font': BOLD }),
    ],
  };
}
