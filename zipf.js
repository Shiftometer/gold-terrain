/* Gold Terrain — loi de Zipf sur un patch : essai, éteint par défaut, à allumer dans le journal.
   La loi : la deuxième pépite pèse à peu près la moitié de la plus grosse, la troisième le tiers, etc. Une taille deux fois plus
   petite est donc deux fois plus nombreuse. On cherche à partir de quel poids les trouvailles la suivent, puis on compte ce qu'elle
   attend juste au-dessous. Testé sur des patchs simulés (docs/LABO.md) : juste si le patch suit la loi, une fausse alerte sur deux sinon.
   Elle ne dit ni où chercher, ni s'il reste une grosse pépite. Chargé avant app.js, dont il emploie les aides au moment de l'appel. */
'use strict';

const ZIPF = { least: 12, fitted: 8, misfit: 0.75, seen: 0.1, near: 100, flat: 0.7, steep: 1.3, z: 1.2816 };
let zipfOn = false;

function patchAround(finds, id) {
  // De proche en proche : une trouvaille à moins de 100 m d'une autre est du même patch.
  const patch = finds.filter((f) => f.id === id);
  let left = finds.filter((f) => f.id !== id);
  for (let i = 0; i < patch.length; i += 1) {
    const close = left.filter((f) => distanceMetres([patch[i].lon, patch[i].lat], [f.lon, f.lat]) <= ZIPF.near);
    patch.push(...close);
    left = left.filter((f) => !close.includes(f));
  }
  return patch;
}

function zipfReading(weights) {
  const w = weights.filter((g) => Number.isFinite(g) && g > 0).sort((a, b) => b - a);
  if (w.length < ZIPF.least) return { state: 'peu', count: w.length };
  let fitted = w.length;
  for (; fitted >= ZIPF.fitted; fitted -= 1) {
    const from = w[fitted - 1];
    let gap = 0;                           // écart de Kolmogorov entre les poids et la loi
    for (let i = 1; i <= fitted; i += 1) {
      const share = 1 - from / w[fitted - i];
      gap = Math.max(gap, i / fitted - share, share - (i - 1) / fitted);
    }
    if (gap * Math.sqrt(fitted) <= ZIPF.misfit) break;
  }
  if (fitted < ZIPF.fitted) return { state: 'autre', count: w.length };
  const from = w[fitted - 1];
  if (from / 2 < ZIPF.seen) return { state: 'limite', count: w.length, from };
  const spread = (power, sign) => {
    const ratio = 2 ** power - 1;
    return ratio * fitted + sign * ZIPF.z * Math.sqrt(ratio * fitted * (1 + ratio));
  };
  const found = w.filter((g) => g >= from / 2 && g < from).length;
  const low = Math.max(0, spread(ZIPF.flat, -1));
  return { state: found < low ? 'manque' : 'complet', count: w.length, from, fitted, found, low: Math.ceil(low), high: Math.floor(spread(ZIPF.steep, 1)) };
}

function patchSpread(patch) {
  // La plus grande distance entre deux trouvailles, et son sens.
  let best = { metres: 0, axis: '' };
  for (const a of patch) {
    for (const b of patch) {
      const metres = distanceMetres([a.lon, a.lat], [b.lon, b.lat]);
      if (metres <= best.metres) continue;
      const east = (b.lon - a.lon) * Math.cos(a.lat * Math.PI / 180);
      const angle = (Math.atan2(east, b.lat - a.lat) * 180 / Math.PI + 360) % 180;
      best = { metres, axis: ['du nord au sud', 'du nord-est au sud-ouest', 'd’est en ouest', 'du nord-ouest au sud-est'][Math.round(angle / 45) % 4] };
    }
  }
  return best;
}

function zipfText(reading) {
  const grams = (g) => `${g.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} g`;
  if (reading.state === 'peu') return ['Pas encore assez de pépites pesées', `Il en faut au moins ${ZIPF.least} dans le même patch, et il y en a ${reading.count}. En dessous, le hasard compte plus que la loi.`];
  if (reading.state === 'autre') return ['Ce patch ne suit pas la loi', 'Les poids ne se répartissent pas comme la loi de Zipf le prévoit. L’appli n’en tire donc rien.'];
  if (reading.state === 'limite') return ['Rien à signaler', `Les poids suivent la loi jusqu’à ${grams(reading.from)} : au-dessous, c’est presque la limite de ce qu’un détecteur entend.`];
  const count = `Entre ${grams(reading.from / 2)} et ${grams(reading.from)}, la loi en attend de ${reading.low} à ${reading.high}, et vous en avez trouvé ${reading.found}.`;
  if (reading.state === 'manque') return ['Il manque peut-être de petites pépites', `${count} Avant de quitter ce patch, repasser plus lentement, avec une petite tête, peut valoir la peine.`];
  return ['Le compte y est', `${count} Aucun manque visible dans ces tailles.`];
}

async function openPatch(id) {
  const finds = (await dbAll('perso')).filter((p) => p.category === 'trouvaille');
  const patch = patchAround(finds, id);
  const weighed = patch.filter((p) => Number.isFinite(p.poids_g) && p.poids_g > 0);
  const [title, text] = zipfText(zipfReading(weighed.map((p) => p.poids_g)));
  const spread = patchSpread(patch);
  const without = patch.length - weighed.length;
  openPanel(() => [
    el('p', { className: 'fiche-type' }, 'Ce patch et la loi de Zipf (essai)'),
    el('h2', {}, title),
    el('p', {}, text),
    el('p', { className: 'petit' }, `${patch.length} trouvaille${patch.length > 1 ? 's' : ''} à moins de ${ZIPF.near} m l’une de l’autre${spread.metres >= 10 ? `, sur ${Math.round(spread.metres)} m, surtout ${spread.axis}` : ''}.${without ? ` ${without} sans poids : ${without > 1 ? 'elles ne comptent pas' : 'elle ne compte pas'}.` : ''}`),
    el('h3', {}, 'À garder en tête'),
    bulletList(['Cette loi ne dit pas où chercher, ni s’il reste une grosse pépite.',
      'Personne n’a vérifié que les patchs d’ici la suivent. Dans nos essais sur ordinateur, elle se trompe rarement si le patch la suit, et une fois sur deux sinon.',
      'Noter le poids de toutes les pépites, même les plus petites : en oublier fait croire à un manque.']),
  ]);
}

function zipfSwitch() {
  const box = el('input', { type: 'checkbox', checked: zipfOn });
  box.addEventListener('change', async () => {
    zipfOn = box.checked;
    try {
      await dbSet('zipf', zipfOn);
    } catch (err) {
      return notify('Réglage non enregistré (téléphone plein ?).');
    }
    if (zipfOn) notify('Option allumée. Rien ne change sur la carte : ouvrir la fiche d’une trouvaille, puis « Lire ce patch ».');
  });
  return [el('label', { className: 'bascule' }, box, ' Loi de Zipf sur mes patchs (essai)'),
    el('p', { className: 'petit' }, 'Rien ne change sur la carte. Pour s’en servir : 1. noter chaque pépite avec le bouton « Point », en « trouvaille », avec son poids ; '
      + `2. ouvrir la fiche d’une pépite du patch ; 3. toucher « Lire ce patch ». Il faut au moins ${ZIPF.least} pépites pesées au même endroit. `
      + 'L’appli dit alors s’il manque peut-être de petites pépites. Elle ne dit pas où chercher ailleurs.')];
}

async function loadZipf() {
  zipfOn = !!(await dbGet('zipf').catch(() => false));
}
