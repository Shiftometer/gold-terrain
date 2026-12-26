/* Gold Terrain — grande carte : tout l'État en fond, toutes les zones étudiées posées dessus, noms de lieux.
   Chargé avant app.js, dont il emploie les petites aides au moment de l'appel. Les fonds sont préparés sur le PC
   (gold/terrain_region.py) et partagés par toutes les zones : fichiers « region/… » de la publication. */
'use strict';

const STATE_BOUNDS = [[108, -39], [134, -10]];
const DETAIL_ZOOM = 9;                 // à partir d'ici, l'image fine des zones voisines est chargée
const HERE_ZOOM = 10.5;                // à partir d'ici, on propose d'ouvrir la zone sous les yeux
const REGION_MAP_DETAIL = 10;          // en dessous, les tuiles de la carte couvrent tout l'État
const AWAY = 'Tuile hors couverture';
const SEA_COLOR = '#08101e';           // le large, sans image (SEA dans gold/terrain_region.py)

let region = null;                     // { names, zones, titres_du, pointer } ; null pour une publication sans grande carte
const clipBoxes = new Map();           // image de zone → son rectangle : hors de lui, ses tuiles sont un aplat beige

const inBox = (box, [lon, lat]) => lon >= box[0] && lon <= box[2] && lat >= box[1] && lat <= box[3];
const boxCentre = (box) => [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];

async function loadRegion(fullPointer) {
  region = null;
  clipBoxes.clear();
  const pointer = zoneView(fullPointer, 'region');
  const names = Object.keys(pointer.files);
  if (!names.length) return;
  let index;
  try {
    index = JSON.parse(await (await readData(pointer, 'zones')).text());
  } catch (err) {
    if (!(err instanceof MissingData)) throw err;
    lostFiles.push('region/zones');               // la zone ouverte marche sans la grande carte
    return;
  }
  const opened = ['zones'];
  for (const name of names) if (name !== 'zones' && await openImage(`region-${name}`, pointer, name)) opened.push(name);
  region = { ...index, names: opened, pointer: fullPointer };
}

// --- Découpe des images de zone au bord -----------------------------------------------------------

function tileWindow(box, z, x, y) {
  // Partie de la tuile (en pixels, 0 à 256) couverte par le rectangle ; null si la tuile y est tout entière.
  const n = 2 ** z;
  const px = (lon) => ((lon + 180) / 360 * n - x) * 256;
  const py = (lat) => ((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n - y) * 256;
  const [left, top, right, bottom] = [px(box[0]), py(box[3]), px(box[2]), py(box[1])].map((v) => Math.min(256, Math.max(0, v)));
  return left === 0 && top === 0 && right === 256 && bottom === 256 ? null : [left, top, right - left, bottom - top];
}

async function clipTile(response, url) {
  const [, name, z, x, y] = /^pmtiles:\/\/(.+)\.pmtiles\/(\d+)\/(\d+)\/(\d+)$/.exec(url) || [];
  const box = clipBoxes.get(name);
  if (!region || !box || typeof createImageBitmap !== 'function') return response;
  const part = tileWindow(box, +z, +x, +y);
  if (!part) return response;
  const image = await createImageBitmap(new Blob([response.data]));
  const canvas = el('canvas', { width: 256, height: 256 });
  if (part[2] > 0 && part[3] > 0) {
    const ctx = canvas.getContext('2d');
    ctx.beginPath();
    ctx.rect(...part);
    ctx.clip();
    ctx.drawImage(image, 0, 0, 256, 256);
  }
  image.close?.();
  return { ...response, data: await createImageBitmap(canvas) };
}

// --- Fond et noms de lieux ------------------------------------------------------------------------

const PLACE_LABEL = { font: '600 22px sans-serif', color: '#1d1b16', halo: 'rgba(255,255,255,0.92)' };
const LAKE_LABEL = { font: 'italic 20px sans-serif', color: '#124f78', halo: 'rgba(255,255,255,0.85)' };
const ZONE_LABEL = { font: 'bold 22px sans-serif', color: '#1d1b16', box: '#ffb300' };

function textImage(lines, { font, color, halo, box }) {
  // Texte dessiné : la carte hors ligne n'embarque pas de police.
  const canvas = el('canvas', { width: 1, height: 1 });
  let ctx = canvas.getContext('2d');
  ctx.font = font;
  const width = Math.ceil(Math.max(...lines.map((line) => ctx.measureText(line).width))) + 16;
  const height = lines.length * 26 + 10;
  Object.assign(canvas, { width, height });
  ctx = canvas.getContext('2d');
  Object.assign(ctx, { font, textAlign: 'center', textBaseline: 'middle', lineJoin: 'round' });
  if (box) {
    ctx.fillStyle = box;
    ctx.fillRect(1, 1, width - 2, height - 2);
    ctx.strokeStyle = '#3b2a00';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, height - 2);
  }
  lines.forEach((line, i) => {
    const at = [line, width / 2, 18 + i * 26];
    if (halo) {
      ctx.strokeStyle = halo;
      ctx.lineWidth = 6;
      ctx.strokeText(...at);
    }
    ctx.fillStyle = color;
    ctx.fillText(...at);
  });
  return ctx.getImageData(0, 0, width, height);
}

function drawMissingImage(map, id) {
  const [, kind, text] = /^(nom|lac|titre):(.+)$/s.exec(id) || [];
  if (kind && !map.hasImage(id)) map.addImage(id, textImage([text], { nom: PLACE_LABEL, lac: LAKE_LABEL, titre: TITLE_LABEL }[kind]), { pixelRatio: 2 });
}

function addRegionBase(style, names) {
  // Images larges sous l'image fine de la zone ; noms de lieux par-dessus les routes.
  for (const name of ['satellite-etat', 'satellite-region']) {
    if (!names.includes(name)) continue;
    style.sources[name] = { type: 'raster', url: `pmtiles://region-${name}.pmtiles`, tileSize: 256 };
    style.layers.push({ id: name, type: 'raster', source: name, layout: { visibility: 'none' } });
  }
}

const NAME_LAYERS = [
  { id: 'noms-lacs', type: 'symbol', source: 'fond', 'source-layer': 'water', filter: ['all', ['==', ['geometry-type'], 'Point'], ['has', 'name']],
    layout: { 'icon-image': ['concat', 'lac:', ['get', 'name']], 'icon-padding': 12 } },
  { id: 'noms', type: 'symbol', source: 'fond', 'source-layer': 'places', filter: ['all', ['==', ['get', 'kind'], 'locality'], ['has', 'name']],
    layout: { 'icon-image': ['concat', 'nom:', ['get', 'name']], 'symbol-sort-key': ['-', 0, ['coalesce', ['get', 'population_rank'], 0]] } },
];

// --- Titres miniers de tout l'État -----------------------------------------------------------------
// Préparés par gold/terrain_titres.py. Accordé (« live ») : couleurs chaudes et hachures. En attente (« pending ») :
// couleurs froides, sans hachures, contour pointillé. Aucune des deux n'est une autorisation.

const TITLE_LABEL = { font: '600 18px sans-serif', color: '#ffffff', halo: 'rgba(20,16,30,0.85)' };
const TITLE_COLORS = { accorde: { M: '#ff3b5c', P: '#ff4fd0', E: '#b14dff', special: '#1d1b16', autre: '#b8bec9' },
  attente: { M: '#a9c7ff', P: '#19e3c2', E: '#45b4ff', special: '#1d1b16', autre: '#b8bec9' } };
const TITLE_KINDS = { M: 'Bail minier', P: 'Permis de prospection', E: 'Permis d’exploration', special: 'Terrain fermé', autre: 'Autre titre (route, eau, installations…)' };
const TITLE_LAYERS = ['titres-etat-fond', 'titres-etat-hachures', 'titres-etat', 'titres-etat-attente', 'titres-etat-nom'];
const hasStateTitles = () => !!region?.names.includes('titres');

function hatch(color) {
  // Rayures obliques qui se raccordent d'un carreau à l'autre.
  const canvas = el('canvas', { width: 24, height: 24 });
  const ctx = canvas.getContext('2d');
  Object.assign(ctx, { strokeStyle: color, lineWidth: 3.2 });
  for (const x of [-24, 0, 24]) { ctx.beginPath(); ctx.moveTo(x - 2, 26); ctx.lineTo(x + 26, -2); ctx.stroke(); }
  return ctx.getImageData(0, 0, 24, 24);
}

function addStateTitles(map) {
  if (!hasStateTitles()) return;
  const waiting = ['==', ['get', 'statut'], 'attente'];
  const byType = (colors) => ['match', ['get', 'type'], ...Object.entries(colors).filter(([k]) => k !== 'autre').flat(), colors.autre];
  const color = ['case', waiting, byType(TITLE_COLORS.attente), byType(TITLE_COLORS.accorde)];
  for (const type of ['M', 'P', 'E']) map.addImage(`hachures-${type}`, hatch(TITLE_COLORS.accorde[type]), { pixelRatio: 2 });
  const closed = ['==', ['get', 'type'], 'special'];       // terrain fermé par l'État : reste sombre de près
  const layer = (id, type, props) => map.addLayer({ id, type, source: 'titres-etat', 'source-layer': 'titres', ...props });
  const width = ['interpolate', ['linear'], ['zoom'], 7, 0.5, 11, 1.4, 15, 2.6];
  map.addSource('titres-etat', { type: 'vector', url: 'pmtiles://region-titres.pmtiles' });
  // De près, la couleur s'efface pour laisser voir le terrain ; le contour reste.
  // Un titre accordé se dessine par-dessus une demande au même endroit : c'est lui qui compte pour l'accès.
  layer('titres-etat-fond', 'fill', { layout: { 'fill-sort-key': ['case', waiting, 0, 1] }, paint: { 'fill-color': color, 'fill-antialias': false,
    'fill-opacity': ['interpolate', ['linear'], ['zoom'], 6, ['case', closed, 0.5, waiting, 0.3, 0.4],
      11, ['case', closed, 0.5, waiting, 0.14, 0.24], 14, ['case', closed, 0.5, waiting, 0.05, 0.09]] } });      // les demandes se superposent souvent
  layer('titres-etat-hachures', 'fill', { minzoom: 8.5, filter: ['all', ['!', waiting], ['in', ['get', 'type'], ['literal', ['M', 'P', 'E']]]],
    paint: { 'fill-pattern': ['concat', 'hachures-', ['get', 'type']], 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.55, 12, 0.4, 15, 0.22] } });
  layer('titres-etat', 'line', { filter: ['!', waiting], paint: { 'line-color': color, 'line-width': width } });
  layer('titres-etat-attente', 'line', { filter: waiting, minzoom: 8, paint: { 'line-color': color, 'line-width': width, 'line-dasharray': [2, 2] } });
  // Le nom du titre accordé se place d'abord : sinon « (pending) » s'écrirait au milieu d'un terrain accordé.
  layer('titres-etat-nom', 'symbol', { minzoom: 11.5, layout: { 'symbol-sort-key': ['case', waiting, 1, 0], 'icon-image': ['concat', 'titre:', ['get', 'id'],
    ['case', closed, '', waiting, ' (pending)', ' (live)']], 'icon-padding': 20 } });
}

function stateTitleInfo(p) {
  if (p.type === 'special') {
    return el('div', { className: 'carte-info' }, el('strong', {}, p.id), el('br'),
      el('span', { className: 'petit' }, `${p.titulaire} Appeler le bureau des mines (Mining Registrar) avant d’y aller.`));
  }
  const waiting = p.statut === 'attente';
  const dates = titleDates(p);
  return el('div', { className: 'carte-info' }, el('strong', {}, p.id), ` — ${TITLE_KINDS[p.type]}, ${waiting ? 'en attente (pending)' : 'accordé (live)'}`,
    el('br'), el('span', { className: 'src' }, `${waiting ? 'Demandeur' : 'Titulaire'} : ${p.titulaire || 'non indiqué'}${/particulier/.test(p.titulaire || '') ? ' (nom sur TENGRAPH)' : ''}`),
    ...(dates ? [el('br'), el('span', { className: 'petit' }, dates)] : []),
    el('br'), el('span', { className: 'petit' }, waiting ? 'Pas encore accordé : appeler le bureau des mines (Mining Registrar) avant d’y aller.'
      : `Il faut l’accord écrit du titulaire${p.type === 'E' ? ', ou un permis 40E' : ''}.`));
}

const UNKNOWN_LAND = 'Cette carte ne connaît ni les terres et sites aborigènes, ni toutes les réserves, ni les terrains privés : le demander au bureau des mines (Mining Registrar).';

function closedLandsHere(lonlat) {
  // Calculé, pas lu à l'écran : l'avertissement reste même si les titres sont décochés ou l'endroit hors de la vue.
  const seen = new Map();
  for (const land of region?.fermes || []) if (pointInRing(lonlat, land.contour) && !(land.trous || []).some((hole) => pointInRing(lonlat, hole))) seen.set(land.id, land);
  return [...seen.values()].map((land) => stateTitleInfo({ type: 'special', ...land }));
}

function stateTitlesHere(lonlat) {
  // Lus sur la carte affichée : ils n'existent pas ailleurs dans l'appli pour les endroits hors des zones étudiées.
  const at = mapInstance.project(lonlat);
  const { width, height } = mapInstance.getCanvas().getBoundingClientRect();
  const readable = visible.titres && mapInstance.getZoom() >= 5 && at.x >= 0 && at.y >= 0 && at.x <= width && at.y <= height && mapInstance.isSourceLoaded('titres-etat');
  if (!readable) return [el('p', { className: 'avertissement' }, 'Titres miniers illisibles ici : afficher la couche « Titres miniers », centrer la carte sur cet endroit, puis le toucher.')];
  const seen = new Map();
  for (const f of mapInstance.queryRenderedFeatures(at, { layers: ['titres-etat-fond'] })) if (f.properties.type !== 'special') seen.set(f.properties.id, f.properties);
  const list = [...seen.values()].sort((a, b) => a.statut.localeCompare(b.statut));
  return list.length ? list.map(stateTitleInfo)
    : [el('p', {}, `Aucun titre du relevé du ${formatDate(region.titres_du)} ne touche ce point. Ce n’est pas une autorisation : le terrain peut être privé ou réservé. Vérifier sur TENGRAPH le jour même.`)];
}

// --- Anciens puits, grattages, tranchées et déblais ------------------------------------------------
// Inventaire de l'État relevé sur place (gold/terrain_ouvrages.py). Les puits sont une case à part : c'est un danger.

const WORKING_COLORS = { puits: '#ff2d2d', tranchee: '#ff9d3c', grattage: '#ffe08a', deblais: '#c9a27e' };
const DANGER_ZOOM = 10;               // premières tuiles de gold/terrain_ouvrages.py : un danger se voit dès l'ouverture d'une zone
const hasWorkings = () => !!region?.names.includes('ouvrages');

function addWorkings(map) {
  $('legende-puits').hidden = $('legende-ouvrages').hidden = true;
  if (!hasWorkings()) return;
  map.addSource('ouvrages', { type: 'vector', url: 'pmtiles://region-ouvrages.pmtiles' });
  const danger = ['==', ['get', 'genre'], 'puits'];
  const layer = (id, filter, minzoom, radius) => map.addLayer({ id, type: 'circle', source: 'ouvrages', 'source-layer': 'ouvrages', filter, minzoom,
    paint: { 'circle-color': ['match', ['get', 'genre'], ...Object.entries(WORKING_COLORS).flat(), '#ffffff'],
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, radius[0], 13, radius[1], 16, radius[2]],
      'circle-stroke-color': '#2b1408', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 0.3, 14, 1] } });
  layer('ouvrages', ['!', danger], 10.5, [1.2, 2.4, 5]);
  layer('puits', danger, DANGER_ZOOM, [1.6, 3.2, 6.5]);
  map.on('zoomend', showWorkingsLegend);
}

function showWorkingsLegend() {
  $('legende-puits').hidden = !hasWorkings() || !visible.puits;
  $('legende-puits').classList.toggle('loin', !!mapInstance && mapInstance.getZoom() < DANGER_ZOOM);
  $('legende-ouvrages').hidden = !hasWorkings() || !visible.ouvrages;
}

function workingInfo(p) {
  const facts = [p.profondeur ? `Profondeur relevée : ${p.profondeur}.` : 'Profondeur non relevée.', p.or ? 'Métal noté : or.' : '',
    p.annee ? `Vu sur place en ${p.annee} par l’État.` : ''].filter(Boolean);
  return [el('p', { className: 'fiche-type' }, 'Ancien ouvrage minier'), el('h2', {}, p.nom), el('p', {}, facts.join(' ')),
    p.genre === 'puits' ? el('p', { className: 'avertissement' }, 'Danger : rester loin du bord, le sol peut céder. Il a pu être rebouché, ou s’ouvrir davantage, depuis la visite.')
      : el('p', {}, 'Quelqu’un a creusé ici. Cela ne dit pas qu’il y a trouvé de l’or.'),
    el('p', { className: 'petit' }, 'Inventaire incomplet : un endroit sans point peut avoir des puits ouverts.'),
    el('p', { className: 'src' }, '© State of Western Australia (Department of Mines, Petroleum and Exploration), Abandoned Mine Features, CC BY 4.0')];
}

// --- Mines d'or, roches et vallées anciennes -------------------------------------------------------
// Cartes de l'État préparées par gold/terrain_geologie.py. Une mine connue ne dit pas qu'il reste de l'or.

const MINE_KINDS = {
  pepites: { label: 'Zone à pépites déclarée', color: '#fff200' },
  ancienne: { label: 'Mine d’or historique', color: '#a5531a' },
  active: { label: 'Mine d’or en activité', color: '#ff3b5c' },
  mine: { label: 'Autre mine d’or', color: '#c9c2b4' },
  indice: { label: 'Indice d’or', color: '#ffffff' },
};
const ROCKS = {
  volcanique: { label: 'Volcanique sombre (basalte, gabbro)', color: '#2f8f55' },
  ultramafique: { label: 'Ultramafique (komatiite)', color: '#6a3d9a' },
  claire: { label: 'Volcanique claire', color: '#e8c547' },
  sediment: { label: 'Sédiments anciens', color: '#c9905e' },
  fer: { label: 'Fer rubané, chert', color: '#a32a16' },
  granite: { label: 'Granite et gneiss', color: '#f4a6b7' },
  filon: { label: 'Filon plus jeune (dolérite)', color: '#1f4e79' },
  autre: { label: 'Autre', color: '#8f8f8f' },
};
const VALLEY_COLOR = '#2aa7e0';
const COVERED_COLORS = ['rgba(62,57,52,0.62)', '#ffe9b0'];      // voile sombre semé de points clairs, le signe habituel du sable
const hasRocks = (name) => !!region?.names.includes(name);
const kindColors = (kinds, key) => ['match', ['get', key], ...Object.entries(kinds).flatMap(([k, v]) => [k, v.color]), '#8f8f8f'];
const GSWA = '© State of Western Australia (Department of Mines, Petroleum and Exploration)';

function dots([veil, dot]) {
  // Points en quinconce qui se raccordent d'un carreau à l'autre.
  const canvas = el('canvas', { width: 24, height: 24 });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, 24, 24);
  ctx.fillStyle = dot;
  for (const [x, y] of [[6, 6], [18, 18]]) { ctx.beginPath(); ctx.arc(x, y, 2.4, 0, 2 * Math.PI); ctx.fill(); }
  return ctx.getImageData(0, 0, 24, 24);
}

function addRocks(map) {
  map.addImage('points-sable', dots(COVERED_COLORS), { pixelRatio: 2 });
  for (const [name, color] of [['geologie', kindColors(ROCKS, 'famille')], ['vallees', VALLEY_COLOR], ['recouvert', null]]) {
    if (!hasRocks(name)) continue;
    map.addSource(name, { type: 'vector', url: `pmtiles://region-${name}.pmtiles` });
    map.addLayer({ id: name, type: 'fill', source: name, 'source-layer': name, layout: { visibility: 'none' }, paint: { ...(color ? { 'fill-color': color } : { 'fill-pattern': 'points-sable' }), 'fill-antialias': false } });
  }
}

function addMines(map) {
  if (!hasRocks('mines')) return;
  map.addSource('mines', { type: 'vector', url: 'pmtiles://region-mines.pmtiles' });
  const nugget = ['==', ['get', 'genre'], 'pepites'];
  const faint = ['==', ['get', 'genre'], 'indice'];
  const size = (a, b, c) => ['case', nugget, a, faint, c, b];
  map.addLayer({ id: 'mines', type: 'circle', source: 'mines', 'source-layer': 'mines', layout: { visibility: 'none' },
    paint: { 'circle-color': kindColors(MINE_KINDS, 'genre'), 'circle-stroke-color': '#1d1b16', 'circle-stroke-width': ['case', nugget, 2, 1],
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, size(3, 1.6, 0.8), 11, size(5.5, 3.4, 2), 15, size(9, 6.5, 4.5)] } });
}

// --- Or trouvé par les compagnies, sur toute la région ----------------------------------------------
// Tuiles préparées par gold/terrain_or.py. Dans la zone ouverte, la couche détaillée de la zone prend le relais en surface.

const HOLE_CLASSES = [
  { from: 1000, label: '1 g/t et plus', color: '#ff2fa0' },
  { from: 100, label: '0,1 à 1 g/t', color: '#ff9fd2' },
  { from: 0, label: 'moins de 0,1 g/t', color: '#6d6a73' },
];
const number = (key) => ['to-number', ['get', key], 0];
const goldText = (ppb) => (ppb >= 1000 ? `${(ppb / 1000).toLocaleString('fr-FR', { maximumSignificantDigits: 2 })} g/t` : `${ppb.toLocaleString('fr-FR')} ppb`);

function addCompanyGold(map, lot) {
  if (hasRocks('sondages')) {
    map.addSource('sondages', { type: 'vector', url: 'pmtiles://region-sondages.pmtiles' });
    map.addLayer({ id: 'sondages', type: 'circle', source: 'sondages', 'source-layer': 'sondages', minzoom: 10, layout: { visibility: 'none' },
      paint: { 'circle-color': ['step', number('m'), HOLE_CLASSES[2].color, HOLE_CLASSES[1].from, HOLE_CLASSES[1].color, HOLE_CLASSES[0].from, HOLE_CLASSES[0].color],
        'circle-stroke-color': '#1d1b16', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 0.2, 14, 0.8],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 1.4, 13, 2.6, 16, 6] } });
  }
  if (hasRocks('or-surface')) {
    map.addSource('or-surface', { type: 'vector', url: 'pmtiles://region-or-surface.pmtiles' });
    // La couche détaillée de la zone déborde de son cadre de 0,02° (MARGIN_DEG dans gold/surface_gold.py).
    const [w, s, e, n] = lot.zone.bbox.map((v, i) => v + (i < 2 ? -0.02 : 0.02));
    map.addLayer({ id: 'or-surface', type: 'circle', source: 'or-surface', 'source-layer': 'or-surface', minzoom: 8, layout: { visibility: 'none' },
      ...(lot.layers?.vectors?.or_surface ? { filter: ['!', ['within', { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }]] } : {}),
      paint: { 'circle-color': ['step', number('v'), SURFACE_CLASSES[1].color, SURFACE_CLASSES[0].from, SURFACE_CLASSES[0].color],
        'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 0.4, 14, 1],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, ['step', number('v'), 1.2, 250, 2], 13, ['step', number('v'), 3, 250, 4.5], 16, ['step', number('v'), 6, 250, 8]] } });
  }
}

function companyGoldInfo(layer, p, lonlat) {
  const source = el('p', { className: 'src' }, `${GSWA}, WAMEX Geochem, CC BY 4.0. Résultats fournis par les compagnies, non contrôlés par l’administration : une unité peut être fausse.`);
  const several = Number(p.n) || 1;
  if (layer === 'sondages') {
    const near = Number(p.s) || 0;
    return [el('p', { className: 'fiche-type' }, 'Sondages d’une compagnie'), el('h2', {}, `Au plus ${goldText(Number(p.m) || 0)}`),
      el('p', {}, `${several > 1 ? `Le plus riche des ${several} trous regroupés ici` : 'Un trou ici'}. Valeur la plus haute sur toute sa longueur, souvent à plusieurs dizaines de mètres de fond.`),
      el('p', {}, near ? `Dans ses premiers mètres : ${goldText(near)}.` : 'Rien de mesuré dans ses premiers mètres.'),
      el('p', {}, 'Un détecteur n’atteint pas cette profondeur. Un sondage riche dit qu’il y a de l’or dans la roche du coin, pas qu’il y a des pépites en surface.'),
      el('p', { className: 'petit' }, formatCoords(lonlat)), source];
  }
  return [el('p', { className: 'fiche-type' }, 'Or analysé en surface'), el('h2', {}, goldText(Number(p.v))),
    el('p', {}, `${p.t === 'sol' ? 'Sol, sans doute' : 'Sol ou roche : le fichier ne le dit pas'}. ${several > 1 ? `Le plus riche des ${several} prélèvements de plus de 50 ppb regroupés ici.` : 'Un seul prélèvement.'}`),
    el('p', {}, 'Mesure de laboratoire, souvent sur de l’or trop fin pour un détecteur : ce n’est pas une pépite.'),
    el('p', { className: 'petit' }, `${formatCoords(lonlat)}${p.r ? ` · rapport WAMEX ${p.r}` : ''}. Seules les valeurs de 50 ppb et plus sont montrées ici ; un endroit sans point a pu donner moins, ou n’a jamais été analysé.`), source];
}

function showRocksLegend() {
  const chips = (title, kinds, shape) => [el('strong', {}, title), ...Object.values(kinds).map((k) => {
    const chip = el('i', { className: shape });
    chip.style.background = k.color;
    return el('span', {}, chip, k.label);
  })];
  const parts = [
    ...(visible.sondages && hasRocks('sondages') ? chips('Sondages (or au plus fort)', HOLE_CLASSES, 'pastille') : []),
    ...(visible.mines && hasRocks('mines') ? chips('Or connu', MINE_KINDS, 'pastille') : []),
    ...(visible.vallees && hasRocks('vallees') ? chips('Rivières disparues', { v: { label: 'Grande vallée ancienne, comblée', color: VALLEY_COLOR } }, 'carre') : []),
    ...(visible.recouvert && hasRocks('recouvert') ? chips('Peu favorable', { r: { label: 'Terrain recouvert : sable, dunes, lacs salés', color: `radial-gradient(${COVERED_COLORS[1]} 30%, transparent 35%) 0 0 / 6px 6px #5f5a55` } }, 'carre') : []),
    ...(visible.geologie && hasRocks('geologie') ? chips('Roches', ROCKS, 'carre') : [])];
  $('legende-roches').hidden = !parts.length;
  $('legende-roches').replaceChildren(...parts);
}

function mineInfo(p) {
  const nugget = p.genre === 'pepites';
  return [el('p', { className: 'fiche-type' }, MINE_KINDS[p.genre].label), el('h2', {}, p.nom || 'Sans nom'),
    p.etat ? el('p', {}, `État noté dans le registre : ${p.etat}.`) : null,
    el('p', {}, nugget ? 'L’État note ici du grattage, du lavage à sec ou de l’or alluvial. C’est l’indice le plus direct pour des pépites, même si une partie a déjà été ramassée.'
      : p.genre === 'indice' ? 'De l’or a été signalé ici. Cela ne dit ni combien, ni s’il en reste.'
        : 'Autour de Leinster et de Kalgoorlie, environ 8 zones à pépites déclarées sur 10 sont à moins de 2 km d’une mine historique.'),
    el('p', { className: 'avertissement' }, 'La position est celle du site, pas ses limites. Presque toutes les mines sont sous titre accordé : vérifier les titres ici, et ne jamais entrer sur un chantier.'),
    el('p', { className: 'src' }, `${GSWA}, MINEDEX, CC BY 4.0`)];
}

// Expérience 4 du labo : 3 lieux à pépites déclarés sur 230 y tombent, pour 27 % du terrain (gold/terrain_recouvert.py).
const COVERED_TEXT = 'Terrain recouvert : plaine de sable, dunes ou lac salé. Presque aucun lieu à pépites n’y est déclaré, sur plus d’un quart de la région : à garder pour la fin. '
  + 'Cela ne prouve pas qu’il n’y a pas d’or : on cherche peu sous le sable, et le détecteur n’atteint pas ce qui est trop profond.';
const COVERED_EDGE = 'Au bord d’un terrain recouvert (sable, dunes ou lac salé), peu favorable. À moins de 300 m d’une limite, la carte de l’État est trop grossière pour trancher : regarder le sol sur place.';

function coveredNote(id) {
  // Calculé sur le PC pour chaque départ : l'avertissement reste même si la couche est décochée.
  const start = region?.zones.find((z) => z.key === currentZoneKey)?.departs.find((d) => String(d.id) === String(id));
  return { oui: COVERED_TEXT, bord: COVERED_EDGE }[start?.sol] || '';
}

function rocksHere(lonlat) {
  // Lu sur la carte affichée : rien à dire si la couche n'est pas cochée.
  const at = mapInstance.project(lonlat);
  const under = (name) => (visible[name] && mapInstance.getLayer(name) ? mapInstance.queryRenderedFeatures(at, { layers: [name] })[0]?.properties : null);
  const rock = under('geologie');
  const valley = under('vallees');
  const covered = under('recouvert');
  if (!rock && !valley && !covered) return [];
  return [el('h3', {}, 'Sous-sol'), rock ? el('p', {}, `${(ROCKS[rock.famille] || ROCKS.autre).label}.`) : null,
    valley ? el('p', {}, 'Grande vallée ancienne : une rivière disparue, comblée de sable, d’argile et de calcaire. Si de l’or y est, il est souvent trop profond pour un détecteur ; ses bords sont plus intéressants que son milieu.') : null,
    covered ? el('p', {}, COVERED_TEXT) : null,
    el('p', { className: 'petit' }, `Carte au 1:500 000 : juste pour un secteur, pas au pas près. ${GSWA}, CC BY 4.0`)].filter(Boolean);
}

// --- Zones étudiées -------------------------------------------------------------------------------

const zoneTitleLines = (label) => {
  const cut = label.indexOf(', ');
  return cut < 0 ? [label] : [label.slice(0, cut), label.slice(cut + 2)];
};
const shortZone = (label) => label.replace(/ \(.*\)$/, '');

function addRegionLayers(map) {
  addCompanyGold(map, currentLot);
  addWorkings(map);
  addMines(map);
  addTopLayer(map);
  if (!region) return;                   // sans région, pas de classement non plus
  const { zones } = region;
  const collection = (features) => ({ type: 'geojson', data: { type: 'FeatureCollection', features } });
  const ring = ([w, s, e, n]) => [[[w, s], [e, s], [e, n], [w, n], [w, s]]];
  map.addSource('zones', collection(zones.map((z) => ({ type: 'Feature', properties: { id: z.key, ici: z.key === currentZoneKey },
    geometry: { type: 'Polygon', coordinates: ring(z.bbox) } }))));
  map.addLayer({ id: 'zones-ombre', type: 'line', source: 'zones', paint: { 'line-color': '#1d1b16', 'line-opacity': 0.6, 'line-width': 4.5 } });
  map.addLayer({ id: 'zones', type: 'line', source: 'zones',
    paint: { 'line-color': ['case', ['get', 'ici'], '#ffffff', SECTOR_COLOR], 'line-width': 2.4 } });
  const centres = zones.map((z) => ({ type: 'Feature', properties: { id: z.key }, geometry: { type: 'Point', coordinates: boxCentre(z.bbox) } }));
  map.addSource('zones-centre', collection(centres));
  map.addLayer({ id: 'zones-point', type: 'circle', source: 'zones-centre', maxzoom: DETAIL_ZOOM, filter: ['!=', ['get', 'id'], currentZoneKey],
    paint: { 'circle-radius': 6, 'circle-color': SECTOR_COLOR, 'circle-stroke-color': '#1d1b16', 'circle-stroke-width': 2 } });
  // Départs des autres zones : ceux de la zone ouverte ont déjà leurs épingles et leurs numéros.
  map.addSource('zones-departs', collection(zones.filter((z) => z.key !== currentZoneKey).flatMap((z) => z.departs.map((d) => ({
    type: 'Feature', properties: { zone: z.key, id: `${z.key} ${d.id}`, lieu: d.id, genre: d.genre, indices: d.indices },
    geometry: { type: 'Point', coordinates: [d.lon, d.lat] } })))));
  map.addLayer({ id: 'zones-departs', type: 'circle', source: 'zones-departs', minzoom: DETAIL_ZOOM,
    paint: { 'circle-color': ['match', ['get', 'genre'], 'peu', PLACE_COLOR, 'propose', '#ffe14a', SECTOR_COLOR],
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 3, 14, 8], 'circle-stroke-color': '#3b2a00', 'circle-stroke-width': 1.5 } });
  for (const z of zones) map.addImage(`zone:${z.key}`, textImage(zoneTitleLines(shortZone(z.label)), ZONE_LABEL), { pixelRatio: 2 });
  map.addLayer({ id: 'zones-nom', type: 'symbol', source: 'zones-centre', maxzoom: HERE_ZOOM + 0.5,
    layout: { 'icon-image': ['concat', 'zone:', ['get', 'id']], 'icon-anchor': 'bottom', 'icon-offset': [0, -10] } });
  if (map.getLayer('top')) map.moveLayer('top');        // un départ au même endroit cacherait le numéro
}

async function showNeighbours(map) {
  // Image fine des autres zones, lue seulement quand elles sont à l'écran.
  if (!region || map.getZoom() < DETAIL_ZOOM) return;
  const view = map.getBounds();
  for (const z of region.zones) {
    const [w, s, e, n] = z.bbox;
    const id = `${z.key}-satellite`;
    if (z.key === currentZoneKey || map.getLayer(id) || w > view.getEast() || e < view.getWest() || s > view.getNorth() || n < view.getSouth()) continue;
    try {
      await ensurePmtiles(id, zoneView(region.pointer, z.key), 'satellite');
    } catch (err) { continue; }          // zone sans image satellite : la vue large suffit
    if (map !== mapInstance || map.getLayer(id)) continue;
    clipBoxes.set(id, z.bbox);
    map.addSource(id, { type: 'raster', url: `pmtiles://${id}.pmtiles`, tileSize: 256, bounds: z.bbox });
    map.addLayer({ id, type: 'raster', source: id, layout: { visibility: basemap === 'satellite' ? 'visible' : 'none' } }, 'frise-place');
  }
}

function setRegionVisibility(satellite) {
  if (region) mapInstance.setPaintProperty('fond-terre', 'background-color', satellite ? SEA_COLOR : '#efe7d6');
  for (const name of TITLE_LAYERS) setVisibility(name, visible.titres);
  for (const name of FRAME_LAYERS) setVisibility(name, visible.cadres);
  setVisibility('top', visible.top);
  $('legende-zones').hidden = !region || !visible.cadres;
  showZoneHere(mapInstance);
  for (const name of ['satellite-etat', 'satellite-region', ...(region?.zones || []).map((z) => `${z.key}-satellite`)]) setVisibility(name, satellite);
}

const FRAME_LAYERS = ['zones-ombre', 'zones', 'zones-point', 'zones-departs', 'zones-nom'];
const zoneUnder = (lonlat) => region?.zones.find((z) => z.key !== currentZoneKey && inBox(z.bbox, lonlat)) || null;

function showZoneHere(map) {
  const { lng, lat } = map.getCenter();
  const zone = visible.cadres && map.getZoom() >= HERE_ZOOM && !(currentLot && inBox(currentLot.zone.bbox, [lng, lat])) ? zoneUnder([lng, lat]) : null;
  const node = $('zone-ici');
  node.hidden = !zone;
  if (!zone) return;
  const images = ZONE_IMAGES.some((name) => name in STACK_DEFAULT && visible[name]);
  node.textContent = `${images ? 'Voir ces couches ici, ouvrir' : 'Ouvrir l’analyse'} : ${shortZone(zone.label)}`;
  node.onclick = () => switchZone(zone.key, [lng, lat]);
}

function openZoneSheet(key, place) {
  const zone = region.zones.find((z) => z.key === key);
  const start = place && zone.departs.find((d) => String(d.id) === String(place));
  const what = start && { peu: `Endroit peu analysé ${start.id}`, propose: `Départ proposé ${start.id}` }[start.genre];
  const count = (genre) => zone.departs.filter((d) => d.genre === genre).length;
  openPanel(() => [el('p', { className: 'fiche-type' }, start ? shortZone(zone.label) : 'Zone étudiée'),
    el('h2', {}, start ? what || `Secteur ${start.id}` : shortZone(zone.label)),
    start ? el('p', { className: 'petit' }, formatCoords([start.lon, start.lat])) : null,
    el('p', {}, start ? 'Sa fiche, ses titres miniers et ses analyses s’affichent en ouvrant la zone.'
      : `${count('secteur')} secteurs, ${count('peu')} endroits peu analysés${count('propose') ? `, ${count('propose')} départs proposés` : ''}.`),
    button(key === currentZoneKey ? 'Voir la zone en entier' : 'Ouvrir cette zone', () => switchZone(key, start ? [start.lon, start.lat] : null), 'bouton-principal'),
  ].filter(Boolean));
}

function showAllZones() {
  closePanel();
  const bounds = new maplibregl.LngLatBounds();
  for (const { bbox: [w, s, e, n] } of region.zones) bounds.extend([w, s]).extend([e, n]);
  mapInstance.fitBounds(bounds, { padding: framed(50) });
}

// --- Photo aérienne détaillée ---------------------------------------------------------------------

function photoLink([lon, lat]) {
  // Aucune image libre d'emploi n'est plus fine que 10 m : le détail se regarde en ligne, chez Google.
  const url = `https://www.google.com/maps/@?api=1&map_action=map&center=${lat.toFixed(6)}%2C${lon.toFixed(6)}&zoom=18&basemap=satellite`;
  return el('p', {}, el('a', { href: url, target: '_blank', rel: 'noopener' }, 'Photo aérienne détaillée (Google Maps)'),
    el('br'), el('span', { className: 'petit' }, 'Avec du réseau seulement : à regarder avant de partir. Google voit l’endroit demandé.'));
}
