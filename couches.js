/* Gold Terrain — images superposées et frise des années.
   Chaque image posée sur le fond a son ordre et sa transparence, réglés dans « Couches » et gardés sur le téléphone.
   La frise compare une année aux trois premières et peut exagérer ce qui a changé ; tout se calcule sur le téléphone.
   Chargé avant app.js, dont il emploie les petites aides au moment de l'appel. */
'use strict';

// --- Pile d'images (logique pure, testée par Node) --------------------------------------------------

// Du dessous vers le dessus, avec la transparence ordinaire de chacune.
const STACK_DEFAULT = { recouvert: 0.75, geologie: 0.45, vallees: 0.6, relief: 0.45, pentes: 0.75, sol_materiel: 0.9, mineralogie: 0.85, oxyde_fer: 0.78, argiles: 0.78,
  drainage: 0.85, lidar_ortho: 1, lidar_relief: 0.9, lidar_lrm: 0.85, lidar_drainage: 0.9, frise: 1 };
const FILL_LAYERS = ['recouvert', 'geologie', 'vallees'];
let stackOrder = Object.keys(STACK_DEFAULT);
let stackOpacity = { ...STACK_DEFAULT };

function cleanStack(saved) {
  // Une version plus récente peut ajouter ou retirer des images : on garde l'ordre connu et on complète.
  const known = Object.keys(STACK_DEFAULT);
  const order = (Array.isArray(saved?.ordre) ? saved.ordre : []).filter((name, i, all) => known.includes(name) && all.indexOf(name) === i);
  const opacity = { ...STACK_DEFAULT };
  for (const [name, value] of Object.entries(saved?.opacites || {})) if (name in opacity && value >= 0 && value <= 1) opacity[name] = value;
  return { order: [...known.filter((name) => !order.includes(name)), ...order], opacity };
}

function moveInStack(order, shown, name, change) {
  // Échange avec la voisine affichée, sans compter les images masquées entre les deux.
  const list = order.filter((n) => shown.includes(n));
  const other = list[list.indexOf(name) + change];
  if (!other) return order;
  const rest = order.filter((n) => n !== name);
  rest.splice(rest.indexOf(other) + (change > 0 ? 1 : 0), 0, name);
  return rest;
}

function bringToTop(order, name) {
  return order.includes(name) ? [...order.filter((n) => n !== name), name] : order;
}

// --- Amplificateur de la frise (logique pure, testée par Node) ---------------------------------------

const BAND_WEIGHTS = [0.6, 0.3, 0.1];           // surtout le rouge : sol nu clair, végétation et eau sombres
const NOISE_MARGIN = 1.5;                       // un écart plus petit que 1,5 fois le bruit de la zone n'est pas montré
const EMPTY_COLOR = [239, 231, 214];
const CLEARER = [255, 140, 0];
const DARKER = [0, 120, 255];

function brightness(pixels) {
  // Clarté de chaque point d'une image RGBA ; NaN là où l'image manque. En JPEG, le vide est un beige uni (NODATA_RGB de
  // gold/imagery.py), pas du transparent : pris pour un sol clair, il fausserait toutes les années.
  const out = new Float32Array(pixels.length / 4);
  for (let i = 0; i < out.length; i++) {
    const at = 4 * i;
    const missing = pixels[at + 3] < 128 || EMPTY_COLOR.every((v, k) => Math.abs(pixels[at + k] - v) <= 4);
    out[i] = missing ? NaN : BAND_WEIGHTS[0] * pixels[at] + BAND_WEIGHTS[1] * pixels[at + 1] + BAND_WEIGHTS[2] * pixels[at + 2];
  }
  return out;
}

function average(images) {
  return images[0].map((_, i) => images.reduce((sum, image) => sum + image[i], 0) / images.length);
}

function median(values) {
  const sorted = Float32Array.from(values).sort();
  return sorted.length ? sorted[sorted.length >> 1] : 0;
}

function matchYears(before, after) {
  // Une année sèche éclaircit toute la zone, et les satellites n'ont pas tous les mêmes couleurs :
  // on cale l'année sur le départ (centre et contraste) pour ne garder que ce qui a changé à un endroit précis.
  const pairs = [...before.keys()].filter((i) => before[i] === before[i] && after[i] === after[i]);
  if (pairs.length < 50) return null;
  const spread = (values, middle) => median(values.map((v) => Math.abs(v - middle)));
  const [a, b] = [pairs.map((i) => before[i]), pairs.map((i) => after[i])];
  const [ma, mb] = [median(a), median(b)];
  const gain = Math.min(2, Math.max(0.5, spread(a, ma) / (spread(b, mb) || 1)));
  const gaps = pairs.map((i) => (after[i] - mb) * gain + ma - before[i]);
  return { gain, from: mb, to: ma, noise: Math.max(2, 1.4826 * spread(gaps, median(gaps))) };
}

function amplify(before, after, match, strength) {
  // Image en gris, plus orange où le sol s'est éclairci, bleu où il s'est assombri.
  const out = new Uint8ClampedArray(before.length * 4);
  for (let i = 0; i < before.length; i++) {
    if (!(before[i] === before[i] && after[i] === after[i])) continue;           // rien à comparer : transparent
    const gap = (after[i] - match.from) * match.gain + match.to - before[i];
    const share = Math.min(0.95, Math.max(0, Math.abs(gap) - NOISE_MARGIN * match.noise) * strength / 255);
    const grey = 40 + before[i] * 0.6;
    const color = gap > 0 ? CLEARER : DARKER;
    for (let k = 0; k < 3; k++) out[4 * i + k] = grey * (1 - share) + color[k] * share;
    out[4 * i + 3] = 255;
  }
  return out;
}

function yearsAround(years, year) {
  // Moyenne de trois ans : une seule pluie ou un seul feu ne fait pas un changement.
  const i = years.indexOf(year);
  const from = Math.min(Math.max(0, i - 1), Math.max(0, years.length - 3));
  return years.slice(from, from + 3);
}

// --- Images sur la carte --------------------------------------------------------------------------

const stackLabel = (name) => (name === 'frise' ? 'Frise des années'
  : name === 'geologie' ? 'Roches du sous-sol' : name === 'vallees' ? 'Grandes vallées anciennes' : name === 'recouvert' ? 'Terrain recouvert'
    : (currentLot.layers?.rasters?.[name]?.label || name).replace(/ \(.*\)$/, ''));

function stackShown() {
  // Du dessous vers le dessus, seulement ce qui est à l'écran.
  return stackOrder.filter((name) => visible[name] && (name === 'frise' ? friseYears.length > 0 : mapInstance?.getLayer(name)));
}

function placeStack() {
  const map = mapInstance;
  if (!map?.getLayer('eau-lignes')) return;
  for (const name of stackOrder) for (const id of name === 'frise' ? friseLayers() : [name]) if (map.getLayer(id)) map.moveLayer(id, 'eau-lignes');
  showOpacities();
}

function showOpacities() {
  const map = mapInstance;
  if (!map) return;
  for (const [name, value] of Object.entries(stackOpacity)) {
    for (const id of name === 'frise' ? friseLayers() : [name]) {
      if (map.getLayer(id)) map.setPaintProperty(id, FILL_LAYERS.includes(name) ? 'fill-opacity' : 'raster-opacity', value);
    }
  }
  const top = stackShown().at(-1);
  $('dessus-curseur').hidden = !top;
  if (!top) return;
  $('dessus').value = String(Math.round(stackOpacity[top] * 100));
  $('dessus-texte').textContent = `${Math.round(stackOpacity[top] * 100)} %`;
  $('dessus-nom').textContent = stackLabel(top);
}

function setTopOpacity(value) {
  const top = stackShown().at(-1);
  if (!top) return;
  stackOpacity[top] = value;
  showOpacities();
  rememberView();
}

function stackRows() {
  // Réglages des images affichées, celle du dessus en premier, comme on les voit.
  const shown = stackShown();
  if (!shown.length) return [];
  const row = (name, i) => {
    const text = el('span', { className: 'petit' }, `${Math.round(stackOpacity[name] * 100)} %`);
    const slider = el('input', { type: 'range', min: '0', max: '100', step: '5', value: String(Math.round(stackOpacity[name] * 100)) });
    slider.setAttribute('aria-label', `Transparence : ${stackLabel(name)}`);
    slider.addEventListener('input', () => { stackOpacity[name] = Number(slider.value) / 100; text.textContent = `${slider.value} %`; showOpacities(); rememberView(); });
    const move = (change, label, sign) => {
      const node = button(sign, () => { stackOrder = moveInStack(stackOrder, shown, name, change); placeStack(); rememberView(); renderPanel(); }, 'pile-fleche');
      node.setAttribute('aria-label', `${label} : ${stackLabel(name)}`);
      node.disabled = !shown[i + change];
      return node;
    };
    return el('div', { className: 'pile-ligne' }, el('div', { className: 'pile-nom' }, el('strong', {}, stackLabel(name)), text),
      el('div', { className: 'pile-reglage' }, slider, move(1, 'Monter', '▲'), move(-1, 'Descendre', '▼')));
  };
  return [el('h3', {}, 'Images superposées'),
    el('p', { className: 'petit' }, shown.length > 1 ? 'La première est au-dessus. Baisser son curseur pour voir celle d’en dessous.'
      : 'Cocher une deuxième image plus bas pour la superposer à celle-ci.'),
    el('div', { className: 'pile' }, shown.map((name, i) => row(name, i)).reverse())];
}

// --- Frise des années -------------------------------------------------------------------------------

let friseStrength = 4;                  // 0 : vraies couleurs ; sinon, force de l'amplificateur. En vraies couleurs, l'œil ne voit presque rien changer
let friseRequest = 0;
let frisePlaying = false;
const friseMatches = new Map();         // année → calage sur le départ
const friseTiles = new Map();           // image lue → clarté de ses points
const FRISE_KEPT = 90;                  // environ 25 Mo au plus
const friseLayers = () => (mapInstance?.getStyle()?.layers || []).map((l) => l.id).filter((id) => id === 'frise' || id.startsWith('frise:'));

async function yearTile(year, z, x, y) {
  await ensurePmtiles(`frise-${year}`);
  const { data } = await pmProtocol.tile({ url: `pmtiles://frise-${year}.pmtiles/${z}/${x}/${y}`, type: 'image' }, new AbortController());
  if (!data?.byteLength) return null;
  const image = await createImageBitmap(new Blob([data]));
  const canvas = el('canvas', { width: 256, height: 256 });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const part = tileWindow(currentLot.zone.bbox, z, x, y);
  if (part) { ctx.beginPath(); ctx.rect(...part); ctx.clip(); }
  ctx.drawImage(image, 0, 0, 256, 256);
  image.close?.();
  return ctx.getImageData(0, 0, 256, 256).data;
}

function yearBrightness(year, z, x, y) {
  // Deux années voisines ont deux images en commun, et le départ sert à toutes : on les garde un moment.
  const key = [year, z, x, y].join('/');
  if (!friseTiles.has(key)) {
    friseTiles.set(key, yearTile(year, z, x, y).then((pixels) => pixels && brightness(pixels)).catch(() => { friseTiles.delete(key); return null; }));
    if (friseTiles.size > FRISE_KEPT) friseTiles.delete(friseTiles.keys().next().value);
  }
  return friseTiles.get(key);
}

async function yearsBrightness(years, z, x, y) {
  const images = await Promise.all(years.map((year) => yearBrightness(year, z, x, y)));
  return images.every(Boolean) ? average(images) : null;
}

function matchFor(year) {
  // Un seul calage par année, pour toute la zone : sinon chaque tuile aurait sa propre échelle.
  if (!friseMatches.has(year)) {
    friseMatches.set(year, (async () => {
      const [w, s, e, n] = currentLot.zone.bbox;
      const z = 11;
      const at = (lon, lat) => [Math.floor((lon + 180) / 360 * 2 ** z), Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z)];
      const [[x0, y0], [x1, y1]] = [at(w, n), at(e, s)];
      const parts = [[], []];
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const [before, after] = [await yearsBrightness(friseYears.slice(0, 3), z, x, y), await yearsBrightness(yearsAround(friseYears, year), z, x, y)];
          if (!before || !after) continue;
          for (let i = 0; i < before.length; i += 3) { parts[0].push(before[i]); parts[1].push(after[i]); }
        }
      }
      return matchYears(Float32Array.from(parts[0]), Float32Array.from(parts[1]));
    })());
  }
  return friseMatches.get(year);
}

async function amplifiedTile(request) {
  const [, year, strength, z, x, y] = /^frise:\/\/(\d+)\/(\d+)\/(\d+)\/(\d+)\/(\d+)$/.exec(request.url).map(Number);
  const match = await matchFor(year);
  const before = match && await yearsBrightness(friseYears.slice(0, 3), z, x, y);
  const after = before && await yearsBrightness(yearsAround(friseYears, year), z, x, y);
  if (!after) throw new maplibregl.AJAXError(404, AWAY, request.url, new Blob());
  const canvas = el('canvas', { width: 256, height: 256 });
  canvas.getContext('2d').putImageData(new ImageData(amplify(before, after, match, strength), 256, 256), 0, 0);
  return { data: await createImageBitmap(canvas) };
}

function friseSource(year) {
  if (!friseStrength) return { type: 'raster', url: `pmtiles://frise-${year}.pmtiles`, tileSize: 256 };
  return { type: 'raster', tiles: [`frise://${year}/${friseStrength}/{z}/{x}/{y}`], tileSize: 256, minzoom: 9, maxzoom: 13, bounds: currentLot.zone.bbox };
}

function clearFrise(map, except = null) {
  for (const id of friseLayers()) if (id !== except) map.removeLayer(id);
  for (const id of Object.keys(map.getStyle().sources)) if (id.startsWith('frise:') && id !== except) map.removeSource(id);
}

async function showFrise(on) {
  const map = mapInstance;
  if (!map) return;
  const shown = on && friseYears.length > 0;
  $('frise-curseur').hidden = !shown;
  $('frise-legende').hidden = !shown || !friseStrength;
  const request = ++friseRequest;
  if (!shown) {
    stopFrise();
    clearFrise(map);
    return;
  }
  const year = friseYears[Math.min(Number($('frise-annee').value) || 0, friseYears.length - 1)];
  $('frise-annee-texte').textContent = String(year);
  for (const node of document.querySelectorAll('#frise-force button')) node.setAttribute('aria-pressed', String(Number(node.value) === friseStrength));
  $('frise-depart').textContent = `Orange : sol plus clair qu’en ${friseYears[0]}–${friseYears[2] ?? friseYears.at(-1)}. Bleu : plus sombre (végétation, eau, feu).`;
  const id = `frise:${year}:${friseStrength}`;
  if (map.getLayer(id)) {
    // Déjà là, mais une autre année attend peut-être encore dessous : elle part dès que celle-ci est prête.
    await friseReady(map, id);
    if (request === friseRequest && map === mapInstance) clearFrise(map, id);
    return;
  }
  try {
    await ensurePmtiles(`frise-${year}`);
  } catch (err) {
    notify(`Images de ${year} illisibles sur ce téléphone.`);
    return;
  }
  // Curseur glissé vite : seule l'année où il s'arrête est calculée, pas les quarante au passage.
  if (!frisePlaying) await new Promise((resolve) => setTimeout(resolve, 120));
  if (request !== friseRequest || map !== mapInstance) return;        // l'utilisateur a déjà choisi une autre année
  if (!map.getLayer('eau-lignes')) {
    map.once('load', () => { if (request === friseRequest) showFrise(visible.frise); });
    return;
  }
  map.addSource(id, friseSource(year));
  map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': stackOpacity.frise, 'raster-fade-duration': 0 } }, 'eau-lignes');
  placeStack();
  // L'année d'avant reste dessous tant que la nouvelle n'est pas prête : sinon le fond réapparaît entre deux
  // années et l'œil ne voit pas ce qui a changé.
  await friseReady(map, id);
  if (request === friseRequest && map === mapInstance) clearFrise(map, id);
}

function friseReady(map, id) {
  return new Promise((resolve) => {
    const end = Date.now() + 8000;
    const look = () => (!map.getSource(id) || map.isSourceLoaded(id) || Date.now() > end ? resolve() : setTimeout(look, 60));
    setTimeout(look, 60);
  });
}

// Ces images n'existent que dans le cadre de la zone ouverte : ailleurs, on aurait l'impression qu'elles ne marchent pas.
const ZONE_IMAGES = ['secteurs', 'gold', 'korong', 'pentes', 'relief', 'sol_materiel', 'mineralogie', 'oxyde_fer', 'argiles', 'ravines', 'changements', 'frise'];

function goToZone(label) {
  const [w, s, e, n] = currentLot.zone.bbox;
  const { lng, lat } = mapInstance.getCenter();
  if (lng > w && lng < e && lat > s && lat < n && mapInstance.getZoom() >= DETAIL_ZOOM) return;
  notify(`« ${label.replace(/ \(.*\)$/, '')} » couvre seulement le cadre de la zone ouverte.`, { label: 'Y aller',
    run: () => { closePanel(); mapInstance.fitBounds([[w, s], [e, n]], { padding: framed(24) }); } });
}

function zoomToSee(name, label) {
  // Couche qui n'apparaît que de près : le dire, sinon la case semble ne rien faire.
  const least = mapInstance.getLayer(name)?.minzoom;
  if (!least || mapInstance.getZoom() >= least) return;
  notify(`« ${label.replace(/ \(.*\)$/, '')} » apparaît de plus près.`, { label: 'Zoomer', run: () => { closePanel(); mapInstance.zoomTo(least + 0.5); } });
}

function nothingHere(name, label) {
  // Couche cochée qui n'a rien à dessiner à cet endroit : sans ce message, on croit à une panne.
  const map = mapInstance;
  const layer = name === 'or_surface' && !map.getLayer(name) ? 'or-surface' : name;
  if (!map.getLayer(layer)) return;
  map.once('idle', () => {
    if (map !== mapInstance || !visible[name] || map.getZoom() < (map.getLayer(layer)?.minzoom || 0)) return;
    if (!map.queryRenderedFeatures({ layers: [layer] }).length) notify(`« ${label.replace(/ \(.*\)$/, '')} » : rien de connu dans cette partie de la carte.${name === 'recouvert' ? ' Elle ne couvre que la région de Leinster à Kalgoorlie.' : ''}`);
  });
}

function setFriseStrength(value) {
  friseStrength = value;
  showFrise(true);
}

function stopFrise() {
  frisePlaying = false;
  $('frise-lecture').textContent = '▶';
  $('frise-lecture').setAttribute('aria-label', 'Faire défiler les années');
}

async function playFrise() {
  if (frisePlaying) { stopFrise(); return; }
  frisePlaying = true;
  $('frise-lecture').textContent = '❚❚';
  $('frise-lecture').setAttribute('aria-label', 'Arrêter le défilement');
  const slider = $('frise-annee');
  if (Number(slider.value) >= friseYears.length - 1) slider.value = '0';
  while (frisePlaying && visible.frise) {
    await showFrise(true);
    await new Promise((resolve) => setTimeout(resolve, 350));
    if (!frisePlaying || Number(slider.value) >= friseYears.length - 1) break;
    slider.value = String(Number(slider.value) + 1);
  }
  stopFrise();
}

function setupFrise() {
  friseMatches.clear();
  friseTiles.clear();
  stopFrise();
  $('frise-annee').max = String(Math.max(0, friseYears.length - 1));
  $('frise-annee').value = $('frise-annee').max;
  maplibregl.removeProtocol?.('frise');
  maplibregl.addProtocol('frise', amplifiedTile);
}
