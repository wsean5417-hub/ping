import * as THREE from 'three';
import { LANDMARKS } from './landmarks.js';

const query = new URLSearchParams(location.search);
const WIDTH = Math.round(1290 * query.get('scale'));
const HEIGHT = Math.round(2560 * query.get('scale'));
const SMOOTH = 2; // draw bigger, then shrink, for clean edges
const TILT = 42; // degrees above the ground the camera looks from
const FLOOR = 3.4;

// Warm evening colours: peach walls, teal water, mauve roads.
const BASE = {
  land: '#f3dcc3', water: '#35b7c4', waterDeep: '#1f96ad', green: '#8ecb6b', sand: '#f8dfa3', paved: '#fbeedd',
  road: '#8f8aa6', kerb: '#fff6ea', line: '#ffd98a', path: '#fdf3e2', rail: '#a58f8f',
  walls: ['#f8dcc0', '#f3c9ab', '#f5e6cf', '#eebfa6', '#fbeeda', '#ead2c4', '#e6d9d6'],
  roofs: ['#e9b594', '#dfa384', '#f1cdb0', '#d8a596', '#efd9c0'],
  tree: ['#5fae52', '#74bd5c', '#4c9a50'], pitched: false,
  hero: '#e9bd7c', heroRoof: '#5f7f8c', heroNear: 0, baseAt: 0.36,
};
const CITY = {
  paris: { roofs: ['#8b9bb0', '#7f8fa6', '#9aa8b9', '#a9b2bf'], baseAt: 0.34 },
  'new-york': { walls: ['#e8b79b', '#d99f86', '#f0d3b8', '#c98f7c', '#cfd6de', '#e6c9b4', '#b9c8d6'], roofs: ['#d9b9a5', '#c7a797', '#bfc3cb', '#e3cdb9'], hero: '#f0d9b5', heroRoof: '#dfe6ea', heroNear: 45, baseAt: 0.385 },
  london: { walls: ['#e8c39f', '#d9a785', '#f0dcc0', '#e3cfbd', '#c98f74'], roofs: ['#8d8797', '#7b7f90', '#a39aa3', '#b98a78'], hero: '#f6cb80', heroRoof: '#7d929b', heroNear: 265, baseAt: 0.36 },
  tokyo: { walls: ['#f3ece4', '#dfe3ea', '#f5d9c6', '#e9c9bb', '#cbd5e0'], roofs: ['#d7d3d6', '#c3c7d1', '#e7d6cb', '#b9c5cf'], baseAt: 0.34 },
  barcelona: { roofs: ['#d98f69', '#e2a27b', '#cf8260', '#e9b893'], hero: '#f7d49c', heroRoof: '#d99a5e', heroNear: 75, baseAt: 0.36 },
  'san-francisco': { walls: ['#f6d6cd', '#f4e4c8', '#d6e4e0', '#f0c5b0', '#e2d5e6', '#fbeedd'], hero: '#fbf3e6', heroRoof: '#fffaf0', heroNear: 24, baseAt: 0.34 },
  amsterdam: { walls: ['#b8694f', '#c97f5f', '#a65a48', '#e2b48f', '#d79a78', '#8f5146'], roofs: ['#c4694a', '#a95643', '#7d6f7d', '#d17f5b'], pitched: true, hero: '#ecc68f', heroRoof: '#6f8b93', heroNear: 48, baseAt: 0.31 },
  sydney: { walls: ['#f0dcc8', '#d9dee6', '#e8c8b2', '#c9d5df'], baseAt: 0.33 },
  rio: { walls: ['#fbe3c8', '#f7c8a8', '#fdf0dc', '#f3b79a', '#d8e6dd'], roofs: ['#dc8659', '#e79a6c', '#cd7650', '#f0c39b'], pitched: true, baseAt: 0.33 },
  giza: { land: '#f0cf97', walls: ['#e6bd8a', '#d9a873', '#efcf9f'], roofs: ['#edcc9b', '#dfb684'], hero: '#f2c277', heroRoof: '#f2c277', heroNear: 0, baseAt: 0.3 },
  rome: { walls: ['#f0b98a', '#eaa678', '#f7d3a6', '#e79a75', '#f9e2c0'], roofs: ['#cf7350', '#dc8660', '#c2684a', '#e39a72'], pitched: true, baseAt: 0.32 },
  istanbul: { walls: ['#f5d3b0', '#eeb996', '#f9e6cb', '#e3a98c'], roofs: ['#cf6f4d', '#de8560', '#c4654a', '#e59c76'], pitched: true, hero: '#ecaa86', heroRoof: '#7f9fae', heroNear: 95, baseAt: 0.33 },
};

const name = query.get('place');
const data = await (await fetch(`/${name}.json`)).json();
const style = { ...BASE, ...CITY[name] };
const [minX, minY, maxX, maxY] = data.frame;
const pick = (list, n) => list[n % list.length];

// Map metres (x right, y away) become x, -z here. Up is y.
const scene = new THREE.Scene();

// ---------- Ground, painted as one big picture ----------
function ground() {
  const w = maxX - minX, h = maxY - minY;
  const k = Math.min(7000 / h, 5000 / w);
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d');
  g.setTransform(k, 0, 0, -k, -minX * k, maxY * k);
  g.lineCap = g.lineJoin = 'round';
  const area = (list, colour) => {
    g.fillStyle = colour;
    for (const rings of list) {
      g.beginPath();
      for (const r of rings) { r.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); }
      g.fill('evenodd');
    }
  };
  const lines = (list, colour, width, dash = []) => {
    g.strokeStyle = colour; g.lineWidth = width; g.setLineDash(dash);
    for (const l of list) { g.beginPath(); l.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); }
    g.setLineDash([]);
  };
  g.fillStyle = style.land; g.fillRect(minX, minY, w, h);
  area(data.sand, style.sand);
  area(data.green, style.green);
  // Water, with a pale shoreline and soft ripples.
  area(data.water, style.water);
  g.save();
  g.beginPath();
  for (const rings of data.water) for (const r of rings) { r.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); }
  g.clip('evenodd');
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.strokeStyle = '#ffffff55'; g.lineWidth = 0.9;
  for (let i = 0; i < (w * h) / 420; i++) {
    const x = minX + random() * w, y = minY + random() * h, l = 4 + random() * 9;
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + l / 2, y + 1.6, x + l, y); g.stroke();
  }
  for (const rings of data.water) for (const r of rings) {
    g.beginPath(); r.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath();
    g.strokeStyle = '#d9f6f2aa'; g.lineWidth = 7; g.stroke();
  }
  g.restore();
  area(data.paved, style.paved);
  lines(data.paths, style.path, 1.8);
  lines(data.rails, style.rail, 3); lines(data.rails, '#fff3e4', 1.2, [1.5, 3]);
  for (const [width, list] of data.roads) lines(list, style.kerb, width + 3);
  for (const [width, list] of data.roads) lines(list, width > 5 ? style.road : '#b9b2c4', width);
  for (const [width, list] of data.roads) if (width >= 10) lines(list, style.line, 0.6, [4, 5]);
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.strokeStyle = '#5d5878'; g.lineWidth = 1.6;
  for (const [text, x, y, angle, size] of data.labels) {
    g.save(); g.translate(x, y); g.rotate(angle); g.scale(1, -1);
    g.font = `700 ${size}px Inter, "Noto Sans CJK JP", sans-serif`;
    g.strokeText(text, 0, 0); g.fillText(text, 0, 0); g.restore();
  }
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 8;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshLambertMaterial({ map: texture }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set((minX + maxX) / 2, 0, -(minY + maxY) / 2);
  mesh.receiveShadow = true;
  scene.add(mesh);
}

// ---------- Buildings ----------
/** Collects coloured triangles so thousands of buildings are one object. */
class Shape {
  constructor() { this.p = []; this.c = []; this.uv = []; this.lines = []; }
  tri(a, b, c, colour, ua = [0, 0], ub = [0, 0], uc = [0, 0]) {
    this.p.push(...a, ...b, ...c); this.uv.push(...ua, ...ub, ...uc);
    for (let i = 0; i < 3; i++) this.c.push(colour.r, colour.g, colour.b);
  }
  quad(a, b, c, d, colour, uv) {
    const [ua, ub, uc, ud] = uv || [[0, 0], [0, 0], [0, 0], [0, 0]];
    this.tri(a, b, c, colour, ua, ub, uc); this.tri(a, c, d, colour, ua, uc, ud);
  }
  line(a, b) { this.lines.push(...a, ...b); }
  add(material, lineMaterial) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, material);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    const l = new THREE.BufferGeometry();
    l.setAttribute('position', new THREE.Float32BufferAttribute(this.lines, 3));
    scene.add(new THREE.LineSegments(l, lineMaterial));
  }
}

/** One window, repeated over a wall. */
function windows(kind) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 128, 128);
  if (kind === 'hero') { // tall arched windows with stone ribs
    g.fillStyle = '#00000018'; g.fillRect(0, 0, 10, 128); g.fillRect(0, 116, 128, 12);
    g.fillStyle = '#6b6f86';
    g.beginPath(); g.moveTo(40, 104); g.lineTo(40, 48); g.arc(67, 48, 27, Math.PI, 0); g.lineTo(94, 104); g.fill();
    g.fillStyle = '#ffffff55'; g.fillRect(64, 22, 6, 82);
  } else {
    g.fillStyle = '#0000000f'; g.fillRect(0, 118, 128, 10);
    g.fillStyle = '#7d86a3'; g.fillRect(34, 26, 60, 70);
    g.fillStyle = '#b9d3df'; g.fillRect(34, 26, 60, 22);
    g.fillStyle = '#ffffffcc'; g.fillRect(28, 96, 72, 7);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  t.generateMipmaps = true;
  return t;
}

const at = (x, y, up) => [x, up, -y];
const signedArea = (r) => r.reduce((s, [x, y], i) => { const [u, v] = r[(i + 1) % r.length]; return s + x * v - u * y; }, 0) / 2;

/** Longest direction and half sizes of a footprint, for ridged roofs. */
function longAxis(r) {
  let best = null;
  r.forEach(([x, y], i) => {
    const [u, v] = r[(i + 1) % r.length];
    const l = Math.hypot(u - x, v - y);
    if (l < 0.5) return;
    const d = [(u - x) / l, (v - y) / l];
    const along = r.map((p) => p[0] * d[0] + p[1] * d[1]), across = r.map((p) => -p[0] * d[1] + p[1] * d[0]);
    const a = [Math.min(...along), Math.max(...along)], b = [Math.min(...across), Math.max(...across)];
    const size = (a[1] - a[0]) * (b[1] - b[0]);
    if (!best || size < best.size) best = { size, d, a, b };
  });
  const { d, a, b } = best;
  const mid = [(a[0] + a[1]) / 2, (b[0] + b[1]) / 2];
  const world = (s, t) => [s * d[0] - t * d[1], s * d[1] + t * d[0]];
  const la = (a[1] - a[0]) / 2, lb = (b[1] - b[0]) / 2;
  return la >= lb ? { mid, world, long: la, short: lb, flip: false } : { mid, world, long: lb, short: la, flip: true };
}

function roofOn(shape, r, base, kind, rise, colour) {
  const cx = r.reduce((s, p) => s + p[0], 0) / r.length, cy = r.reduce((s, p) => s + p[1], 0) / r.length;
  const n = r.length;
  if (['dome', 'onion', 'round', 'spherical'].includes(kind)) {
    const steps = 9;
    for (let s = 0; s < steps; s++) {
      const [a, b] = [s / steps, (s + 1) / steps].map((t) => t * Math.PI / 2);
      for (let i = 0; i < n; i++) {
        const p = r[i], q = r[(i + 1) % n];
        const m = (v, t) => at(cx + (v[0] - cx) * Math.cos(t), cy + (v[1] - cy) * Math.cos(t), base + rise * Math.sin(t));
        shape.quad(m(p, a), m(q, a), m(q, b), m(p, b), colour);
        if (n <= 16) shape.line(m(p, a), m(p, b));
      }
    }
    return;
  }
  if (['gabled', 'hipped', 'half-hipped', 'gambrel', 'mansard', 'saltbox', 'half_hipped'].includes(kind) && n <= 24) {
    const x = longAxis(r);
    const reach = kind === 'gabled' ? x.long : Math.max(0, x.long - x.short);
    const ridge = r.map((p) => {
      const c0 = x.world(...x.mid);
      const dir = x.flip ? x.world(0, 1) : x.world(1, 0);
      const s = Math.max(-reach, Math.min(reach, (p[0] - c0[0]) * dir[0] + (p[1] - c0[1]) * dir[1]));
      return [c0[0] + dir[0] * s, c0[1] + dir[1] * s];
    });
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      shape.quad(at(...r[i], base), at(...r[j], base), at(...ridge[j], base + rise), at(...ridge[i], base + rise), colour);
      shape.line(at(...ridge[i], base + rise), at(...ridge[j], base + rise));
    }
    return;
  }
  for (let i = 0; i < n; i++) { // pyramid, cone, spire
    shape.tri(at(...r[i], base), at(...r[(i + 1) % n], base), at(cx, cy, base + rise), colour);
    if (n <= 12) shape.line(at(...r[i], base), at(cx, cy, base + rise));
  }
}

function buildings() {
  const plain = new Shape(), plainRoof = new Shape(), hero = new Shape(), heroRoof = new Shape();
  for (const b of data.buildings) {
    const isHero = b.near < style.heroNear;
    const walls = isHero ? hero : plain, tops = isHero ? heroRoof : plainRoof;
    const wall = new THREE.Color(isHero ? style.hero : pick(style.walls, b.n));
    const top = new THREE.Color(isHero ? style.heroRoof : pick(style.roofs, b.n >> 3));
    wall.offsetHSL(0, 0, ((b.n % 13) - 6) / 400);
    const rings = b.r.map((r, i) => ((signedArea(r) > 0) === (i === 0) ? r : [...r].reverse()));
    const outer = rings[0], area = Math.abs(signedArea(outer)), low = b.low || 0;
    let { roof, rh } = b, height = b.h;
    if (!roof && style.pitched && !b.part && rings.length === 1 && outer.length <= 8 && area > 30 && area < 700 && height < 30) {
      roof = name === 'amsterdam' ? 'gabled' : 'hipped'; rh = Math.min(5, 1.5 + Math.sqrt(area) / 7); height += rh;
    }
    if (roof && rings.length > 1) roof = null;
    if (roof) rh = Math.min(rh || (['pyramidal', 'cone', 'dome', 'onion'].includes(roof) ? Math.sqrt(area) * 0.55 : 4), height - low);
    const eaves = roof ? height - rh : height;
    const [uw, uh] = isHero ? [3.4, 6.2] : [4.2, FLOOR];

    for (const r of rings) {
      let run = 0;
      for (let i = 0; i < r.length; i++) {
        const p = r[i], q = r[(i + 1) % r.length], o = r[(i + r.length - 1) % r.length];
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (eaves > low + 0.1) {
          // Whole windows only: round the count to fit each wall.
          const count = Math.round(l / uw), floors = Math.max(1, Math.round((eaves - low) / uh));
          const bare = count < 1;
          const u = bare ? [0.02, 0.05] : [0, count], v = bare ? [0.3, 0.31] : [0, floors];
          walls.quad(at(...p, low), at(...q, low), at(...q, eaves), at(...p, eaves), wall,
            [[u[0], v[0]], [u[1], v[0]], [u[1], v[1]], [u[0], v[1]]]);
          const turn = Math.abs(Math.atan2((p[0] - o[0]) * (q[1] - p[1]) - (p[1] - o[1]) * (q[0] - p[0]),
            (p[0] - o[0]) * (q[0] - p[0]) + (p[1] - o[1]) * (q[1] - p[1])));
          if (turn > 0.45) walls.line(at(...p, low), at(...p, eaves));
        }
        walls.line(at(...p, eaves), at(...q, eaves));
        run += l;
      }
    }
    if (roof) roofOn(tops, outer, eaves, roof, rh, top);
    else {
      const v = (r) => r.map(([x, y]) => new THREE.Vector2(x, y));
      const flat = rings.flat();
      for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(v(outer), rings.slice(1).map(v))) {
        const t = [flat[i], flat[j], flat[k]];
        if (signedArea(t) < 0) t.reverse();
        tops.tri(at(...t[0], eaves), at(...t[1], eaves), at(...t[2], eaves), top);
      }
      // Rooftop boxes make plain flat roofs look lived-in.
      if (!isHero && !b.part && area > 220 && height > 14) {
        const cx = outer.reduce((s, p) => s + p[0], 0) / outer.length, cy = outer.reduce((s, p) => s + p[1], 0) / outer.length;
        const inside = outer.reduce((hit, [x, y], i) => { const [u, w] = outer[(i + 1) % outer.length]; return (y > cy) !== (w > cy) && cx < ((u - x) * (cy - y)) / (w - y) + x ? !hit : hit; }, false);
        if (inside && rings.length === 1) {
          const s = 2 + (b.n % 3), up = 2.2 + (b.n % 2);
          const q = [[-s, -s * 0.7], [s, -s * 0.7], [s, s * 0.7], [-s, s * 0.7]].map(([x, y]) => [cx + x, cy + y]);
          q.forEach((p, i) => { const e = q[(i + 1) % 4]; tops.quad(at(...p, eaves), at(...e, eaves), at(...e, eaves + up), at(...p, eaves + up), wall); tops.line(at(...p, eaves + up), at(...e, eaves + up)); });
          tops.quad(...q.map((p) => at(...p, eaves + up)), top);
        }
      }
    }
  }
  const ink = new THREE.LineBasicMaterial({ color: '#5b3f55', transparent: true, opacity: 0.55 });
  const wallsOf = (kind) => new THREE.MeshLambertMaterial({ vertexColors: true, map: windows(kind), side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const smooth = () => new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  plain.add(wallsOf('plain'), ink); plainRoof.add(smooth(), ink);
  hero.add(wallsOf('hero'), ink); heroRoof.add(smooth(), ink);
}

// ---------- Trees ----------
function trees() {
  const inside = ([x, y], rings) => rings.reduce((hit, r) => r.reduce((h, [a, b], i) => { const [c, d] = r[(i + 1) % r.length]; return (b > y) !== (d > y) && x < ((c - a) * (y - b)) / (d - b) + a ? !h : h; }, hit), false);
  let seed = 11;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const list = [...data.trees];
  // Parks without mapped trees get a sprinkling.
  if (list.length < 900) for (const rings of data.green) {
    const xs = rings[0].map((p) => p[0]), ys = rings[0].map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    for (let i = 0; i < Math.min(500, ((x1 - x0) * (y1 - y0)) / 170); i++) {
      const p = [x0 + random() * (x1 - x0), y0 + random() * (y1 - y0)];
      if (inside(p, rings) && !data.water.some((w) => inside(p, w)) && Math.hypot(...p) > (LANDMARKS[name]?.keepClear || 0)) list.push(p);
    }
  }
  const crown = new THREE.IcosahedronGeometry(1, 1);
  const mesh = new THREE.InstancedMesh(crown, new THREE.MeshLambertMaterial({ flatShading: true }), list.length * 2);
  const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.35, 0.45, 4, 5), new THREE.MeshLambertMaterial({ color: '#8a5a48' }), list.length);
  const m = new THREE.Matrix4();
  list.forEach(([x, y], i) => {
    const s = 2.6 + random() * 1.7, up = 4.5 + random() * 2;
    const colour = new THREE.Color(pick(style.tree, Math.floor(random() * 99)));
    mesh.setMatrixAt(i * 2, m.makeScale(s, s * 0.95, s).setPosition(x, up, -y));
    mesh.setMatrixAt(i * 2 + 1, m.makeScale(s * 0.65, s * 0.65, s * 0.65).setPosition(x - s * 0.3, up + s * 0.75, -y + s * 0.2));
    mesh.setColorAt(i * 2, colour); mesh.setColorAt(i * 2 + 1, colour.clone().offsetHSL(0.01, 0, 0.06));
    trunk.setMatrixAt(i, m.makeTranslation(x, 2, -y));
  });
  mesh.castShadow = mesh.receiveShadow = trunk.castShadow = true;
  scene.add(mesh, trunk);
}

// ---------- Boats ----------
function boats() {
  const within = ([x, y], rings) => rings.reduce((hit, r) => r.reduce((h, [a, b], i) => { const [c, d] = r[(i + 1) % r.length]; return (b > y) !== (d > y) && x < ((c - a) * (y - b)) / (d - b) + a ? !h : h; }, hit), false);
  const afloat = (x, y) => [[0, 0], [16, 0], [-16, 0], [0, 16], [0, -16]].every(([a, b]) => data.water.some((w) => within([x + a, y + b], w)));
  let seed = 23;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const mat = (color) => new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide });
  const nearRoad = (x, y) => data.roads.some(([w, list]) => list.some((l) => l.some(([a, b], i) => {
    if (!i) return false;
    const [c, d] = l[i - 1], vx = c - a, vy = d - b, t = Math.max(0, Math.min(1, ((x - a) * vx + (y - b) * vy) / (vx * vx + vy * vy || 1)));
    return Math.hypot(a + vx * t - x, b + vy * t - y) < w / 2 + 20;
  })));
  const outlineOf = new THREE.Shape([[-3, -8], [3, -8], [3.2, 2], [0, 10], [-3.2, 2]].map((p) => new THREE.Vector2(...p)));
  const hull = new THREE.ExtrudeGeometry(outlineOf, { depth: 2.4, bevelEnabled: false });
  const triangle = (...p) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.computeVertexNormals(); return g; };
  const placed = [];
  for (let i = 0; i < 1500 && placed.length < 34; i++) {
    const x = minX + random() * (maxX - minX), y = minY + random() * (maxY - minY);
    if (placed.some(([a, b]) => Math.hypot(a - x, b - y) < 48) || !afloat(x, y) || nearRoad(x, y)) continue;
    placed.push([x, y]);
    const b = new THREE.Group(), body = new THREE.Mesh(hull, mat(pick(['#fffaf2', '#f0694a', '#fffaf2', '#ffd24a'], placed.length)));
    body.rotation.x = -Math.PI / 2; b.add(body);
    if (placed.length % 4) {
      b.add(new THREE.Mesh(triangle(0, 3, -7, 0, 21, -0.5, 0, 3, -0.5), mat('#ffffff')), new THREE.Mesh(triangle(0, 3, 0.3, 0, 19, 0.3, 0, 3, 7), mat(pick(['#ff8f6b', '#fff3df', '#5fc5c9'], placed.length))));
    } else {
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 8), mat('#5f86a0')), roof = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.7, 9), mat('#ffffff'));
      cabin.position.set(0, 3.8, 1); roof.position.set(0, 5.6, 1); b.add(cabin, roof);
    }
    const wake = new THREE.Mesh(triangle(0, 0.25, 6, -5, 0.25, 30, 5, 0.25, 30), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.3, side: THREE.DoubleSide }));
    b.add(wake); b.position.set(x, 0, -y); b.rotation.y = random() * 6.3;
    b.traverse((m) => { if (m.isMesh && m !== wake) m.castShadow = true; });
    scene.add(b);
  }
}

ground();
buildings();
trees();
boats();
LANDMARKS[name]?.build?.(scene, data);

// ---------- Light and camera ----------
scene.add(new THREE.HemisphereLight('#fff1f4', '#dcb3a4', 1.6));
const sun = new THREE.DirectionalLight('#ffe9cc', 2.25);
const viewH = (data.width * HEIGHT) / WIDTH;
const tilt = (TILT * Math.PI) / 180;
// The centre of the place sits this far down the picture.
const middle = new THREE.Vector3(0, 0, ((0.5 - style.baseAt) * viewH) / Math.sin(tilt));
sun.position.set(-520, 620, 330).add(middle); sun.target.position.copy(middle);
sun.castShadow = true;
const reach = viewH * 0.95;
Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 4000 });
sun.shadow.mapSize.set(8192, 8192); sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.5; sun.shadow.radius = 2;
scene.add(sun, sun.target);

const camera = new THREE.OrthographicCamera(-data.width / 2, data.width / 2, viewH / 2, -viewH / 2, 1, 6000);
camera.position.set(0, Math.sin(tilt) * 2500, Math.cos(tilt) * 2500).add(middle);
camera.lookAt(middle);

const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(WIDTH * SMOOTH, HEIGHT * SMOOTH);
renderer.setClearColor(style.land);
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.NoToneMapping;
renderer.render(scene, camera);

const final = document.createElement('canvas');
final.width = WIDTH; final.height = HEIGHT;
const g = final.getContext('2d');
g.imageSmoothingQuality = 'high';
g.filter = 'saturate(1.02) contrast(1.03)';
g.drawImage(renderer.domElement, 0, 0, WIDTH, HEIGHT);
g.filter = 'none';
// A touch of sunset at the top.
const haze = g.createLinearGradient(0, 0, 0, HEIGHT * 0.3);
haze.addColorStop(0, '#ff9e8a38'); haze.addColorStop(1, '#ff9e8a00');
g.fillStyle = haze; g.fillRect(0, 0, WIDTH, HEIGHT);
window.picture = final.toDataURL('image/webp', 0.8);
