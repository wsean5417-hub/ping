"""Draws the famous-street pictures in places/ as sharp vector maps (SVG).

Only needed when adding or changing a place:
    pip install pmtiles mapbox-vector-tile shapely
    python3 tools/draw_places.py            (all places)
    python3 tools/draw_places.py paris      (just one)
Then add the place to js/places.js, and the file to the list in sw.js.

Data: Overture Maps (overturemaps.org), mostly from OpenStreetMap.
"""
import gzip, json, math, os, re, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
from html import escape

import mapbox_vector_tile
from pmtiles.reader import Reader
from shapely import affinity
from shapely.geometry import LineString, box, shape
from shapely.ops import linemerge, unary_union

BUCKET = 'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/'
PLACES = {
    'paris': (48.8738, 2.295), 'new-york': (40.758, -73.9855),
    'london': (51.5101, -0.134), 'tokyo': (35.6595, 139.7005),
    'barcelona': (41.3809, 2.173), 'san-francisco': (37.8021, -122.4187),
    'amsterdam': (52.3731, 4.8926), 'sydney': (-33.861, 151.2108),
    'rio': (-22.9711, -43.1823), 'cape-town': (-33.9221, 18.4182),
    'rome': (41.8902, 12.4922), 'istanbul': (41.034, 28.978),
}
WIDTH_M, HEIGHT_M = 900, 1300
SCALE = 2  # drawing units per metre

LAND, BUILDING, BUILDING_EDGE = '#eef0f3', '#dde1e8', '#cfd5de'
GREEN, WATER, SAND, PAVED, EDGE = '#c5e8b7', '#a5d5f5', '#f7e6b5', '#f8f9fb', '#cdd3dc'
# class: (width in metres, colour, order)
ROADS = {
    'motorway': (17, '#ffd76a', 5), 'trunk': (16, '#ffd76a', 5), 'primary': (15, '#ffe08a', 4),
    'secondary': (12, '#ffedb8', 3), 'tertiary': (10, '#ffffff', 2),
    'residential': (7.5, '#ffffff', 1), 'unclassified': (7.5, '#ffffff', 1),
    'living_street': (6.5, '#ffffff', 1), 'pedestrian': (6.5, '#ffffff', 1), 'service': (3.5, '#ffffff', 0),
}
GREEN_USE = {'park', 'garden', 'grass', 'forest', 'wood', 'cemetery', 'golf_course', 'recreation_ground', 'pitch', 'village_green', 'scrub', 'meadow'}


def latest_release():
    xml = urllib.request.urlopen(BUCKET + '?list-type=2&delimiter=/&prefix=tiles/', timeout=30).read().decode()
    return sorted(re.findall(r'<Prefix>(tiles/\d[^<]+)</Prefix>', xml))[-1]


def open_theme(release, theme):
    def get(offset, length):
        request = urllib.request.Request(
            f'{BUCKET}{release}{theme}.pmtiles', headers={'Range': f'bytes={offset}-{offset + length - 1}'})
        return urllib.request.urlopen(request, timeout=60).read()
    return Reader(get)


def to_tile(lat, lng, z):
    n = 2 ** z
    return (lng + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n


def features(reader, lat, lng, layers):
    """Yields (layer, properties, geometry) in drawing units, y downwards."""
    z = reader.header()['max_zoom']
    cx, cy = to_tile(lat, lng, z)
    unit = 40075016.7 * math.cos(math.radians(lat)) / 2 ** z * SCALE  # one tile
    half_w, half_h = WIDTH_M * SCALE / 2, HEIGHT_M * SCALE / 2
    for tx in range(int(cx - half_w / unit), int(cx + half_w / unit) + 1):
        for ty in range(int(cy - half_h / unit), int(cy + half_h / unit) + 1):
            data = reader.get(z, tx, ty)
            if not data:
                continue
            if data[:2] == b'\x1f\x8b':
                data = gzip.decompress(data)
            for name, layer in mapbox_vector_tile.decode(data, default_options={'y_coord_down': True}).items():
                if name not in layers:
                    continue
                k = unit / layer['extent']
                matrix = [k, 0, 0, k, (tx - cx) * unit + half_w, (ty - cy) * unit + half_h]
                for f in layer['features']:
                    if f['geometry']['type'] == 'Point':
                        continue
                    geometry = affinity.affine_transform(shape(f['geometry']), matrix)
                    yield name, f['properties'], geometry


def parts(geometry, kind):
    if geometry.is_empty:
        return []
    if geometry.geom_type == kind:
        return [geometry]
    return [p for g in getattr(geometry, 'geoms', []) for p in parts(g, kind)]


def join(lines):
    """Joins touching pieces of road into long lines."""
    merged = unary_union(lines)
    return linemerge(merged) if merged.geom_type == 'MultiLineString' else merged


def line_path(coords, close=False):
    points = [(round(x), round(y)) for x, y in coords]
    out, last = [f'M{points[0][0]} {points[0][1]}l'], points[0]
    steps = []
    for p in points[1:-1] if close else points[1:]:
        if p != last:
            steps.append(f'{p[0] - last[0]} {p[1] - last[1]}')
            last = p
    if not steps:
        return ''
    return out[0] + ' '.join(steps).replace(' -', '-') + ('z' if close else '')


def area_path(shapes, frame, simplify=1.5, smallest=60):
    if not shapes:
        return ''
    merged = unary_union([s.buffer(0.5, join_style=2) for s in shapes]).intersection(frame).simplify(simplify)
    out = []
    for polygon in parts(merged, 'Polygon'):
        if polygon.area >= smallest:
            out.append(line_path(polygon.exterior.coords, True))
            out += [line_path(r.coords, True) for r in polygon.interiors if r.length > 30]
    return ''.join(out)


def road_name(properties):
    names = properties.get('names')
    if isinstance(names, str):
        try:
            names = json.loads(names)
        except ValueError:
            return None
    return (names or {}).get('primary') or properties.get('@name')


def labels(named, frame):
    """One name per street, on its longest stretch, without overlaps."""
    out, taken = [], []
    order = sorted(named.items(), key=lambda kv: (-max(o for o, _ in kv[1]), -sum(l.length for _, l in kv[1])))
    for name, items in order:
        merged = join([line for _, line in items])
        line = max(parts(merged.intersection(frame.buffer(-20)), 'LineString'), key=lambda l: l.length, default=None)
        size = 25 if max(o for o, _ in items) >= 3 else 20
        letters = sum(1 if ord(c) > 0x2E80 else 0.56 for c in name)
        need = letters * size + 24
        if line is None or line.length < need:
            continue
        line = line.simplify(5)
        middle = line.length / 2
        piece = [line.interpolate(middle + need * (i / 6 - 0.5)) for i in range(7)]
        # Skip bendy bits: the letters would bunch up.
        if piece[0].distance(piece[-1]) < need * 0.96:
            continue
        flat = LineString(piece)
        zone = flat.buffer(size * 0.9)
        if any(zone.intersects(t) for t in taken):
            continue
        taken.append(zone)
        coords = list(flat.coords)
        if coords[-1][0] < coords[0][0]:
            coords.reverse()
        a, b = coords[0], coords[-1]
        angle = math.degrees(math.atan2(b[1] - a[1], b[0] - a[0]))
        x, y = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        out.append(f'<text transform="translate({x:.0f} {y:.0f})rotate({angle:.1f})" dy=".35em" font-size="{size}">{escape(name)}</text>')
        if len(out) >= 34:
            break
    return ''.join(out)


def draw(key, readers):
    lat, lng = PLACES[key]
    w, h = WIDTH_M * SCALE, HEIGHT_M * SCALE
    frame = box(-30, -30, w + 30, h + 30)
    green, water, sand, paved, buildings, rails = [], [], [], [], [], []
    roads, footpaths, named = {}, [], {}

    for layer, p, g in features(readers['base'], lat, lng, {'land', 'land_use', 'water'}):
        if not g.intersects(frame) or not parts(g, 'Polygon') or (p.get('level') or 0) < 0:
            continue
        g = g.buffer(0)
        kind = p.get('class')
        if layer == 'water':
            water.append(g)
        elif kind in GREEN_USE:
            green.append(g)
        elif kind in ('beach', 'sand'):
            sand.append(g)
        elif kind in ('pedestrian', 'plaza'):
            paved.append(g)

    for _, p, g in features(readers['buildings'], lat, lng, {'building'}):
        if g.intersects(frame) and not p.get('is_underground'):
            buildings.append(g.buffer(0))

    for _, p, g in features(readers['transportation'], lat, lng, {'segment'}):
        if not g.intersects(frame) or 'is_tunnel' in str(p.get('road_flags')) + str(p.get('rail_flags')):
            continue
        kind, lines = p.get('class'), parts(g.intersection(frame), 'LineString')
        if p.get('subtype') == 'rail' and kind != 'subway':
            rails += lines
        elif kind in ROADS:
            roads.setdefault(kind, []).extend(lines)
            name = road_name(p)
            if name and kind != 'service':
                named.setdefault(name, []).extend((ROADS[kind][2], l) for l in lines)
        elif kind in ('footway', 'path', 'steps', 'cycleway'):
            footpaths += lines

    def strokes(lines, simplify=1.2):
        merged = join(lines) if lines else None
        found = parts(merged, 'LineString') if merged is not None else []
        return ''.join(line_path(l.simplify(simplify).coords) for l in found if l.length > 4)

    # Footpaths are only drawn in parks; in streets they are clutter.
    parks = unary_union(green) if green else None
    footpaths = [q for l in footpaths for q in parts(l.intersection(parks), 'LineString')] if parks else []

    order = sorted(roads, key=lambda k: ROADS[k][2])
    drawn = {k: strokes(roads[k]) for k in order}
    svg = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" preserveAspectRatio="xMidYMid slice">',
        f'<path fill="{LAND}" d="M0 0h{w}v{h}H0z"/>',
        f'<g fill-rule="evenodd"><path fill="{SAND}" d="{area_path(sand, frame)}"/>',
        f'<path fill="{GREEN}" d="{area_path(green, frame)}"/>',
        f'<path fill="{WATER}" d="{area_path(water, frame)}"/>',
        f'<path fill="{PAVED}" d="{area_path(paved, frame)}"/></g>',
        '<g fill="none" stroke-linecap="round" stroke-linejoin="round">',
        f'<path stroke="#fff" stroke-width="3" d="{strokes(footpaths, 2.5)}"/>',
        f'<path stroke="#b9c0cb" stroke-width="4" d="{strokes(rails)}"/></g>',
        f'<path fill="{BUILDING}" stroke="{BUILDING_EDGE}" stroke-width="1.5" fill-rule="evenodd" d="{area_path(buildings, frame)}"/>',
        '<g fill="none" stroke-linecap="round" stroke-linejoin="round">',
        *(f'<path stroke="{EDGE}" stroke-width="{ROADS[k][0] * SCALE + 3:g}" d="{drawn[k]}"/>' for k in order),
        *(f'<path stroke="{ROADS[k][1]}" stroke-width="{ROADS[k][0] * SCALE:g}" d="{drawn[k]}"/>' for k in order),
        '</g><g font-family="system-ui,-apple-system,Roboto,sans-serif" font-weight="600" fill="#4a5361" '
        'stroke="#fff" stroke-width="5" stroke-linejoin="round" paint-order="stroke" text-anchor="middle">',
        labels(named, frame), '</g></svg>\n',
    ]
    path = os.path.join(os.path.dirname(__file__), '..', 'places', f'{key}.svg')
    with open(path, 'w') as f:
        f.write(''.join(svg))
    return f'{key}: {os.path.getsize(path) // 1024} KB, {len(named)} named streets, {len(buildings)} buildings'


def main():
    release = latest_release()
    readers = {t: open_theme(release, t) for t in ('base', 'buildings', 'transportation')}
    with ThreadPoolExecutor(6) as pool:
        for line in pool.map(lambda k: draw(k, readers), sys.argv[1:] or PLACES):
            print(line, flush=True)


if __name__ == '__main__':
    main()
