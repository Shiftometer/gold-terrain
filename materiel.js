/* Gold Terrain — matériel selon le sol : sol probable ici, alerte au changement de sol, fiches de réglage.
   Chargé avant app.js, dont il emploie les petites aides (el, button, openPanel, notify…) au moment de l'appel.
   Les textes viennent du lot (config/materiel.json) ; la carte des sols est calculée sur le PC. */
'use strict';

// --- Carte des sols (logique pure, testée par Node) ----------------------------------------------

const SOIL_ALERT_FIXES = 3;          // positions de suite dans le nouveau sol avant de prévenir
const SOIL_ALERT_METRES = 20;        // et distance parcourue depuis la première
const SOIL_MAX_ACCURACY = 40;        // position moins précise que cela : ignorée

function decodeSoilGrid(lookup) {
  // Suites « lettre de classe + longueur en base 36 », voir gold/terrain_sol.py.
  const cells = new Uint8Array(lookup.width * lookup.height);
  let at = 0;
  for (const [, letter, length] of lookup.runs.matchAll(/([A-F])([0-9a-z]*)/g)) {
    const count = length ? parseInt(length, 36) : 1;
    cells.fill(letter.charCodeAt(0) - 65, at, at + count);
    at += count;
  }
  if (at !== cells.length) throw new Error('Grille de sols abîmée');
  return { ...lookup, cells };
}

function soilCodeAt(grid, lonlat) {
  const col = Math.floor((lonlat[0] - grid.west) / grid.step);
  const row = Math.floor((grid.north - lonlat[1]) / grid.step);
  if (col < 0 || row < 0 || col >= grid.width || row >= grid.height) return 0;
  return grid.cells[row * grid.width + col];
}

function soilShares(grid, west, south, east, north) {
  // Part de chaque sol dans un rectangle ; tableau [code, part] du plus étendu au moins étendu.
  const c0 = Math.max(0, Math.floor((west - grid.west) / grid.step));
  const c1 = Math.min(grid.width - 1, Math.floor((east - grid.west) / grid.step));
  const r0 = Math.max(0, Math.floor((grid.north - north) / grid.step));
  const r1 = Math.min(grid.height - 1, Math.floor((grid.north - south) / grid.step));
  const counts = new Map();
  let total = 0;
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const code = grid.cells[r * grid.width + c];
      if (!code) continue;
      counts.set(code, (counts.get(code) || 0) + 1);
      total += 1;
    }
  }
  return [...counts].map(([code, n]) => [code, n / total]).sort((a, b) => b[1] - a[1]);
}

function soilWatcher(grid, distance, sameAdvice = () => false) {
  // Renvoie une fonction (position, précision) → code du nouveau sol, ou null tant que rien n'est sûr.
  // Le premier sol reconnu sert de départ et ne déclenche pas d'alerte. Un sol qui demande le même réglage
  // que le précédent (sameAdvice) est suivi en silence : une alerte doit toujours dire de changer quelque chose.
  let current = 0;
  let candidate = 0;
  let fixes = 0;
  let origin = null;
  return (lonlat, accuracy) => {
    if (Number.isFinite(accuracy) && accuracy > SOIL_MAX_ACCURACY) return null;
    const code = soilCodeAt(grid, lonlat);
    if (!code || code === current) {
      candidate = 0;
      return null;
    }
    if (!current) {
      current = code;
      return null;
    }
    if (code !== candidate) {
      candidate = code;
      fixes = 1;
      origin = lonlat;
      return null;
    }
    fixes += 1;
    if (fixes < SOIL_ALERT_FIXES || distance(origin, lonlat) < SOIL_ALERT_METRES) return null;
    const quiet = sameAdvice(current, code);
    current = code;
    candidate = 0;
    return quiet ? null : code;
  };
}

// --- Écrans ---------------------------------------------------------------------------------------

let soilGrid = null;
let soilWatch = null;

function setupGround(lot) {
  soilGrid = null;
  soilWatch = null;
  if (lot.ground?.map) {
    try {
      soilGrid = decodeSoilGrid(lot.ground.map.lookup);
    } catch (err) {
      notify('Carte des sols illisible : les fiches de matériel restent disponibles.');
    }
  }
}

function sameSetting(a, b) {
  const [before, after] = [groundClass(a), groundClass(b)];
  return !!before && !!after && before.reglage === after.reglage;
}

function groundClass(code) {
  const entry = currentLot?.ground?.map?.classes?.[code];
  return entry ? { ...currentLot.ground.sheets.classes[entry.key], key: entry.key, color: entry.color } : null;
}

function colorChip(color) {
  const chip = el('i', { className: 'pastille-sol' });
  chip.style.background = color;
  return chip;
}

function bulletList(items) {
  return el('ul', {}, [].concat(items).map((text) => el('li', {}, text)));
}

function gearCard(info) {
  // Le réglage de départ d'une classe de sol, avec ce qui permet de la confirmer sur place.
  const sheets = currentLot.ground.sheets.fiches;
  return el('div', { className: 'carte-info' },
    el('p', {}, colorChip(info.color), el('strong', {}, info.label)),
    el('dl', {}, el('dt', {}, 'Tête'), el('dd', {}, info.tete), el('dt', {}, 'Réglage'), el('dd', {}, info.reglage),
      el('dt', {}, 'Méthode'), el('dd', {}, info.methode)),
    el('p', { className: 'petit' }, info.conseil),
    el('p', {}, el('strong', {}, 'À vérifier au sol : '), info.verifier),
    el('div', { className: 'puces' }, info.fiches.map((key) => button(sheets[key].titre, () => openSoilSheet(key), 'puce'))));
}

function openSoilSheet(key) {
  const { fiches, sources, validation } = currentLot.ground.sheets;
  const sheet = fiches[key];
  if (!sheet) return;
  openPanel(() => [
    el('p', { className: 'fiche-type' }, 'Matériel selon le sol'), el('h2', {}, sheet.titre),
    el('h3', {}, 'Le reconnaître'), bulletList(sheet.reconnaitre),
    el('h3', {}, 'Appareil'), bulletList(sheet.appareil),
    el('h3', {}, 'Tête (disque)'), bulletList(sheet.tete),
    el('h3', {}, 'Réglages'), bulletList(sheet.reglages),
    el('h3', {}, 'Méthode'), bulletList(sheet.methode),
    el('p', { className: 'avertissement' }, `Piège : ${sheet.piege}`),
    el('p', { className: 'petit' }, `Fiabilité : ${sheet.fiabilite} ${validation}`),
    el('details', {}, el('summary', {}, 'Sources'), el('ul', { className: 'petit' }, sheet.sources.map((id) => {
      const source = sources[id];
      return el('li', {}, el('a', { href: source.url, target: '_blank', rel: 'noreferrer' }, source.titre), ` (${source.type})`);
    }))),
  ]);
}

function groundHere(lonlat) {
  // Bloc ajouté à la fiche « Ici » de la carte.
  if (!currentLot.ground) return [];
  const info = soilGrid ? groundClass(soilCodeAt(soilGrid, lonlat)) : null;
  return [el('h3', {}, 'Sol probable et matériel'),
    info ? gearCard(info) : el('p', { className: 'petit' }, 'Sol non classé ici : choisir ce que l’on voit au sol dans « Matériel ».')];
}

function reliabilityText(test) {
  if (!test) return 'La carte des sols n’a pas encore été comparée à des relevés de terrain dans cette zone.';
  const { couleur, type_de_sol: material, or: gold } = test.questions;
  if ([couleur, material, gold].some((q) => q.score === null)) {
    return `Comparaison incomplète avec les forages de ${test.report_id} : pas assez de relevés pour juger cette carte.`;
  }
  const verdict = (q, yes, no) => (q.better_than_chance ? yes : no);
  return `Comparée aux notes du géologue sur ${couleur.holes} forages (${test.report_id}), l’image satellite `
    + `${verdict(couleur, 'distingue la couleur du sol', 'ne distingue pas la couleur du sol')}, `
    + `${verdict(material, 'distingue le type de sol', 'ne suffit pas pour nommer le type de sol')} et `
    + `${verdict(gold, 'montre un lien avec l’or de surface, à confirmer', 'ne montre aucun lien avec l’or mesuré en surface')}.`;
}

async function openGear() {
  const ground = currentLot?.ground;
  if (!ground) {
    openPanel(() => [el('h2', {}, 'Matériel'), el('p', {}, 'Fiches de matériel pas encore ajoutées à cette publication.')]);
    return;
  }
  const alertOn = !!(await dbGet('alerte_sol'));
  openPanel(() => {
    const { regles, fiches, validation } = ground.sheets;
    const nodes = [el('h2', {}, 'Matériel selon le sol')];
    const here = soilGrid && lastPosition ? groundClass(soilCodeAt(soilGrid, lastPosition)) : null;
    if (here) nodes.push(el('h3', {}, 'À votre position'), gearCard(here));
    if (lastPosition) nodes.push(...reliefHere(lastPosition));
    if (currentLot.layers?.rasters?.pentes) {
      if (!lastPosition) nodes.push(el('p', { className: 'petit' }, 'Pente, hauteur et chemin de l’eau : toucher un endroit de la carte.'));
      nodes.push(button('Voir hauteurs, pentes et ravines sur la carte', () => {
        closePanel();
        visible.pentes = true;
        visible.ravines = true;
        stackOrder = bringToTop(stackOrder, 'pentes');      // sinon elle peut se ranger sous une image opaque
        placeStack();
        applyVisibility();
      }, 'choix'));
    }
    if (soilGrid) {
      const box = el('input', { type: 'checkbox', checked: soilWatch !== null || alertOn });
      box.addEventListener('change', () => setSoilAlert(box.checked));
      nodes.push(el('label', { className: 'bascule' }, box, ' Prévenir quand le sol change'),
        el('p', { className: 'petit' }, 'Alerte seulement quand le réglage conseillé change. Marche quand la position est active et que l’appli reste ouverte : l’écran reste alors allumé, prévoir une batterie.'
          + (soilWatch && !positionActive() ? ' Position éteinte pour l’instant : toucher « Position ».' : '')));
      const bounds = mapInstance.getBounds();
      const shares = soilShares(soilGrid, bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth());
      nodes.push(el('h3', {}, 'Préparer la partie visible de la carte'));
      if (!shares.length) nodes.push(el('p', { className: 'petit' }, 'La partie visible est hors de la zone classée.'));
      for (const [code, share] of shares) {
        const info = groundClass(code);
        if (!info) continue;
        const percent = share < 0.01 ? 'moins de 1 %' : `${Math.round(share * 100)} %`;
        nodes.push(el('details', { className: 'sol-part' },
          el('summary', {}, colorChip(info.color), `${percent} · ${info.label}`, el('span', { className: 'petit' }, info.tete)),
          gearCard(info)));
      }
      nodes.push(button('Voir ces sols sur la carte', () => {
        closePanel();
        visible.sol_materiel = true;
        stackOrder = bringToTop(stackOrder, 'sol_materiel');
        placeStack();
        applyVisibility();
      }, 'choix'));
    }
    nodes.push(el('h3', {}, 'Ce que je vois au sol'),
      el('div', { className: 'puces' }, Object.entries(fiches).map(([key, sheet]) => button(sheet.titre, () => openSoilSheet(key), 'puce'))));
    for (const rule of regles) nodes.push(el('h3', {}, rule.titre), el('ol', {}, rule.etapes.map((step) => el('li', {}, step))));
    nodes.push(el('h3', {}, 'Ce que vaut cette carte'));
    if (ground.map) nodes.push(el('p', {}, reliabilityText(ground.test)), el('p', { className: 'petit' }, ground.map.note));
    nodes.push(el('p', { className: 'petit' }, validation));
    return nodes;
  });
}

function showSoilLegend(on) {
  // Les couleurs de la carte des sols, dans la légende, seulement quand elle est affichée.
  const box = $('legende-sol');
  const classes = on && soilGrid ? Object.keys(currentLot.ground.map.classes).map((code) => groundClass(code)).filter(Boolean) : [];
  box.replaceChildren(...classes.map((info) => el('span', {}, colorChip(info.color), info.court)));
  box.hidden = !classes.length;
}

// --- Alerte ---------------------------------------------------------------------------------------

async function setSoilAlert(on) {
  soilWatch = on && soilGrid ? soilWatcher(soilGrid, distanceMetres, sameSetting) : null;
  try {
    await dbSet('alerte_sol', on);
  } catch (err) {
    notify('Choix non enregistré (téléphone plein ?) : l’alerte sera à recocher à la prochaine ouverture.');
  }
  if (on && !locating) onLocateTap();
  refreshAwake();
}

async function restoreSoilAlert() {
  if (soilGrid && await dbGet('alerte_sol')) soilWatch = soilWatcher(soilGrid, distanceMetres, sameSetting);
}

function checkSoilChange(lonlat, accuracy) {
  const code = soilWatch ? soilWatch(lonlat, accuracy) : null;
  if (!code) return;
  const info = groundClass(code);
  if (!info) return;
  navigator.vibrate?.([200, 100, 200]);       // sans effet sur iPhone
  notify(`Le sol change : ${info.label}. ${info.reglage}`, { label: 'Voir', run: () => openPanel(() => [
    el('p', { className: 'fiche-type' }, 'Changement de sol probable'), el('h2', {}, info.label), gearCard(info)]) });
}
