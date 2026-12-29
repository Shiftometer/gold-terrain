/* Gold Terrain — analyse préalable : secteurs à regarder d'abord, ravines, pentes et hauteurs, chemin de l'eau,
   quantité d'informations sur la carte, zones fouillées.
   Chargé avant app.js, dont il emploie les petites aides au moment de l'appel. Les secteurs et leurs textes sont
   calculés sur le PC (gold/terrain_analyse.py) ; ici, on les montre et on lit le relief sous le doigt. */
'use strict';

// --- Relief (logique pure, testée par Node) -------------------------------------------------------

const GROUND_FORMS = { 1: 'Terrain presque plat', 2: 'Sur une pente', 3: 'Sur une hauteur', 4: 'Dans un creux', 5: 'Dans une ravine' };
const WINDS = ['le nord', 'le nord-est', 'l’est', 'le sud-est', 'le sud', 'le sud-ouest', 'l’ouest', 'le nord-ouest'];
const SLOPE_FORM = 1.5;               // à partir de cette pente, on dit « sur une pente »
// Lecture de la descente : [demi-fenêtre en cases de 30 m, pente à partir de laquelle la direction est fiable].
// Mesuré en ajoutant au relief son propre bruit (≈ 1,2 m) : moins de 5 directions fausses sur 100 à chaque ligne.
const FALL_WINDOWS = [[3, 1], [6, 0.5], [8, 0.3]];
const WATER_AFTER_CREEK = 1000;      // on suit l'eau 1 km dans la ravine
const WATER_MAX = 4000;

async function inflateBase64(text) {
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function decodeRelief(source) {
  // Grilles écrites par Relief.lookup() dans gold/terrain_analyse.py.
  const [steps, slope, form, water] = await Promise.all([source.altitude, source.pente, source.forme, source.eau].map(inflateBase64));
  const { width, height } = source;
  const size = width * height;
  if (steps.length !== 2 * size || [slope, form, water].some((a) => a.length !== size)) throw new Error('Relief abîmé');
  const view = new DataView(steps.buffer);
  const altitude = new Float32Array(size);
  for (let r = 0, i = 0; r < height; r++) {
    for (let c = 0, sum = 0; c < width; c++, i++) {
      sum += view.getInt16(2 * i, true);
      altitude[i] = sum / 2;
    }
  }
  const { west, north, dx, dy } = source;
  const metresY = dy * 111320;
  return { west, north, dx, dy, width, height, altitude, slope, form, water, metresY,
    metresX: dx * 111320 * Math.cos((north - height * dy / 2) * Math.PI / 180) };
}

function reliefCell(grid, lonlat) {
  const col = Math.floor((lonlat[0] - grid.west) / grid.dx);
  const row = Math.floor((grid.north - lonlat[1]) / grid.dy);
  return col < 0 || row < 0 || col >= grid.width || row >= grid.height ? -1 : row * grid.width + col;
}

function planeAt(grid, row, col, half) {
  // Plan ajusté au relief autour d'une case : { slope en degrés, azimuth de la descente (0 = nord, 90 = est) }.
  let [east, north, squares] = [0, 0, 0];
  for (let r = -half; r <= half; r++) {
    const y = Math.min(grid.height - 1, Math.max(0, row + r)) * grid.width;
    for (let c = -half; c <= half; c++) {
      const z = grid.altitude[y + Math.min(grid.width - 1, Math.max(0, col + c))];
      east -= c * z;
      north += r * z;
      squares += c * c;
    }
  }
  east /= squares * grid.metresX;
  north /= squares * grid.metresY;
  return { slope: Math.atan(Math.hypot(east, north)) * 180 / Math.PI, azimuth: (Math.atan2(east, north) * 180 / Math.PI + 360) % 360 };
}

function fallAt(grid, row, col) {
  // Descente lue au plus près quand la pente est franche, plus largement quand elle est douce ; null si le relief n'en dit rien.
  for (const [half, enough] of FALL_WINDOWS) {
    const plane = planeAt(grid, row, col, half);
    if (plane.slope >= enough) return plane;
  }
  return null;
}

function reliefAt(grid, lonlat) {
  const cell = reliefCell(grid, lonlat);
  if (cell < 0 || !grid.form[cell]) return null;
  const [row, col] = [Math.floor(cell / grid.width), cell % grid.width];
  const fall = fallAt(grid, row, col);
  const slope = planeAt(grid, row, col, FALL_WINDOWS[0][0]).slope;
  // « Plat » ou « pente » : relu ici sur 210 m, une seule case de 30 m est trop bruitée.
  const form = grid.form[cell] <= 2 ? (slope >= SLOPE_FORM ? 2 : 1) : grid.form[cell];
  return { altitude: grid.altitude[cell], slope, form, down: fall && WINDS[Math.round(fall.azimuth / 45) % 8] };
}

const ARROW_STEP = 8;                 // une flèche toutes les 8 cases, environ 240 m

function fallArrows(grid) {
  // Flèches vers le bas de la pente, là où le relief le dit vraiment ; rang 0 : visible de loin, 2 : de près seulement.
  const features = [];
  for (let i = 0, row = ARROW_STEP / 2; row < grid.height; row += ARROW_STEP, i++) {
    for (let j = 0, col = ARROW_STEP / 2; col < grid.width; col += ARROW_STEP, j++) {
      const fall = grid.form[row * grid.width + col] && fallAt(grid, row, col);
      if (!fall) continue;
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [grid.west + (col + 0.5) * grid.dx, grid.north - (row + 0.5) * grid.dy] },
        properties: { azimuth: Math.round(fall.azimuth), slope: Math.round(fall.slope * 10) / 10, rank: i % 4 === 0 && j % 4 === 0 ? 0 : i % 2 === 0 && j % 2 === 0 ? 1 : 2 } });
    }
  }
  return { type: 'FeatureCollection', features };
}

const WATER_SURE = [300, 45];        // à 300 m, le chemin suivi ne doit pas s'écarter de plus de 45° de la descente lue sur une plus grande surface

function waterSure(grid, lonlat, line) {
  // Sur du presque plat, le chemin suit le bruit du relevé : essayé avec du bruit ajouté, il part alors du mauvais côté 3 à 4 fois sur 10.
  const cell = reliefCell(grid, lonlat);
  const fall = cell >= 0 && grid.form[cell] && fallAt(grid, Math.floor(cell / grid.width), cell % grid.width);
  if (!fall || line.length < 2) return false;
  const apart = ([lon, lat]) => [(lon - line[0][0]) / grid.dx * grid.metresX, (lat - line[0][1]) / grid.dy * grid.metresY];
  const [east, north] = apart(line.find((p) => Math.hypot(...apart(p)) >= WATER_SURE[0]) || line.at(-1));
  const turn = Math.abs((Math.atan2(east, north) * 180 / Math.PI - fall.azimuth + 540) % 360 - 180);
  return turn <= WATER_SURE[1];
}

function waterFrom(grid, lonlat) {
  // Chemin de l'eau depuis un point : { line, creek } ; creek = mètres jusqu'à la première ravine, ou null.
  let cell = reliefCell(grid, lonlat);
  if (cell < 0) return null;
  const line = [lonlat];
  let walked = 0;
  let creek = null;
  while (walked < WATER_MAX) {
    if (grid.form[cell] === 5 && creek === null) creek = walked;
    if (creek !== null && walked - creek >= WATER_AFTER_CREEK) break;
    const step = grid.water[cell];
    if (!step) break;
    const dr = Math.floor((step - 1) / 3) - 1;
    const dc = (step - 1) % 3 - 1;
    const [row, col] = [Math.floor(cell / grid.width) + dr, cell % grid.width + dc];
    if ((!dr && !dc) || row < 0 || col < 0 || row >= grid.height || col >= grid.width) break;      // l'eau sort de la carte
    walked += Math.hypot(dr * grid.metresY, dc * grid.metresX);
    cell += dr * grid.width + dc;
    line.push([grid.west + (cell % grid.width + 0.5) * grid.dx, grid.north - (Math.floor(cell / grid.width) + 0.5) * grid.dy]);
  }
  // Moyenne de trois points : la marche d'escalier de la grille n'est pas une forme du terrain.
  const smooth = line.map((p, i) => (i === 0 || i === line.length - 1 ? p
    : [0, 1].map((k) => (line[i - 1][k] + p[k] + line[i + 1][k]) / 3)));
  return { line: smooth, creek };
}

// --- Quantité d'informations sur la carte ---------------------------------------------------------

const LEVELS = [
  { label: 'aucune', layers: ['perso'] },
  { label: 'peu', layers: ['cadres', 'top', 'secteurs', 'ravines', 'perso', 'puits'] },
  { label: 'moyen', layers: ['cadres', 'top', 'secteurs', 'ravines', 'perso', 'puits', 'ouvrages', 'pentes', 'mines', 'korong'] },
  { label: 'tout', layers: ['cadres', 'top', 'secteurs', 'ravines', 'perso', 'puits', 'ouvrages', 'pentes', 'mines', 'korong', 'gold', 'or_surface', 'sondages'] },
];
const USUAL_LEVEL = 1;

function levelOf(state) {
  const on = Object.keys(state).filter((name) => state[name] && name !== 'titres').sort().join();
  return LEVELS.findIndex((level) => [...level.layers].sort().join() === on);
}

function applyLevel(state, index) {
  // Les titres miniers ne dépendent pas du niveau : ils se décochent seulement à la main, et reviennent à chaque ouverture.
  for (const name of Object.keys(state)) if (name !== 'titres') state[name] = LEVELS[index].layers.includes(name);
}

function stepLevel(change) {
  const now = levelOf(visible);
  // Affichage réglé à la main : « + » n'enlève jamais rien, « − » n'ajoute jamais rien.
  if (now < 0 && change > 0) for (const name of LEVELS.at(-1).layers) visible[name] = true;
  else if (now < 0) {
    const extra = Object.keys(visible).filter((name) => visible[name] && name !== 'titres' && !LEVELS[USUAL_LEVEL].layers.includes(name));
    for (const name of extra) visible[name] = false;
    if (!extra.length) applyLevel(visible, 0);
  } else applyLevel(visible, Math.min(LEVELS.length - 1, Math.max(0, now + change)));
  applyVisibility();
  if (levelOf(visible) === 0) { clearWater(); bareNotice(); }
}

function bareNotice() {
  notify('Repères cachés, anciens puits compris. Vos points et les titres miniers restent affichés ; les titres se décochent dans « Couches ».');
}

function bareMap() {
  applyLevel(visible, 0);
  clearWater();
  applyVisibility();
  closePanel();
  bareNotice();
}

function showLevel() {
  const level = levelOf(visible);
  $('niveau').hidden = !currentLot?.analyse;
  $('niveau-texte').textContent = level < 0 ? 'au choix' : LEVELS[level].label;
  $('niveau-moins').disabled = level === 0;
  $('niveau-plus').disabled = LEVELS.at(-1).layers.every((name) => visible[name]);
}

// --- Mise en place --------------------------------------------------------------------------------

let reliefGrid = null;
const SECTOR_COLOR = '#ffb300';
const PLACE_COLOR = '#8fd3ff';          // endroit peu analysé, repéré par une lettre
const WATER_COLOR = '#35c4f0';
const PIN_ZOOM = 13.5;                  // de plus loin, l'épingle et le numéro du secteur se couvriraient
const EMPTY = { type: 'FeatureCollection', features: [] };

function setupAnalysis(lot) {
  reliefGrid = null;
  $('eau-effacer').hidden = true;
  if (!lot.analyse) return;
  decodeRelief(lot.analyse.relief).then((grid) => {
    if (currentLot !== lot) return;
    reliefGrid = grid;
    mapInstance?.getSource('descente')?.setData(fallArrows(grid));
  })
    .catch(() => { if (currentLot === lot) reliefGrid = false; notify('Relief illisible sur cet appareil : pentes et chemin de l’eau indisponibles.'); });
}

function sectorBadge(number, strong, color = SECTOR_COLOR) {
  // Numéro dessiné : la carte hors ligne n'embarque pas de police.
  const canvas = el('canvas', { width: 52, height: 52 });
  const ctx = canvas.getContext('2d');
  ctx.beginPath();
  ctx.arc(26, 26, 22, 0, 2 * Math.PI);
  ctx.fillStyle = strong ? color : '#fff3d1';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#3b2a00';
  ctx.stroke();
  ctx.fillStyle = '#1d1b16';
  ctx.font = 'bold 24px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(number), 26, 27);
  return ctx.getImageData(0, 0, 52, 52);
}

function startPin(label) {
  // Épingle dont la pointe touche le point de départ : le numéro du secteur est au centre, pas là où commencer.
  const canvas = el('canvas', { width: 52, height: 68 });
  const ctx = canvas.getContext('2d');
  ctx.beginPath();
  ctx.arc(26, 25, 21, Math.PI * 0.82, Math.PI * 0.18);
  ctx.lineTo(26, 66);
  ctx.closePath();
  ctx.fillStyle = '#ffe14a';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#1d1b16';
  ctx.stroke();
  ctx.fillStyle = '#1d1b16';
  ctx.font = 'bold 22px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(label), 26, 27);
  return ctx.getImageData(0, 0, 52, 68);
}

function fallArrow() {
  // Flèche vers le nord, tournée ensuite dans le sens de la descente.
  const canvas = el('canvas', { width: 40, height: 52 });
  const ctx = canvas.getContext('2d');
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const [width, color] of [[11, '#1d1b16'], [5, '#ffffff']]) {
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(20, 45);
    ctx.lineTo(20, 8);
    ctx.moveTo(8, 20);
    ctx.lineTo(20, 8);
    ctx.lineTo(32, 20);
    ctx.stroke();
  }
  return ctx.getImageData(0, 0, 40, 52);
}

function addAnalysisLayers(map, lot) {
  const analysis = lot.analyse;
  if (!analysis) return;
  map.addImage('descente', fallArrow(), { pixelRatio: 2 });
  map.addSource('descente', { type: 'geojson', data: reliefGrid ? fallArrows(reliefGrid) : EMPTY });
  map.addLayer({ id: 'descente', type: 'symbol', source: 'descente', minzoom: 11,
    filter: ['step', ['zoom'], ['==', ['get', 'rank'], 0], 12, ['<=', ['get', 'rank'], 1], 13.3, true],
    layout: { 'icon-image': 'descente', 'icon-rotate': ['get', 'azimuth'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
      'icon-size': ['interpolate', ['linear'], ['get', 'slope'], 0.3, 0.55, 3, 1.05] } });
  const seen = ['get', 'visible'];
  map.addSource('ravines', { type: 'geojson', data: analysis.ravines });
  map.addLayer({ id: 'ravines', type: 'line', source: 'ravines', layout: { 'line-join': 'round', 'line-cap': 'round' },
    // Vue de loin : les grandes ravines seulement.
    filter: ['step', ['zoom'], ['>=', ['get', 'ha'], 1000], 11, ['>=', ['get', 'ha'], 200], 12.5, true],
    paint: { 'line-color': WATER_COLOR, 'line-opacity': ['case', seen, 0.95, 0.6],
      'line-dasharray': ['case', seen, ['literal', [1, 0]], ['literal', [1.5, 2]]],
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 15, ['interpolate', ['linear'], ['get', 'ha'], 25, 1.6, 2000, 4]] } });
  const strong = ['>', ['get', 'indices'], 0];
  map.addSource('secteurs', { type: 'geojson', data: { type: 'FeatureCollection', features: analysis.secteurs.map((s) => ({
    type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: s.contour }, properties: { id: s.id, indices: s.indices.length } })) } });
  map.addLayer({ id: 'secteurs', type: 'fill', source: 'secteurs',
    paint: { 'fill-color': SECTOR_COLOR, 'fill-opacity': ['case', strong, 0.22, 0.08] } });
  map.addLayer({ id: 'secteurs-bord', type: 'line', source: 'secteurs',
    paint: { 'line-color': SECTOR_COLOR, 'line-width': ['case', strong, 2.4, 1.2] } });
  for (const s of analysis.secteurs) map.addImage(`secteur-${s.id}`, sectorBadge(s.id, s.indices.length > 0), { pixelRatio: 2 });
  map.addSource('secteurs-num', { type: 'geojson', data: { type: 'FeatureCollection', features: analysis.secteurs.map((s) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: { id: s.id } })) } });
  map.addLayer({ id: 'secteurs-num', type: 'symbol', source: 'secteurs-num',
    layout: { 'icon-image': ['concat', 'secteur-', ['get', 'id']], 'symbol-sort-key': ['get', 'id'], 'icon-padding': 0 } });
  const places = analysis.peu_analyses || [];
  map.addSource('peu-analyses', { type: 'geojson', data: { type: 'FeatureCollection', features: places.map((p) => ({
    type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: p.contour }, properties: { id: p.id } })) } });
  map.addLayer({ id: 'peu-analyses', type: 'line', source: 'peu-analyses',
    paint: { 'line-color': PLACE_COLOR, 'line-width': 2.4, 'line-dasharray': [2, 1.5] } });
  for (const p of places) map.addImage(`secteur-${p.id}`, sectorBadge(p.id, true, PLACE_COLOR), { pixelRatio: 2 });
  map.addSource('peu-analyses-num', { type: 'geojson', data: { type: 'FeatureCollection', features: places.map((p) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: { id: p.id } })) } });
  map.addLayer({ id: 'peu-analyses-num', type: 'symbol', source: 'peu-analyses-num',
    layout: { 'icon-image': ['concat', 'secteur-', ['get', 'id']], 'icon-allow-overlap': true } });
  // Un endroit peu analysé (lettre) se commence en son centre : seuls les secteurs ont une épingle.
  for (const s of analysis.secteurs) map.addImage(`depart-${s.id}`, startPin(s.id), { pixelRatio: 2 });
  map.addSource('departs', { type: 'geojson', data: { type: 'FeatureCollection', features: analysis.secteurs.map((s) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [s.depart.lon, s.depart.lat] }, properties: { id: s.id } })) } });
  map.addLayer({ id: 'departs', type: 'symbol', source: 'departs', minzoom: PIN_ZOOM,
    layout: { 'icon-image': ['concat', 'depart-', ['get', 'id']], 'icon-anchor': 'bottom', 'icon-allow-overlap': true } });
  // Départs proposés hors secteur : visibles à toute échelle, rien d'autre ne les signale sur la carte.
  const offered = lot.cahier?.propositions || [];
  for (const p of offered) map.addImage(`depart-${p.id}`, startPin(p.id), { pixelRatio: 2 });
  map.addSource('proposes', { type: 'geojson', data: { type: 'FeatureCollection', features: offered.map((p) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: { id: p.id } })) } });
  map.addLayer({ id: 'proposes', type: 'symbol', source: 'proposes',
    layout: { 'icon-image': ['concat', 'depart-', ['get', 'id']], 'icon-anchor': 'bottom', 'icon-allow-overlap': true } });
}

function openProposal(id) {
  const place = currentLot.cahier.propositions.find((p) => p.id === id);
  const at = [place.lon, place.lat];
  const n = startValue({ id: 0, depart: place });
  openPanel(() => [el('p', { className: 'fiche-type' }, 'Départ proposé, hors secteur'),
    el('h2', {}, `Départ ${place.id}`), el('p', { className: 'petit' }, formatCoords(at)),
    ...closedLandsHere(at),
    el('p', {}, el('strong', {}, place.note)),
    n === null ? null : el('p', {}, `Valeur mesurée en laboratoire à ce point : ${surfaceValue(currentLot.layers.vectors.or_surface.data.v[n])}. Une analyse n’est pas une pépite : l’or peut être trop fin pour un détecteur.`),
    coveredNote(place.id) ? el('p', {}, coveredNote(place.id)) : null,
    el('p', {}, `Accès : ${place.acces}`),
    el('p', { className: 'petit' }, 'Ce n’est pas une autorisation : appeler le bureau des mines (Mining Registrar) et vérifier sur TENGRAPH.'),
    button('Y être guidé', () => { closePanel(); guideTo(at, `le départ ${place.id}`); }, 'choix'),
    ...reliefHere(at), el('h3', {}, 'L’or a-t-il voyagé ici ?'), el('p', {}, verdictText('Ravines')),
    button('Terrain et titres ici', () => openHere(at), 'choix')].filter(Boolean));
}

function addWaterLayer(map) {
  map.addSource('chemin-eau', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'chemin-eau-bord', type: 'line', source: 'chemin-eau', paint: { 'line-color': '#ffffff', 'line-width': 7, 'line-opacity': 0.8 } });
  map.addLayer({ id: 'chemin-eau', type: 'line', source: 'chemin-eau', paint: { 'line-color': '#0a6fd6', 'line-width': 4 } });
}

function showAnalysisLegend() {
  $('legende-top').hidden = !visible.top || !topPlaces().length;
  $('legende-oublies').hidden = !visible.top || !forgottenPlaces().length;
  $('legende-changements').hidden = !visible.changements || !currentLot?.imagery?.patches?.length;
  const on = !!currentLot?.analyse;
  $('legende-secteurs').hidden = !on || !visible.secteurs;
  $('legende-departs').hidden = !on || !visible.secteurs;
  $('legende-peu-analyses').hidden = !on || !visible.secteurs || !currentLot.analyse.peu_analyses?.length;
  $('legende-ravines').hidden = !on || !visible.ravines;
  $('legende-pentes').hidden = !on || !visible.pentes;
}

// --- Relief sous le doigt -------------------------------------------------------------------------

function degrees(value) {
  return `${value.toLocaleString('fr-FR', { maximumFractionDigits: 1 })}°`;
}

function reliefText(here) {
  const side = here.down ? `, qui descend vers ${here.down}` : '';
  return `${GROUND_FORMS[here.form]}. Pente ${degrees(here.slope)}${side}. Altitude ${Math.round(here.altitude)} m.`;
}

function creekText(creek) {
  if (creek === null) return 'Aucune ravine connue sur le chemin de l’eau.';
  return creek < 50 ? 'Une ravine passe ici.' : `L’eau d’ici rejoint une ravine après environ ${formatDistance(Math.round(creek / 50) * 50)}.`;
}

const TOO_FLAT = 'Trop plat ici pour dire de quel côté va l’eau.';

function waterBlock(start, line, creek, label, draw) {
  // Phrase et bouton « où va l'eau », seulement là où le relief permet de le dire.
  if (!reliefGrid) return [el('p', {}, 'Chemin de l’eau pas encore lu : rouvrir cette fiche dans un instant.')];
  if (!waterSure(reliefGrid, start, line)) return [el('p', {}, TOO_FLAT)];
  return [el('p', {}, creekText(creek)), button(label, draw, 'choix')];
}

function drawWater(line, title) {
  mapInstance.getSource('chemin-eau')?.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: line } });
  const bounds = new maplibregl.LngLatBounds();
  for (const p of line) bounds.extend(p);
  mapInstance.fitBounds(bounds, { padding: framed(60), maxZoom: 15.5 });
  $('eau-effacer').hidden = false;
  notify(title);
}

function clearWater() {
  mapInstance?.getSource('chemin-eau')?.setData(EMPTY);
  $('eau-effacer').hidden = true;
}

function reliefHere(lonlat) {
  if (!currentLot.analyse) return [];
  if (!reliefGrid) return [el('h3', {}, 'Pente et eau'), el('p', { className: 'petit' },
    reliefGrid === false ? 'Relief illisible sur cet appareil.' : 'Relief pas encore lu : rouvrir cette fiche dans un instant.')];
  const here = reliefAt(reliefGrid, lonlat);
  if (!here) return [el('h3', {}, 'Pente et eau'), el('p', { className: 'petit' }, 'Relief non connu ici.')];
  const water = waterFrom(reliefGrid, lonlat);
  return [el('h3', {}, 'Pente et eau'), el('p', {}, reliefText(here)),
    ...waterBlock(lonlat, water.line, water.creek, 'Voir où va l’eau d’ici', () => { closePanel(); drawWater(water.line, 'En bleu : le chemin probable de l’eau, vers le bas.'); }),
    el('p', { className: 'petit' }, 'Relief lu tous les 30 m : une petite bosse ou un petit lit peut manquer.')].filter(Boolean);
}

// --- Secteurs -------------------------------------------------------------------------------------

function allSectors() {
  // Secteurs (numéros) puis endroits peu analysés (lettres) : mêmes champs, même fiche.
  return [...(currentLot?.analyse?.secteurs || []), ...(currentLot?.analyse?.peu_analyses || [])];
}

function isPlace(sector) {
  return typeof sector.id === 'string';
}

function sectorName(sector) {
  return `${isPlace(sector) ? 'Endroit' : 'Secteur'} ${sector.id}`;
}

function sectorById(id) {
  return allSectors().find((s) => String(s.id) === String(id));
}

function sectorAt(lonlat) {
  return allSectors().find((s) => pointInGeometry(lonlat, { type: 'MultiPolygon', coordinates: s.contour }));
}

function segmentsCross([ax, ay], [bx, by], [cx, cy], [dx, dy]) {
  const side = (px, py, qx, qy, rx, ry) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  return side(ax, ay, bx, by, cx, cy) !== side(ax, ay, bx, by, dx, dy) && side(cx, cy, dx, dy, ax, ay) !== side(cx, cy, dx, dy, bx, by);
}

function outlinesCross(first, second) {
  // Un titre étroit peut traverser un secteur sans qu'aucun coin de l'un soit dans l'autre.
  return first.some((a) => second.some((b) => a.slice(1).some((p, i) => b.slice(1).some((q, k) => segmentsCross(a[i], p, b[k], q)))));
}

function sectorTitles(sector) {
  const shape = { type: 'MultiPolygon', coordinates: sector.contour };
  const points = [[sector.lon, sector.lat], [sector.depart.lon, sector.depart.lat], ...sector.contour.flat(2)];
  const rings = (g) => (g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : []);
  return currentLot.tenements.features.filter((f) => points.some((p) => pointInGeometry(p, f.geometry))
    || rings(f.geometry).flat().some((p) => pointInGeometry(p, shape))
    || outlinesCross(rings(f.geometry), sector.contour.flat()));
}

// Accès d'abord. Le cahier (gold/cahier.py) regarde 150 m autour du départ et les terrains fermés : il l'emporte.
// Sans cahier : vrai si un titre accordé touche l'endroit. Tout ce qui n'est pas clairement « en attente » compte comme accordé.
let grantedCache = new WeakMap();
function isGranted(sector) {
  const page = currentLot.cahier;
  if (page?.acces?.[sector.id]) return !page.sans_titre.includes(sector.id);
  if (!grantedCache.has(sector)) grantedCache.set(sector, sectorTitles(sector).some((t) => t.properties.status !== 'pending'));
  return grantedCache.get(sector);
}

const noGrant = (sector) => (currentLot.tenement_snapshot?.date && !isGranted(sector) ? ' · sans titre accordé' : '');

function accessNote() {
  const date = currentLot.tenement_snapshot?.date;
  if (!date) return el('p', { className: 'avertissement' }, 'Accès : aucun relevé des titres miniers dans ces données. Vérifier sur TENGRAPH avant toute sortie.');
  const all = allSectors();
  const free = all.filter((s) => !isGranted(s));
  if (!all.length) return el('p', { className: 'avertissement' }, `Accès d’abord. Titres miniers au ${formatDate(date)} : l’accès de chaque départ est écrit dans sa fiche. Ce n’est jamais une autorisation : vérifier sur TENGRAPH le jour même.`);
  return el('p', { className: 'avertissement' }, `Accès d’abord. Titres miniers au ${formatDate(date)} : titre accordé ou terrain fermé tout près du départ pour ${all.length - free.length} des ${all.length} endroits listés. `
    + 'Sous un titre accordé, il faut l’accord écrit du titulaire. '
    + (free.length ? `Sans titre accordé : ${free.map((s) => sectorName(s).replace(/^[SE]/, (c) => c.toLowerCase())).join(', ')}. Ce n’est pas une autorisation : vérifier sur TENGRAPH le jour même.` : ''));
}

function sectorTitlesBlock(sector) {
  const date = currentLot.tenement_snapshot.date;
  if (!date) return [el('h3', {}, 'Titres miniers'), el('p', { className: 'avertissement' }, 'Aucun relevé des titres dans ces données : vérifier sur TENGRAPH avant toute sortie.')];
  const titles = sectorTitles(sector);
  const access = currentLot.cahier?.acces?.[sector.id];
  return [el('h3', {}, 'Accès et titres miniers'), access ? el('p', {}, el('strong', {}, 'Au départ : '), access) : null,
    ...titles.map((t) => el('p', {}, button(`${t.properties.tenement_id} — ${t.properties.type || ''}, ${t.properties.status_label}`,
      () => openSection('titres', t.properties.anchor), 'lien'))),
    el('p', { className: 'avertissement' }, titles.length
      ? `Relevé du ${formatDate(date)}. Vérifier sur TENGRAPH et obtenir l’autorisation avant d’y aller.`
      : 'Aucun titre du relevé ici. Ce n’est pas une autorisation : vérifier sur TENGRAPH le jour même.'),
    el('p', { className: 'petit' }, UNKNOWN_LAND)].filter(Boolean);
}

function startValue(sector) {
  // L'analyse faite exactement au point de départ, s'il y en a une dans la couche « or déjà analysé ».
  const data = currentLot.layers?.vectors?.or_surface?.data;
  if (!data || isPlace(sector)) return null;
  let best = null;
  data.v.forEach((v, n) => {
    if (v <= 0 || data.d.includes(n)) return;
    const [lon, lat] = surfacePoint(data, n);
    if (Math.abs(lon - sector.depart.lon) < 2e-5 && Math.abs(lat - sector.depart.lat) < 2e-5 && (best === null || v > data.v[best])) best = n;
  });
  return best;
}

function startBlock(sector) {
  const n = startValue(sector);
  return [el('h3', {}, 'Par où commencer'), el('p', {}, sector.depart.texte),
    n === null ? null : el('p', {}, `Valeur mesurée en laboratoire à ce point : ${surfaceValue(currentLot.layers.vectors.or_surface.data.v[n])}. Rien ne la distingue à l’œil sur place : suivre l’épingle ou les coordonnées.`),
    el('p', { className: 'petit' }, formatCoords([sector.depart.lon, sector.depart.lat])
      + (isPlace(sector) ? '' : ` · épingle jaune ${sector.id} sur la carte, en zoomant.`))];
}

function showSector(sector) {
  closePanel();
  visible.secteurs = true;
  visible.ravines = true;
  applyVisibility();
  const bounds = new maplibregl.LngLatBounds();
  for (const p of sector.contour.flat(2)) bounds.extend(p);
  mapInstance.fitBounds(bounds, { padding: framed(70), maxZoom: 16 });
}

function sectorInfo(sector) {
  const start = [sector.depart.lon, sector.depart.lat];
  const place = isPlace(sector);
  const cautions = [...sector.reserves, coveredNote(sector.id)].filter(Boolean);
  return [el('p', { className: 'fiche-type' }, place ? 'Endroit peu analysé, près d’or connu' : 'Secteur à regarder'),
    el('h2', {}, sectorName(sector)),
    el('p', { className: 'petit' }, `${sector.surface_ha.toLocaleString('fr-FR')} ha · ${formatCoords([sector.lon, sector.lat])}`),
    ...closedLandsHere(start),
    el('div', { className: 'ligne-boutons' }, button('Voir sur la carte', () => showSector(sector), 'bouton-principal')),
    el('h3', {}, 'Pourquoi le regarder'),
    sector.indices.length ? bulletList(sector.indices) : el('p', {}, 'Signal faible : quelques sols riches seulement.'),
    cautions.length ? el('h3', {}, 'Ce qui invite à la prudence') : null,
    cautions.length ? bulletList(cautions) : null,
    ...startBlock(sector),
    button('Y être guidé', () => { closePanel(); guideTo(start, place ? `l’endroit ${sector.id}` : `le départ du secteur ${sector.id}`); }, 'choix'),
    el('h3', {}, 'Pente et eau'), el('p', {}, sector.relief),
    ...waterBlock(start, sector.eau, sector.ravine_m, 'Voir où va l’eau', () => {
      closePanel();
      visible.secteurs = true;
      applyVisibility();
      drawWater(sector.eau, `En bleu : le chemin probable de l’eau depuis ${place ? 'l’endroit' : 'le secteur'} ${sector.id}.`);
    }),
    el('h3', {}, 'L’or a-t-il voyagé ici ?'), el('p', {}, verdictText('Ravines')),
    el('h3', {}, 'Pépites ou or fin ?'), el('p', {}, verdictText('Taille de l’or')),
    ...sectorTitlesBlock(sector)];
}

function verdictText(title) {
  return currentLot.analyse.controle.verdicts.find((v) => v.titre === title)?.texte || '';
}

function openSector(id) {
  const sector = sectorById(id);
  if (sector) openPanel(() => sectorInfo(sector));
}

function openSectors() {
  const analysis = currentLot?.analyse;
  if (!analysis) {
    openPanel(() => [el('h2', {}, 'Où regarder d’abord'),
      el('p', {}, 'Analyse préalable pas encore calculée pour cette zone.')]);
    return;
  }
  openPanel(() => {
    const places = analysis.peu_analyses || [];
    const offered = currentLot.cahier?.propositions || [];
    const groups = [['Plusieurs indices', (n) => n >= 3], ['Un ou deux indices', (n) => n === 1 || n === 2], ['Signal faible', (n) => n === 0]];
    const nodes = [el('h2', {}, 'Où regarder d’abord'),
      el('p', {}, `${allSectors().length ? 'Endroits où les compagnies ont trouvé plusieurs sols riches en or.' : 'Pas assez d’analyses de sol ici pour tracer un secteur.'} Aucun n’est une promesse de pépites, ni une autorisation d’y aller.`),
      accessNote(),
      el('div', { className: 'ligne-boutons' }, button('Voir sur la carte', () => {
        closePanel();
        visible.secteurs = true;
        applyVisibility();
        const bounds = new maplibregl.LngLatBounds();
        for (const s of [...allSectors().filter((x) => x.indices.length), ...offered]) bounds.extend([s.lon, s.lat]);
        if (!bounds.isEmpty()) mapInstance.fitBounds(bounds, { padding: framed(60), maxZoom: 14 });
      }, 'bouton-principal')),
      offered.length ? el('div', {}, el('h3', {}, 'Départs proposés'), offered.map((p) => button(`Départ ${p.id}${p.ouvert ? ' · sans titre accordé' : ''}`, () => openProposal(p.id), 'choix'))) : null];
    for (const [title, test] of groups) {
      const list = analysis.secteurs.filter((s) => test(s.indices.length));
      if (!list.length) continue;
      const items = list.map((s) => button(`Secteur ${s.id} · ${s.sols_50} sols riches${s.roches_1gt ? ` · ${s.roches_1gt} ${analysis.types_devines ? 'prélèvement' : 'roche'}${s.roches_1gt > 1 ? 's' : ''} à 1 g/t ou plus` : ''}${s.mine_m ? ' · mine tout près' : ''}${noGrant(s)}`, () => openSector(s.id), 'choix'));
      nodes.push(title === 'Signal faible' || list.length > 15 ? el('details', {}, el('summary', {}, `${title} (${list.length})`), items)
        : el('div', {}, el('h3', {}, title), items));
    }
    // Avant les longues listes : juste après les secteurs les mieux étayés.
    if (places.length) nodes.splice(analysis.secteurs.some((s) => s.indices.length >= 3) ? 6 : 5, 0, el('div', {}, el('h3', {}, 'Peu analysés, près d’or connu'),
      el('p', {}, 'En bleu sur la carte, avec une lettre : presque aucune analyse ici, mais de l’or connu tout près. Des pistes à explorer, moins sûres que les secteurs.'),
      places.map((p) => button(`Endroit ${p.id} · or connu à ${formatDistance(p.or_connu_m)}, dans ${p.cotes} directions sur 8${p.mine_m ? ' · mine tout près' : ''}${noGrant(p)}`, () => openSector(p.id), 'choix'))));
    nodes.push(el('h3', {}, 'Ce que vaut cette analyse'),
      ...analysis.controle.verdicts.map((v) => el('p', {}, el('strong', {}, `${v.titre} : `), v.texte)),
      el('p', { className: 'petit' }, analysis.regle));
    return nodes.filter(Boolean);
  });
}

// --- Cahier des analyses --------------------------------------------------------------------------
// La page de chaque zone est écrite sur le PC (gold/cahier.py) et rangée avec ses données : tout se lit sans réseau.

async function zoneLot(key) {
  if (key === currentZoneKey) return currentLot;
  return JSON.parse(await (await readData(zoneView(currentVersion, key), 'lot')).text());
}

// Lieux d'une page où partir sans titre accordé : secteurs, endroits peu analysés et départs proposés.
const openStarts = (page) => [...page.sans_titre, ...(page.propositions || []).filter((p) => p.ouvert).map((p) => p.id)];

function cahierOrder(a, b) {
  // Accès d'abord : les zones où l'on peut partir d'un lieu sans titre accordé, les mieux étayées en tête.
  return (b.sans_titre_forts - a.sans_titre_forts) || (openStarts(b).length - openStarts(a).length) || (b.forts - a.forts);
}

function cahierLine(page) {
  const many = (n, one, more) => `${n || 'aucun'} ${n > 1 ? more : one}`;
  return `${many(page.secteurs, 'secteur', 'secteurs')}${page.forts ? `, dont ${page.forts} avec 3 indices ou plus` : ''}`
    + `${page.peu_analyses ? ` · ${many(page.peu_analyses, 'endroit peu analysé', 'endroits peu analysés')}` : ''}. `
    + (openStarts(page).length ? `Départ sans titre accordé : ${openStarts(page).join(', ')}.` : 'Un titre accordé à tous les points de départ, ou tout près.')
    + (page.html.includes('Autour du point donné') ? ' Contient la réponse sur votre point.' : '');
}

let cahierPages = null;                // { version, pages } : relire tous les lots prend une seconde ou deux

async function openCahier() {
  if (cahierPages?.version !== currentVersion.version) {
    notify('Lecture du cahier…');
    const pages = [];
    for (const zone of currentVersion.zones || [{ key: currentZoneKey, label: currentLot.zone.label }]) {
      try {
        const page = (await zoneLot(zone.key)).cahier;
        if (page) pages.push({ ...page, key: zone.key, label: zone.label });
      } catch (err) {
        notify(`Cahier illisible pour « ${zone.label} ».`);
      }
    }
    cahierPages = { version: currentVersion.version, pages: pages.sort(cahierOrder) };
    $('notification').hidden = true;
  }
  const { pages } = cahierPages;
  openPanel(() => [el('h2', {}, 'Cahier des analyses'),
    pages.length ? null : el('p', {}, 'Aucune analyse dans ces données.'),
    pages.length ? el('p', {}, `Toutes les zones analysées, lisibles sans réseau. En tête : celles où un départ n’a pas de titre accordé au ${formatDate(pages[0].titres_du)}. `
      + 'Ce n’est pas une autorisation : appeler le bureau des mines (Mining Registrar) et vérifier sur TENGRAPH.') : null,
    el('div', { className: 'dossier-liste' }, pages.map((page) => button([el('strong', {}, page.label), el('br'), el('span', { className: 'petit' }, cahierLine(page))],
      () => openCahierPage(page), 'choix')))].filter(Boolean));
}

function openCahierPage(page) {
  openPanel(() => {
    const body = el('div', { className: 'fiche-contenu cahier' });
    body.innerHTML = page.html;          // texte produit et échappé par Python (gold/cahier.py)
    const here = page.key === currentZoneKey;
    if (here) {
      for (const cell of body.querySelectorAll('td.n')) {
        const sector = sectorById(cell.textContent);
        if (sector) cell.replaceChildren(button(cell.textContent, () => openSector(sector.id), 'numero'));
      }
    }
    return [here ? el('p', { className: 'petit' }, 'Zone affichée : toucher un numéro du tableau pour ouvrir sa fiche.')
      : button('Voir cette zone sur la carte', () => switchZone(page.key), 'bouton-principal'),
    el('p', { className: 'petit' }, 'Sur l’image : numéro orange = secteur, lettre bleue = endroit peu analysé, cercle jaune = pas de titre accordé au départ, '
      + 'point jaune = où commencer, P jaune = départ proposé, croix rose = point que vous avez donné. Faire glisser l’image pour la voir en entier.'), body];
  });
}

// --- Zones fouillées ------------------------------------------------------------------------------
// Dessinées après la sortie, en touchant les coins. Rangées avec les traces : même envoi, même sauvegarde.

let zoneCorners = null;

function startZone() {
  closePanel();
  zoneCorners = [];
  visible.perso = true;
  applyVisibility();
  $('dessin').hidden = false;
  drawZone();
}

function stopZone() {
  zoneCorners = null;
  $('dessin').hidden = true;
  refreshTraceLayer(false);
}

function drawZone() {
  const count = zoneCorners.length;
  $('dessin-texte').textContent = count < 3
    ? `Toucher la carte à chaque coin de la zone fouillée (${count} ${count > 1 ? 'coins' : 'coin'}, 3 au moins).`
    : `${count} coins. Toucher la carte pour en ajouter, ou terminer.`;
  $('dessin-fin').disabled = count < 3;
  $('dessin-retour').disabled = !count;
  refreshTraceLayer(false);
}

function addZoneCorner(lonlat) {
  zoneCorners.push(lonlat);
  drawZone();
}

async function finishZone() {
  const corners = zoneCorners;
  if (!corners || corners.length < 3) return;
  zoneCorners = null;                  // un second toucher pendant l'écriture ne crée pas une zone en double
  const now = new Date().toISOString();
  const zone = { id: uid('zf'), zone: true, points: corners.map(([lon, lat]) => [lon, lat, Date.now()]), name: '', note: '',
    appareil: '', minutes: null, date: today(), started_at: now, updated_at: now, envoye: false };
  try {
    await dbSet(zone.id, zone, 'traces');
  } catch (err) {
    zoneCorners = corners;
    notify('Zone non enregistrée (téléphone plein ?) : libérer de la place puis réessayer.');
    return;
  }
  stopZone();
  await refreshPersoLayer();
  openZone(zone.id);
}

function zoneFeatures(zones) {
  const shape = (type, coordinates, id = '') => ({ type: 'Feature', properties: { id }, geometry: { type, coordinates } });
  const features = zones.map((z) => { const ring = z.points.map((p) => [p[0], p[1]]); return shape('Polygon', [[...ring, ring[0]]], z.id); });
  const corners = zoneCorners || [];
  if (corners.length === 2) features.push(shape('LineString', corners));
  if (corners.length > 2) features.push(shape('Polygon', [[...corners, corners[0]]]));
  return { type: 'FeatureCollection', features: features.concat(corners.map((p) => shape('Point', p))) };
}

function zoneTitle(zone) {
  return zone.name || `Zone fouillée le ${formatDate(zone.date)}`;
}

function zoneAt(lonlat) {
  return (savedTraces || []).filter((t) => t.zone && pointInRing(lonlat, t.points.map((p) => [p[0], p[1]])));
}

async function openZone(id) {
  const zone = await openRecord(id, 'traces');
  if (!zone) return;
  let typing = null;
  const save = async () => {
    clearTimeout(typing);
    if (pendingSave === save) pendingSave = null;
    if (zone.supprime) return;
    zone.updated_at = new Date().toISOString();
    zone.envoye = false;
    try {
      await dbSet(zone.id, zone, 'traces');
    } catch (err) {
      notify('Zone non enregistrée (téléphone plein ?) : libérer de la place puis réessayer.');
      return;
    }
    await refreshPersoLayer();
  };
  const field = (key, props, label) => {
    const input = el(key === 'note' ? 'textarea' : 'input', props, key === 'note' ? zone[key] : undefined);
    input.addEventListener('input', () => {
      zone[key] = key === 'minutes' ? (input.value === '' ? null : Math.max(0, Math.round(Number(input.value) || 0))) : input.value;
      savedTraces = (savedTraces || []).map((t) => (t.id === zone.id ? { ...zone, envoye: false } : t));      // liste du journal
      clearTimeout(typing);
      pendingSave = save;
      typing = setTimeout(save, 500);
    });
    return [el('label', {}, label), input];
  };
  openPanel(() => [el('p', { className: 'fiche-type' }, 'Zone fouillée'), el('h2', {}, zoneTitle(zone)),
    el('p', { className: 'petit' }, 'Avec vos trouvailles posées dedans, elle servira à voir de quel côté l’or se trouve. Privé : rien ne part sans votre envoi.'),
    ...field('name', { type: 'text', value: zone.name, placeholder: 'Nom (facultatif)' }, 'Nom'),
    ...field('date', { type: 'date', value: zone.date }, 'Date'),
    ...field('minutes', { type: 'number', min: 0, inputMode: 'numeric', value: zone.minutes ?? '' }, 'Durée de recherche (minutes)'),
    ...field('appareil', { type: 'text', value: zone.appareil, placeholder: 'Ex. GPX 6000, disque 11 pouces' }, 'Appareil et disque'),
    ...field('note', { rows: 3, placeholder: 'Ex. partie non fouillée, végétation, sol' }, 'Note'),
    el('div', { className: 'ligne-boutons' }, button('Supprimer la zone', async () => {
      if (!confirm('Supprimer cette zone fouillée du téléphone ?')) return;
      clearTimeout(typing);
      if (pendingSave === save) pendingSave = null;
      zone.supprime = true;
      await dbDelete(zone.id, 'traces');
      await refreshPersoLayer();
      closePanel();
    }, 'bouton-danger'))]);
}
