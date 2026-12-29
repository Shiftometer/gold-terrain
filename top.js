/* Gold Terrain — les vingt endroits à prospecter d'abord et les dix endroits oubliés, avec une case « fait » et un retour de terrain.
   La liste est calculée sur le PC (gold/top.py). Les retours restent sur le téléphone et partent avec le journal :
   ils servent à refaire le classement. Chargé avant app.js, dont il emploie les petites aides au moment de l'appel. */
'use strict';

const TOP_STATUS = { '': 'À faire', fait: 'Fait', bloque: 'Pas pu entrer' };
const TOP_RESULT = { rien: 'Rien trouvé', or_fin: 'Or fin', pepites: 'Pépites' };
const TOP_COLOR = '#0b6b3a';
const FORGOTTEN_COLOR = '#7a3b8f';
const TOP_FIRST = 20;                   // au-delà : endroits en réserve
let topReturns = {};                    // identifiant → { id, nom, lon, lat, statut, resultat, minutes, note, date }
let topByDistance = false;

const topPlaces = () => region?.top?.endroits || [];
const forgottenPlaces = () => region?.oublies?.endroits || [];
const listedPlaces = () => [...topPlaces(), ...forgottenPlaces()];
const isForgotten = (place) => forgottenPlaces().some((p) => p.id === place.id);
const topTitle = (place) => (isForgotten(place) ? `Endroit oublié n° ${place.rang}` : `N° ${place.rang} du classement`);
const topReturn = (id) => topReturns[id] || {};

function orderPlaces(places, returns, from = null) {
  // Ce qui reste à faire d'abord ; ce qui est fait ou fermé passe à la fin, sans disparaître.
  const seen = (p) => (returns[p.id]?.statut ? 1 : 0);
  return [...places].sort((a, b) => seen(a) - seen(b)
    || (from ? distanceMetres(from, [a.lon, a.lat]) - distanceMetres(from, [b.lon, b.lat]) : a.rang - b.rang));
}

function topExport(returns) {
  // Un retour dont l'endroit est sorti de la liste compte toujours.
  return Object.values(returns).filter((r) => r.statut).map((r) => ({ id: r.id, lon: r.lon, lat: r.lat, date: r.date || '', statut: r.statut,
    resultat: r.statut === 'fait' ? r.resultat || '' : '', minutes: Number.isFinite(r.minutes) ? r.minutes : null, note: r.note || '' }));
}

async function loadTopReturns() {
  topReturns = (await dbGet('classement').catch(() => null)) || {};
}

async function saveTopReturn(place, change) {
  const { id, nom, lon, lat } = place;
  topReturns[id] = { id, nom, lon, lat, date: today(), ...topReturns[id], ...change, a_envoyer: Date.now() };
  try {
    await dbSet('classement', topReturns);
  } catch (err) {
    notify('Enregistrement impossible (téléphone plein ?) : noter ce retour ailleurs par sécurité.');
  }
  refreshTopLayer();
  updateBadge();
}

async function topSent(sent) {
  // Un retour modifié pendant l'envoi garde sa marque : il reste à envoyer.
  for (const [id, mark] of sent || []) if (topReturns[id]?.a_envoyer === mark) delete topReturns[id].a_envoyer;
  await dbSet('classement', topReturns);
}

// --- Sur la carte ---------------------------------------------------------------------------------

function topBadge(text, color) {
  const canvas = el('canvas', { width: 56, height: 56 });
  const ctx = canvas.getContext('2d');
  Object.assign(ctx, { fillStyle: color, strokeStyle: '#ffffff', lineWidth: 4, lineJoin: 'round' });
  ctx.beginPath();
  ctx.moveTo(28, 4); ctx.lineTo(52, 28); ctx.lineTo(28, 52); ctx.lineTo(4, 28); ctx.closePath();
  ctx.fill();
  ctx.stroke();
  Object.assign(ctx, { fillStyle: '#ffffff', font: 'bold 22px sans-serif', textAlign: 'center', textBaseline: 'middle' });
  ctx.fillText(text, 28, 29);
  return ctx.getImageData(0, 0, 56, 56);
}

const topFeatures = () => ({ type: 'FeatureCollection', features: listedPlaces().map((p) => ({ type: 'Feature',
  geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
  properties: { id: p.id, rang: p.rang, image: topReturn(p.id).statut ? 'top-fait' : `${isForgotten(p) ? 'oubli' : 'top'}-${p.rang}` } })) });

function addTopLayer(map) {
  if (!listedPlaces().length) return;
  for (const p of topPlaces()) map.addImage(`top-${p.rang}`, topBadge(String(p.rang), TOP_COLOR), { pixelRatio: 2 });
  for (const p of forgottenPlaces()) map.addImage(`oubli-${p.rang}`, topBadge(String(p.rang), FORGOTTEN_COLOR), { pixelRatio: 2 });
  map.addImage('top-fait', topBadge('✓', '#77736a'), { pixelRatio: 2 });
  map.addSource('top', { type: 'geojson', data: topFeatures() });
  map.addLayer({ id: 'top', type: 'symbol', source: 'top', layout: { visibility: 'none', 'icon-image': ['get', 'image'], 'icon-allow-overlap': true,
    'symbol-sort-key': ['-', 0, ['get', 'rang']] } });
}

function refreshTopLayer() {
  mapInstance?.getSource('top')?.setData(topFeatures());
}

// --- Liste et fiches ------------------------------------------------------------------------------

function topZone(place) {
  return region.zones.find((z) => inBox(z.bbox, [place.lon, place.lat]));
}

function topLine(place) {
  const back = topReturn(place.id);
  const node = button(`${place.rang}. ${place.nom}`, () => openTopPlace(place.id), back.statut ? 'choix top-fait' : 'choix');
  const said = back.statut === 'fait' ? `Fait${back.resultat ? ` : ${TOP_RESULT[back.resultat].toLowerCase()}` : ''}` : back.statut ? TOP_STATUS[back.statut] : null;
  const away = lastPosition ? ` · à ${formatDistance(distanceMetres(lastPosition, [place.lon, place.lat]))} de vous` : '';
  node.append(el('span', { className: 'petit detail' }, `${said ? `✓ ${said} · ` : ''}${place.ou}${away}`));
  return node;
}

function openTop() {
  openPanel(() => {
    const places = topPlaces();
    const left = places.filter((p) => !topReturn(p.id).statut).length;
    const first = Math.min(TOP_FIRST, places.length);
    const near = topByDistance && lastPosition;
    const ordered = orderPlaces(places, topReturns, near ? lastPosition : null);
    const reserve = near ? [] : ordered.filter((p) => p.rang > TOP_FIRST);
    return [el('h2', {}, `Où aller : les ${first} meilleurs endroits`),
      el('p', {}, `${left} à faire sur ${places.length}${places.length > first ? `, dont ${places.length - first} en réserve` : ''}. Classés d’après les zones à pépites déclarées, les vieilles mines, les anciens grattages et l’or mesuré. Ce n’est pas une promesse d’or.`),
      el('p', { className: 'avertissement' }, `Accès : tous sous des demandes en attente (pending) au ${formatDate(region.top.titres_du)}. Ce n’est pas une autorisation : appeler le bureau des mines (Mining Registrar) et vérifier TENGRAPH le jour même.`),
      el('div', { className: 'ligne-boutons' }, button('Voir sur la carte', () => showTopOnMap(places), 'bouton-principal'),
        lastPosition ? button(topByDistance ? 'Ranger par note' : 'Les plus proches d’abord', () => { topByDistance = !topByDistance; renderPanel(); }) : null),
      el('div', { className: 'liste-choix' }, ordered.filter((p) => !reserve.includes(p)).map(topLine)),
      ...(reserve.length ? [el('h3', {}, 'En réserve'), el('div', { className: 'liste-choix' }, reserve.map(topLine))] : []),
      el('p', { className: 'petit' }, 'Cocher ce qui est fait dans chaque fiche. Les retours partent avec le journal (« Journal », puis l’envoi) et servent à refaire le classement, même quand rien n’a été trouvé.')];
  });
}

function showTopOnMap(places) {
  closePanel();
  visible.top = true;
  applyVisibility();
  const bounds = new maplibregl.LngLatBounds();
  for (const p of places) bounds.extend([p.lon, p.lat]);
  mapInstance.fitBounds(bounds, { padding: framed(40) });
}

function openForgotten() {
  openPanel(() => {
    const places = forgottenPlaces();
    const left = places.filter((p) => !topReturn(p.id).statut).length;
    return [el('h2', {}, `Les ${places.length} endroits oubliés`),
      el('p', {}, `${left} à faire sur ${places.length}. De l’or ou d’anciens grattages y sont connus, et le registre de l’État n’y montre aucun titre de chercheur d’or, ou plus depuis 1989. Rangés du moins au plus analysé.`),
      el('p', { className: 'avertissement' }, `Aucun n’était sous un titre accordé (live) au ${formatDate(region.oublies.titres_du)} : seulement des demandes en attente (pending). Une demande peut être accordée n’importe quel jour : lire l’accès dans chaque fiche et vérifier TENGRAPH le jour même.`),
      el('div', { className: 'ligne-boutons' }, button('Voir sur la carte', () => showTopOnMap(places), 'bouton-principal')),
      el('div', { className: 'liste-choix' }, orderPlaces(places, topReturns).map(topLine)),
      el('p', { className: 'petit' }, 'Limites : un passage au détecteur sans titre ne laisse aucune trace, et beaucoup de rapports d’avant 1995 n’existent que sur papier. Quelqu’un a donc pu y passer sans que rien ne le dise.')];
  });
}

function placeAccess(place, date) {
  const names = place.titres.join(', ');
  if (place.acces === 'exploration') return `Permis d’exploration accordé (live) au ${formatDate(date)} : ${names}. Il faut l’accord écrit du titulaire, ou un permis 40E (21 jours d’attente, 2 m de profondeur au plus, à la main).`;
  if (place.acces === 'accorde') return `Titre accordé (live) au ${formatDate(date)} : ${names}. Il faut l’accord écrit du titulaire.`;
  if (place.acces === 'libre') return `Aucun titre au relevé du ${formatDate(date)}. Le terrain peut être privé ou réservé : le demander au bureau des mines.`;
  return `En attente (pending) au ${formatDate(date)} : ${names}. Rester à moins de ${place.rayon_m} m du point : au-delà, un titre accordé (live) ou un terrain réservé peut commencer.`;
}

function choiceRow(label, choices, current, pick) {
  return [el('h3', {}, label), el('div', { className: 'couleurs', role: 'group' }, Object.entries(choices).map(([key, text]) => {
    const node = button(text, () => pick(key), 'couleur');
    node.setAttribute('aria-pressed', String(key === current));
    return node;
  }))];
}

function topFeedback(place) {
  const back = topReturn(place.id);
  const save = async (change) => {
    await saveTopReturn(place, change);
    const at = $('panneau').scrollTop;
    renderPanel();
    $('panneau').scrollTop = at;
  };
  const minutes = el('input', { type: 'number', min: '0', step: '10', inputMode: 'numeric', value: back.minutes ?? '' });
  minutes.addEventListener('input', () => saveTopReturn(place, { minutes: minutes.value === '' ? null : Math.max(0, Number(minutes.value)) }));
  const note = el('textarea', { rows: 3, maxLength: 2000 }, back.note || '');
  note.addEventListener('input', () => saveTopReturn(place, { note: note.value }));
  return [...choiceRow('Mon retour', TOP_STATUS, back.statut || '', (statut) => save({ statut, date: today() })),
    ...(back.statut === 'fait' ? choiceRow('Trouvé', TOP_RESULT, back.resultat, (resultat) => save({ resultat })) : []),
    ...(back.statut === 'fait' ? [el('label', {}, 'Temps passé au détecteur, en minutes'), minutes] : []),
    ...(back.statut ? [el('label', {}, 'Remarque'), note] : []),
    back.resultat === 'pepites' && back.statut === 'fait' ? el('p', { className: 'petit' }, 'Noter aussi chaque pépite avec le bouton « Point » : sa place exacte sert à trouver d’où elle vient.') : null].filter(Boolean);
}

function openTopPlace(id) {
  openPanel(() => {
    const place = listedPlaces().find((p) => p.id === id);
    const date = (isForgotten(place) ? region.oublies : region.top).titres_du;
    const at = [place.lon, place.lat];
    const zone = topZone(place);
    return [el('p', { className: 'fiche-type' }, topTitle(place)), el('h2', {}, place.nom),
      el('p', { className: 'petit' }, `${place.ou} · ${formatCoords(at)}`),
      el('div', { className: 'ligne-boutons' }, button('Y être guidé', () => { closePanel(); guideTo(at, place.nom); }, 'bouton-principal'),
        zone && zone.key !== currentZoneKey ? button('Ouvrir la carte détaillée', () => switchZone(zone.key, at))
          : button('Voir sur la carte', () => { closePanel(); mapInstance.jumpTo({ center: at, zoom: 14.5 }); })),
      el('h3', {}, 'Pourquoi ici'), bulletList(place.tenu ? [...place.raisons, `Dernier titre de chercheur d’or : ${place.tenu}.`] : place.raisons),
      el('h3', {}, 'À savoir sur place'), el('p', {}, place.photo),
      el('h3', {}, 'Accès'), el('p', {}, placeAccess(place, date)),
      el('p', { className: 'avertissement' }, 'Ce n’est pas une autorisation : appeler le bureau des mines (Mining Registrar) et vérifier TENGRAPH le jour même.'),
      el('p', { className: 'petit' }, UNKNOWN_LAND),
      ...topFeedback(place), photoLink(at)];
  });
}
