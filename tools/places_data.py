"""Step 1 of making the 3D pictures in places/: fetch open map data.

    pip install pmtiles mapbox-vector-tile shapely
    python3 tools/places_data.py OUT_FOLDER [place ...]

Writes one JSON file per place, in metres, turned so the camera looks "up".
Data: Overture Maps (overturemaps.org), mostly from OpenStreetMap.
"""
import gzip, json, math, os, re, sys, urllib.request, zlib

import mapbox_vector_tile
from pmtiles.reader import Reader
from shapely import affinity
from shapely.geometry import LineString, Point, box, shape
from shapely.ops import linemerge, unary_union

BUCKET = 'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/'
# lat, lng, look: compass direction the camera faces, width: metres across,
# floor: usual building height, clear: metres around the centre to leave empty
# for a hand-made model in render_places.html
PLACES = {
    'paris': dict(at=(48.85826, 2.2945), look=315, width=500, floor=21, clear=88),
    'new-york': dict(at=(40.74844, -73.98566), look=20, width=560, floor=45, clear=0),
    'london': dict(at=(51.50072, -0.12463), look=290, width=330, floor=20, clear=11),
    'tokyo': dict(at=(35.65858, 139.74543), look=330, width=500, floor=16, clear=62),
    'barcelona': dict(at=(41.40363, 2.17436), look=340, width=390, floor=21, clear=0),
    'san-francisco': dict(at=(37.79517, -122.40279), look=350, width=440, floor=14, clear=34),
    'amsterdam': dict(at=(52.37312, 4.89133), look=290, width=330, floor=15, clear=0),
    'sydney': dict(at=(-33.85720, 151.21515), look=290, width=350, floor=25, clear=120),
    'rio': dict(at=(-22.91213, -43.23017), look=20, width=560, floor=12, clear=165),
    'giza': dict(at=(29.97605, 31.13075), look=15, width=800, floor=6, clear=0),
    'rome': dict(at=(41.89021, 12.49223), look=320, width=400, floor=17, clear=100),
    'istanbul': dict(at=(41.00850, 28.98000), look=340, width=400, floor=9, clear=0),
}
ROADS = {'motorway': 16, 'trunk': 15, 'primary': 14, 'secondary': 12, 'tertiary': 10,
         'residential': 7.5, 'unclassified': 7.5, 'living_street': 6, 'pedestrian': 6, 'service': 3.5}
GREEN = {'park', 'garden', 'grass', 'forest', 'wood', 'cemetery', 'golf_course',
         'recreation_ground', 'pitch', 'village_green', 'scrub', 'meadow'}


def get_url(url, headers={}):
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60).read()


def open_theme(release, theme):
    url = f'{BUCKET}{release}{theme}.pmtiles'
    return Reader(lambda o, n: get_url(url, {'Range': f'bytes={o}-{o + n - 1}'}))


def features(reader, place, frame, layers):
    lat, lng = place['at']
    z = reader.header()['max_zoom']
    n = 2 ** z
    cx = (lng + 180) / 360 * n
    cy = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    unit = 40075016.7 * math.cos(math.radians(lat)) / n
    reach = max(abs(v) for v in frame.bounds) * 1.3
    a = math.radians(place['look'])
    for tx in range(int(cx - reach / unit), int(cx + reach / unit) + 1):
        for ty in range(int(cy - reach / unit), int(cy + reach / unit) + 1):
            data = reader.get(z, tx, ty)
            if not data:
                continue
            if data[:2] == b'\x1f\x8b':
                data = gzip.decompress(data)
            for name, layer in mapbox_vector_tile.decode(data, default_options={'y_coord_down': True}).items():
                if name not in layers:
                    continue
                k = unit / layer['extent']
                ox, oy = (tx - cx) * unit, -(ty - cy) * unit
                # east/north metres, then turned so "look" points up the picture
                c, s = math.cos(a), math.sin(a)
                m = [c * k, s * k, s * k, -c * k, c * ox - s * oy, s * ox + c * oy]
                for f in layer['features']:
                    if f['geometry']['type'] == 'Point' and f['properties'].get('class') != 'tree':
                        continue
                    g = affinity.affine_transform(shape(f['geometry']), m)
                    if g.intersects(frame):
                        yield name, f['properties'], g


def parts(g, kind):
    if g.is_empty:
        return []
    if g.geom_type == kind:
        return [g]
    return [p for x in getattr(g, 'geoms', []) for p in parts(x, kind)]


def ring(coords):
    return [[round(x, 1), round(y, 1)] for x, y in coords[:-1]]


def areas(shapes, frame, simplify=0.4):
    if not shapes:
        return []
    g = unary_union([s.buffer(0.3, join_style=2) for s in shapes]).intersection(frame).simplify(simplify)
    return [[ring(p.exterior.coords)] + [ring(r.coords) for r in p.interiors] for p in parts(g, 'Polygon') if p.area > 6]


def join(lines):
    g = unary_union(lines)
    return linemerge(g) if g.geom_type == 'MultiLineString' else g


def street_name(p):
    names = p.get('names')
    if isinstance(names, str):
        try:
            names = json.loads(names)
        except ValueError:
            names = None
    return (names or {}).get('primary') or p.get('@name')


def labels(named, frame):
    out, taken = [], []
    for name, items in sorted(named.items(), key=lambda kv: -max(w for w, _ in kv[1])):
        width = max(w for w, _ in items)
        size = 9 if width >= 12 else 7
        need = sum(1 if ord(c) > 0x2E80 else 0.56 for c in name) * size + 8
        for line in sorted(parts(join([l for _, l in items]).intersection(frame), 'LineString'), key=lambda l: -l.length)[:3]:
            for where in (0.3, 0.7) if line.length > 4 * need else (0.5,):
                mid = line.length * where
                a, b = line.interpolate(mid - need / 2), line.interpolate(mid + need / 2)
                if a.distance(b) < need * 0.96:
                    continue
                zone = LineString([a, b]).buffer(size)
                if any(zone.intersects(t) for t in taken):
                    continue
                taken.append(zone)
                if b.x < a.x:
                    a, b = b, a
                out.append([name, round((a.x + b.x) / 2, 1), round((a.y + b.y) / 2, 1),
                            round(math.atan2(b.y - a.y, b.x - a.x), 3), size])
    return out


def height_of(p, area, place, key):
    if p.get('height'):
        return p['height']
    if p.get('num_floors'):
        return p['num_floors'] * 3.4
    vary = 0.8 + (zlib.crc32(key.encode()) % 100) / 250
    return place['floor'] * vary * (0.45 if area < 60 else 1)


def export(key, readers, folder):
    place = PLACES[key]
    w = place['width']
    frame = box(-0.75 * w, -2.5 * w, 0.75 * w, 1.5 * w)
    hole = Point(0, 0).buffer(place['clear']) if place['clear'] else None
    green, water, sand, paved, trees = [], [], [], [], []
    for layer, p, g in features(readers['base'], place, frame, {'land', 'land_use', 'water'}):
        kind = p.get('class')
        if g.geom_type == 'Point':
            if kind == 'tree':
                trees.append([round(g.x, 1), round(g.y, 1)])
            continue
        if not parts(g, 'Polygon') or (p.get('level') or 0) < 0:
            continue
        g = g.buffer(0)
        if layer == 'water':
            water.append(g)
        elif kind in GREEN:
            green.append(g)
        elif kind in ('beach', 'sand'):
            sand.append(g)
        elif kind in ('pedestrian', 'plaza'):
            paved.append(g)

    whole, pieces = {}, {}
    for layer, p, g in features(readers['buildings'], place, frame, {'building', 'building_part'}):
        if p.get('is_underground') or not parts(g, 'Polygon'):
            continue
        store = whole if layer == 'building' else pieces
        old = store.get(p['id'])
        store[p['id']] = (p, g.buffer(0) if old is None else unary_union([old[1], g.buffer(0)]))
    split = {p.get('building_id') for p, _ in pieces.values()}
    buildings = []
    for key2, (p, g) in list(whole.items()) + list(pieces.items()):
        if key2 in split or (hole and hole.contains(g.centroid)):
            continue
        for poly in parts(g.simplify(0.25), 'Polygon'):
            if poly.area < 1.5:
                continue
            h = height_of(p, poly.area, place, key2)
            low = p.get('min_height') or (p.get('min_floor') or 0) * 3.4
            if h <= low:
                continue
            b = dict(r=[ring(poly.exterior.coords)] + [ring(r.coords) for r in poly.interiors if r.length > 6],
                     h=round(h, 1), part=key2 in pieces, near=round(poly.centroid.distance(Point(0, 0))),
                     n=zlib.crc32(key2.encode()) % 1000)
            if low:
                b['low'] = round(low, 1)
            if p.get('roof_shape') not in (None, 'flat', 'skillion'):
                b['roof'] = p['roof_shape']
                if p.get('roof_height'):
                    b['rh'] = round(p['roof_height'], 1)
            for a, c in (('facade_color', 'c'), ('roof_color', 'rc')):
                if p.get(a):
                    b[c] = p[a]
            buildings.append(b)

    roads, named, paths, rails = {}, {}, [], []
    for _, p, g in features(readers['transportation'], place, frame, {'segment'}):
        lines, kind = parts(g.intersection(frame), 'LineString'), p.get('class')
        if 'is_tunnel' in str(p.get('road_flags')) + str(p.get('rail_flags')):
            continue
        if p.get('subtype') == 'rail':
            rails += lines if kind != 'subway' else []
        elif kind in ROADS:
            roads.setdefault(ROADS[kind], []).extend(lines)
            if street_name(p) and kind != 'service':
                named.setdefault(street_name(p), []).extend((ROADS[kind], l) for l in lines)
        elif kind in ('footway', 'path', 'cycleway'):
            paths += lines
    lines_out = lambda ls: [[[round(x, 1), round(y, 1)] for x, y in l.simplify(0.4).coords]
                            for l in (parts(join(ls), 'LineString') if ls else []) if l.length > 3]

    if water:
        sea = unary_union(water)
        trees = [t for t in trees if not sea.contains(Point(t))]
    data = dict(name=key, width=w, frame=frame.bounds, look=place['look'],
                green=areas(green, frame), water=areas(water, frame), sand=areas(sand, frame), paved=areas(paved, frame),
                buildings=buildings, trees=trees, rails=lines_out(rails), paths=lines_out(paths),
                roads=[[k, lines_out(v)] for k, v in sorted(roads.items())], labels=labels(named, frame))
    path = os.path.join(folder, key + '.json')
    with open(path, 'w') as f:
        json.dump(data, f, separators=(',', ':'))
    print(f'{key}: {os.path.getsize(path) // 1024} KB, {len(buildings)} buildings, {len(trees)} trees', flush=True)


if __name__ == '__main__':
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    xml = get_url(BUCKET + '?list-type=2&delimiter=/&prefix=tiles/').decode()
    newest = sorted(re.findall(r'<Prefix>(tiles/\d[^<]+)</Prefix>', xml))[-1]
    themes = {t: open_theme(newest, t) for t in ('base', 'buildings', 'transportation')}
    for name in sys.argv[2:] or PLACES:
        export(name, themes, out)
