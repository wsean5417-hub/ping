// Hand-made 3D models, for landmarks the open map data doesn't describe well.
// Units are metres. x is right, y is up, -z is away from the camera.
import * as THREE from 'three';

const flat = (color, more = {}) => new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, ...more });
const ready = (o) => { o.traverse?.((m) => { if (m.isMesh) m.castShadow = m.receiveShadow = true; }); return o; };
const ink = new THREE.LineBasicMaterial({ color: '#5b3f55', transparent: true, opacity: 0.5 });
const outline = (mesh, angle = 25, lines = ink) => { mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, angle), lines)); return mesh; };
const box = (w, h, d, colour, x = 0, y = 0, z = 0) => {
  const m = outline(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), flat(colour)));
  m.position.set(x, y + h / 2, z);
  return m;
};

/** A straight metal bar between two points. */
function bar(group, a, b, thick, colour) {
  const from = new THREE.Vector3(...a), to = new THREE.Vector3(...b);
  const m = new THREE.Mesh(new THREE.BoxGeometry(thick, from.distanceTo(to) + thick * 0.4, thick), flat(colour));
  m.position.copy(from).add(to).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
  group.add(m);
}

const between = (table, y) => {
  for (let i = 1; i < table.length; i++) {
    const [y0, v0] = table[i - 1], [y1, v1] = table[i];
    if (y <= y1) return v0 + ((v1 - v0) * (y - y0)) / (y1 - y0);
  }
  return table.at(-1)[1];
};

/** Four corner posts joined by criss-cross bars, around a moving centre. */
function lattice(group, levels, corner, thick, colour) {
  for (let i = 1; i < levels.length; i++) {
    const lower = corner(levels[i - 1]), upper = corner(levels[i]);
    const c = typeof colour === 'function' ? colour((levels[i] + levels[i - 1]) / 2) : colour;
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) % 4;
      bar(group, lower[k], upper[k], thick, c);
      bar(group, lower[k], upper[n], thick * 0.55, c);
      bar(group, lower[n], upper[k], thick * 0.55, c);
      bar(group, upper[k], upper[n], thick * 0.7, c);
    }
  }
}
const square = (cx, cz, r, y) => [[cx - r, y, cz - r], [cx + r, y, cz - r], [cx + r, y, cz + r], [cx - r, y, cz + r]];
const steps = (from, to, n) => Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);

function legTower({ outer, leg, joinAt, top, colour, thick, legSteps, topSteps }) {
  const g = new THREE.Group();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    lattice(g, steps(0, joinAt, legSteps), (y) => {
      const r = between(leg, y) / 2, c = between(outer, y) - r;
      return square(sx * c, sz * c, r, y);
    }, thick, colour);
  }
  lattice(g, steps(joinAt, top, topSteps), (y) => square(0, 0, between(outer, y), y), thick * 0.9, colour);
  return g;
}

function eiffel() {
  const colour = '#c98350', pale = '#e6b27a';
  const g = legTower({
    outer: [[0, 62], [30, 47], [57, 35], [90, 24.5], [116, 18.5], [150, 13], [200, 8.5], [276, 4.6], [300, 3]],
    leg: [[0, 23], [57, 13], [116, 8], [150, 9]],
    joinAt: 120, top: 276, colour, thick: 1.6, legSteps: 9, topSteps: 14,
  });
  // The great arches between the legs.
  for (const turn of [0, 1, 2, 3]) {
    const side = new THREE.Group();
    const arch = (t, r) => [Math.cos(t) * r, 8 + Math.sin(t) * (r + 2), 47];
    for (let i = 0; i < 16; i++) {
      const [a, b] = [i, i + 1].map((k) => 0.12 + (k / 16) * (Math.PI - 0.24));
      bar(side, arch(a, 37), arch(b, 37), 2, pale); bar(side, arch(a, 41), arch(b, 41), 1.4, colour);
      bar(side, arch(a, 37), arch(b, 41), 0.8, colour);
    }
    side.rotation.y = (turn * Math.PI) / 2;
    g.add(side);
  }
  for (const s of [-1, 1]) { // first floor: a gallery with an open middle
    g.add(box(78, 6, 14, pale, 0, 55, s * 32), box(14, 6, 50, pale, s * 32, 55, 0));
    g.add(box(82, 1.6, 17, colour, 0, 54, s * 32.5), box(17, 1.6, 50, colour, s * 32.5, 54, 0));
  }
  g.add(box(43, 6, 43, pale, 0, 113, 0), box(46, 1.4, 46, colour, 0, 112, 0));
  g.add(box(15, 5, 15, pale, 0, 274, 0), box(9, 9, 9, colour, 0, 279, 0));
  const dome = new THREE.Mesh(new THREE.SphereGeometry(4.6, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), flat(pale));
  dome.position.y = 288;
  g.add(dome);
  bar(g, [0, 290, 0], [0, 330, 0], 1.6, colour);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(box(29, 5, 29, '#e8cfae', sx * 50, 0, sz * 50));
  return g;
}

function tokyoTower() {
  const orange = '#f0512d', white = '#fff6ec';
  const band = (y) => (y < 145 ? orange : Math.floor((y - 145) / 27) % 2 ? orange : white);
  const g = legTower({
    outer: [[0, 45], [40, 31], [80, 21], [145, 11.5], [200, 7], [250, 4.2], [260, 3.4]],
    leg: [[0, 13], [80, 9], [145, 10]],
    joinAt: 90, top: 255, colour: band, thick: 1.9, legSteps: 7, topSteps: 15,
  });
  g.add(box(70, 19, 58, '#f4e8dc', 0, 0, 0), box(60, 1.5, 48, '#cfd6dd', 0, 19, 0));
  g.add(box(30, 6.5, 30, white, 0, 143, 0), box(31, 2.4, 31, '#5f86a0', 0, 145.4, 0), box(27, 6, 27, white, 0, 150, 0), box(28, 2.4, 28, '#5f86a0', 0, 152, 0));
  g.add(box(12, 8, 12, white, 0, 247, 0), box(13, 2.6, 13, '#5f86a0', 0, 249.5, 0));
  for (const [a, b, t, c] of [[255, 290, 3.4, orange], [290, 312, 2.4, white], [312, 333, 1.6, orange]]) bar(g, [0, a, 0], [0, b, 0], t, c);
  return g;
}

/** Sail: ribs fan out from two feet up to a ridge that rises to a point. */
function sail(length, height, width) {
  const g = new THREE.Group();
  const ridge = (u) => new THREE.Vector3(0, height * Math.sin((0.12 + 0.88 * u) * Math.PI / 2) ** 0.8, length * (0.62 - 1.05 * u ** 0.85));
  const nu = 18, nt = 12;
  for (const side of [-1, 1]) {
    const foot = new THREE.Vector3(side * width, 0, -length * 0.02);
    const points = [], index = [];
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nt; j++) {
      const t = j / nt, r = ridge(i / nu), p = foot.clone().lerp(r, t);
      const bulge = Math.sin(t * Math.PI) * 0.17;
      p.x += side * width * bulge * 1.5; p.y += height * bulge * 0.75;
      points.push(p.x, p.y, p.z);
      if (i < nu && j < nt) { const a = i * (nt + 1) + j, b = a + nt + 1; index.push(a, b, a + 1, b, b + 1, a + 1); }
    }
    const s = new THREE.BufferGeometry();
    s.setAttribute('position', new THREE.Float32BufferAttribute(points, 3)); s.setIndex(index); s.computeVertexNormals();
    g.add(new THREE.Mesh(s, flat('#fffaf0')));
    const ribs = [];
    for (let i = 0; i <= nu; i += 3) for (let j = 0; j < nt; j++) {
      const a = (i * (nt + 1) + j) * 3; ribs.push(...points.slice(a, a + 6));
    }
    for (let i = 0; i < nu; i++) { const a = (i * (nt + 1) + nt) * 3, b = a + (nt + 1) * 3; ribs.push(...points.slice(a, a + 3), ...points.slice(b, b + 3)); }
    const l = new THREE.BufferGeometry(); l.setAttribute('position', new THREE.Float32BufferAttribute(ribs, 3));
    g.add(new THREE.LineSegments(l, new THREE.LineBasicMaterial({ color: '#c99f7c', transparent: true, opacity: 0.75 })));
  }
  // Glass wall in the opening.
  const tip = ridge(0.9);
  const glass = new THREE.BufferGeometry();
  glass.setAttribute('position', new THREE.Float32BufferAttribute([-width * 0.95, 0, -length * 0.05, width * 0.95, 0, -length * 0.05, 0, tip.y * 0.93, tip.z * 0.55], 3));
  glass.computeVertexNormals();
  g.add(new THREE.Mesh(glass, flat('#8a5f63')));
  return g;
}

function opera(_, look) {
  const g = new THREE.Group();
  const base = new THREE.Shape([[-60, -98], [44, -98], [60, -60], [58, 60], [30, 92], [-30, 92], [-58, 55], [-62, -60]].map((p) => new THREE.Vector2(...p)));
  const podium = (scale, h, y, c) => {
    const m = outline(new THREE.Mesh(new THREE.ExtrudeGeometry(base, { depth: h, bevelEnabled: false }), flat(c)));
    m.rotation.x = -Math.PI / 2; m.scale.set(scale, scale, 1); m.position.y = y; return m;
  };
  g.add(podium(1, 5, 0, '#e9b48f'), podium(0.93, 5, 5, '#f1c7a3'), podium(0.86, 2, 10, '#f7dcc0'));
  for (let i = 0; i < 9; i++) g.add(box(84 - i, 1.2, 3, '#fbe6cf', -4, i * 1.2, 101 - i * 3));
  const hall = (x, size, turn) => {
    const h = new THREE.Group();
    const add = (z, l, up, w, back) => { const s = sail(l * size, up * size, w * size); s.position.z = z * size; if (back) s.rotation.y = Math.PI; h.add(s); };
    add(-44, 52, 50, 24); add(-14, 62, 74, 29); add(22, 50, 47, 24); add(46, 42, 36, 21, true);
    h.position.set(x, 12, -8); h.rotation.y = turn; return h;
  };
  g.add(hall(-27, 1, 0.06), hall(25, 0.84, -0.08));
  const cafe = new THREE.Group();
  const s1 = sail(26, 21, 11), s2 = sail(22, 18, 10); s1.position.z = -8; s2.position.z = 10; s2.rotation.y = Math.PI;
  cafe.add(s1, s2); cafe.position.set(-42, 12, 66); g.add(cafe);
  g.rotation.y = ((look - 18) * Math.PI) / 180; // the sails face north-north-east
  return g;
}

/** A bowl of stepped seats, from an inner oval up to an outer one. */
function bowl(inner, outer, height, rows, colours, low = 0) {
  const g = new THREE.Group();
  for (let i = 0; i < rows; i++) {
    const t0 = i / rows, t1 = (i + 1) / rows;
    const [a0, b0, a1, b1] = [inner[0] + (outer[0] - inner[0]) * t0, inner[1] + (outer[1] - inner[1]) * t0, inner[0] + (outer[0] - inner[0]) * t1, inner[1] + (outer[1] - inner[1]) * t1];
    const y = low + height * t1, prev = low + height * t0;
    ring(g, [a0, b0], [a1, b1], y, y, colours[i % colours.length]);
    ring(g, [a0, b0], [a0, b0], prev, y, colours[(i + 1) % colours.length]);
  }
  return g;
}
function ring(group, [a0, b0], [a1, b1], y0, y1, colour, part = [0, Math.PI * 2]) {
  const n = 120, p = [], index = [];
  for (let i = 0; i <= n; i++) {
    const t = part[0] + ((part[1] - part[0]) * i) / n, c = Math.cos(t), s = Math.sin(t);
    p.push(a0 * c, y0, b0 * s, a1 * c, y1, b1 * s);
    if (i < n) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setIndex(index); g.computeVertexNormals();
  const m = new THREE.Mesh(g, typeof colour === 'string' ? flat(colour) : colour);
  group.add(m);
  return m;
}

function stadium(_, look) {
  const g = new THREE.Group();
  const pitch = document.createElement('canvas'); pitch.width = 525; pitch.height = 340;
  const c = pitch.getContext('2d');
  for (let i = 0; i < 14; i++) { c.fillStyle = i % 2 ? '#63b84d' : '#79ca5c'; c.fillRect(i * 37.5, 0, 38, 340); }
  c.strokeStyle = '#fff'; c.lineWidth = 3;
  c.strokeRect(6, 6, 513, 328); c.beginPath(); c.moveTo(262, 6); c.lineTo(262, 334); c.moveTo(308, 170); c.arc(262, 170, 46, 0, 7); c.stroke();
  for (const x of [6, 437]) c.strokeRect(x, 70, 82, 200);
  for (const x of [6, 492]) c.strokeRect(x, 124, 27, 92);
  const t = new THREE.CanvasTexture(pitch); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const field = new THREE.Mesh(new THREE.PlaneGeometry(105, 68), new THREE.MeshLambertMaterial({ map: t }));
  field.rotation.x = -Math.PI / 2; field.position.y = 1.2;
  const grass = new THREE.Mesh(new THREE.CircleGeometry(1, 80), flat('#6abf52')); grass.scale.set(76, 56, 1); grass.rotation.x = -Math.PI / 2; grass.position.y = 0.8;
  g.add(grass, field, bowl([74, 54], [132, 113], 25, 16, ['#ffd24a', '#ffe07a', '#4aa3d8', '#f7f3e8'], 1));
  ring(g, [140, 121], [140, 121], 0, 24, '#f3dcc3');
  for (let i = 0; i < 60; i++) { // the ring of leaning columns
    const a = (i / 60) * Math.PI * 2, x = Math.cos(a), z = Math.sin(a);
    bar(g, [x * 142, 0, z * 123], [x * 150, 27, z * 131], 2.4, '#fff6ea');
  }
  ring(g, [152, 133], [146, 127], 26, 31, '#dfd7e0'); ring(g, [146, 127], [84, 65], 31, 27, '#fffaf2'); ring(g, [84, 65], [84, 65], 25, 27, '#d8cfdc');
  for (let i = 0; i < 60; i++) { const a = (i / 60) * Math.PI * 2, x = Math.cos(a), z = Math.sin(a); bar(g, [x * 146, 31.3, z * 127], [x * 85, 27.3, z * 66], 0.7, '#d9b8a6'); }
  g.rotation.y = ((look + 28) * Math.PI) / 180;
  return g;
}

function colosseum(_, look) {
  const g = new THREE.Group();
  const facade = (rows, count) => {
    const c = document.createElement('canvas'); c.width = 128; c.height = 128 * rows;
    const x = c.getContext('2d'); x.fillStyle = '#f0c08a'; x.fillRect(0, 0, 128, c.height);
    for (let r = 0; r < rows; r++) {
      const y = r * 128;
      x.fillStyle = '#d99a68'; x.fillRect(0, y, 128, 9); x.fillStyle = '#fbd9a8'; x.fillRect(0, y + 9, 128, 7); x.fillRect(4, y, 14, 128);
      x.fillStyle = '#7c4a45';
      if (rows === 4 && r === 0) x.fillRect(58, y + 50, 26, 32);
      else { x.beginPath(); x.moveTo(38, y + 128); x.lineTo(38, y + 66); x.arc(71, y + 66, 33, Math.PI, 0); x.lineTo(104, y + 128); x.fill(); }
    }
    const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; t.repeat.x = count; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    return new THREE.MeshLambertMaterial({ map: t, side: THREE.DoubleSide });
  };
  const wall = (a, b, h, rows, part) => {
    const m = ring(g, [a, b], [a, b], 0, h, facade(rows, Math.round((80 * (part[1] - part[0])) / (Math.PI * 2))), part);
    const n = m.geometry.attributes.position.count, uv = [];
    for (let i = 0; i < n; i++) uv.push(Math.floor(i / 2) / (n / 2 - 1), i % 2);
    m.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  };
  const tall = [Math.PI * 0.93, Math.PI * 2.02]; // the outer wall survives on one side only
  wall(94, 78, 48, 4, tall); ring(g, [94, 78], [89, 73], 48, 48, '#fbdcae', tall); ring(g, [89, 73], [89, 73], 30, 48, '#e2a874', tall);
  for (const [t, s] of [[tall[0], 1], [tall[1], -1]]) for (let i = 0; i < 6; i++) { // its broken, sloping ends
    const a = t - s * (i + 0.5) * 0.035; const m = box(6, 44 - i * 5, 8, '#eab680', Math.cos(a) * 91, 0, Math.sin(a) * 75); m.rotation.y = -a; g.add(m);
  }
  wall(83, 67, 32, 2, [0, Math.PI * 2]); ring(g, [83, 67], [76, 60], 32, 32, '#f7d2a0', [0, Math.PI * 2]);
  g.add(bowl([44, 28], [76, 60], 27, 9, ['#e7b17c', '#f3c996', '#d99d6c'], 4));
  const floor = new THREE.Mesh(new THREE.CircleGeometry(1, 60), flat('#c98d66')); floor.scale.set(44, 28, 1); floor.rotation.x = -Math.PI / 2; floor.position.y = 0.6; g.add(floor);
  for (let i = -5; i <= 5; i++) { const l = 78 * Math.sqrt(1 - (i / 6) ** 2); g.add(box(l, 4, 1.6, '#eabf90', 0, 0.6, i * 4.3)); }
  for (let i = 0; i < 40; i++) { const a = (i / 40) * Math.PI * 2; bar(g, [Math.cos(a) * 45, 5, Math.sin(a) * 29], [Math.cos(a) * 76, 31.6, Math.sin(a) * 60], 0.9, '#c98d66'); }
  g.rotation.y = ((look + 20) * Math.PI) / 180;
  return g;
}

/** Stone courses drawn as many thin steps. */
function pyramid(x, z, side, height, turn, colour, cap) {
  const g = new THREE.Group(), n = Math.round(height / 2.6);
  for (let i = 0; i < n; i++) {
    const s = side * (1 - i / n), smooth = cap && i / n > 0.76;
    const m = new THREE.Mesh(new THREE.BoxGeometry(s, height / n, s), flat(smooth ? '#fff3d8' : new THREE.Color(colour).offsetHSL(0, 0, ((i * 7) % 5) * 0.012)));
    m.position.y = ((i + 0.5) * height) / n;
    g.add(m);
  }
  g.position.set(x, 0, z); g.rotation.y = turn;
  return g;
}
function giza(_, look) {
  const g = new THREE.Group(), a = (look * Math.PI) / 180;
  const place = (lat, lng) => { // metres from the middle pyramid, then turned
    const e = (lng - 31.13075) * 96400, n = (lat - 29.97605) * 110900;
    return [Math.cos(a) * e - Math.sin(a) * n, -(Math.sin(a) * e + Math.cos(a) * n)];
  };
  g.add(pyramid(...place(29.97919, 31.13421), 230, 142, a, '#f0c07c'));
  g.add(pyramid(...place(29.97605, 31.13075), 215, 138, a, '#f3c684', true));
  g.add(pyramid(...place(29.97249, 31.12824), 106, 65, a, '#eab673'));
  for (const lng of [31.12760, 31.12815, 31.12868]) g.add(pyramid(...place(29.97130, lng), 40, 26, a, '#eab673'));
  for (const lat of [29.97950, 29.97895, 29.97835]) g.add(pyramid(...place(lat, 31.13625), 46, 28, a, '#eab673'));
  return g;
}

function bigBen(_, look) {
  const g = new THREE.Group(), stone = '#f3c678', trim = '#ffe2a6', slate = '#5c7480', gold = '#ffd34d';
  g.add(box(15, 5, 15, trim), box(12, 52, 12, stone, 0, 5, 0));
  for (const turn of [0, 1, 2, 3]) {
    const s = new THREE.Group();
    for (let i = -2; i <= 2; i++) s.add(box(0.9, 50, 0.9, trim, i * 2.75, 6, 6.2));
    for (let y = 14; y < 56; y += 8) s.add(box(12.6, 0.9, 0.9, trim, 0, y, 6.2));
    for (let i = -2; i < 2; i++) for (let y = 8; y < 52; y += 8) s.add(box(1.1, 4.6, 0.3, '#7a5a55', (i + 0.5) * 2.75, y, 6));
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const x = c.getContext('2d');
    x.fillStyle = gold; x.fillRect(0, 0, 256, 256); x.fillStyle = '#2f4a6b'; x.beginPath(); x.arc(128, 128, 122, 0, 7); x.fill();
    x.fillStyle = '#fffdf4'; x.beginPath(); x.arc(128, 128, 106, 0, 7); x.fill();
    x.strokeStyle = '#2b2f45'; x.lineWidth = 9;
    for (let i = 0; i < 12; i++) { const a = (i * Math.PI) / 6; x.beginPath(); x.moveTo(128 + 82 * Math.cos(a), 128 + 82 * Math.sin(a)); x.lineTo(128 + 100 * Math.cos(a), 128 + 100 * Math.sin(a)); x.stroke(); }
    x.lineCap = 'round'; x.lineWidth = 15; x.beginPath(); x.moveTo(128, 128); x.lineTo(84, 98); x.stroke(); x.lineWidth = 10; x.beginPath(); x.moveTo(128, 128); x.lineTo(176, 58); x.stroke();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(11.4, 11.4), new THREE.MeshLambertMaterial({ map: t })); face.position.set(0, 64, 7.15);
    s.add(face); s.rotation.y = (turn * Math.PI) / 2; g.add(s);
  }
  g.add(box(14, 15, 14, stone, 0, 57, 0), box(15.6, 1.6, 15.6, trim, 0, 56, 0), box(15.6, 1.6, 15.6, trim, 0, 71.5, 0));
  const cone = (r0, r1, h, y, c) => { const m = outline(new THREE.Mesh(new THREE.CylinderGeometry(r1 * 1.414, r0 * 1.414, h, 4), flat(c))); m.rotation.y = Math.PI / 4; m.position.y = y + h / 2; g.add(m); };
  cone(7.2, 4, 9, 73, slate); g.add(box(7.6, 6, 7.6, gold, 0, 82, 0)); cone(4.6, 0.3, 16, 88, slate); bar(g, [0, 103, 0], [0, 110, 0], 0.7, gold);
  for (const a of [-1, 1]) for (const b of [-1, 1]) { const m = new THREE.Mesh(new THREE.ConeGeometry(1.2, 7, 4), flat(gold)); m.position.set(a * 7, 76, b * 7); g.add(m); }
  g.scale.setScalar(1.25); // a little larger than life, so it stands out
  g.rotation.y = ((look - 330) * Math.PI) / 180;
  return g;
}

function transamerica(_, look) {
  const g = new THREE.Group(), base = 27, top = 212;
  const c = document.createElement('canvas'); c.width = 1024; c.height = 2048;
  const x = c.getContext('2d'); x.fillStyle = '#fffaf2'; x.fillRect(0, 0, 1024, 2048);
  for (let r = 0; r < 48; r++) for (let i = 0; i < 24; i++) {
    x.fillStyle = (r + i) % 9 ? '#7f8dab' : '#ffd98a'; x.fillRect(i * 42.7 + 9, r * 42.7 + 12, 25, 22);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const wall = new THREE.MeshLambertMaterial({ map: t, side: THREE.DoubleSide });
  const taper = (w0, w1, y0, y1, material) => {
    for (let k = 0; k < 4; k++) {
      const s = new THREE.BufferGeometry();
      s.setAttribute('position', new THREE.Float32BufferAttribute([-w0, y0, w0, w0, y0, w0, w1, y1, w1, -w0, y0, w0, w1, y1, w1, -w1, y1, w1], 3));
      s.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.82, 1, 0, 0, 0.82, 1, 0.18, 1], 2));
      s.computeVertexNormals();
      const m = outline(new THREE.Mesh(s, material)); m.rotation.y = (k * Math.PI) / 2; g.add(m);
    }
  };
  taper(base, 5.2, 12, top, wall); taper(5.2, 0.4, top, 262, flat('#eef1f4'));
  for (let i = 0; i < 12; i++) for (let k = 0; k < 4; k++) { // slanting legs round the lobby
    const s = new THREE.Group(), a = -base + (i * base) / 6;
    bar(s, [a, 0, base], [a + base / 12, 12, base], 1.5, '#fffaf2'); bar(s, [a + base / 6, 0, base], [a + base / 12, 12, base], 1.5, '#fffaf2');
    s.rotation.y = (k * Math.PI) / 2; g.add(s);
  }
  g.add(box(44, 12, 44, '#8c93ab'));
  for (const s of [-1, 1]) g.add(box(7, 62, 11, '#f4ece2', s * 12.5, 118, 0)); // the two "wings"
  g.rotation.y = ((look - 351) * Math.PI) / 180;
  return g;
}

const model = (make, keepClear = 0) => ({ keepClear, build: (scene, data) => scene.add(ready(make(data, data.look))) });
export const LANDMARKS = {
  paris: model(eiffel, 75), tokyo: model(tokyoTower, 45), sydney: model(opera, 120),
  'san-francisco': model(transamerica, 34),
  london: model(bigBen, 14),
  rio: model(stadium, 155), rome: model(colosseum, 98), giza: model(giza, 0),
};
