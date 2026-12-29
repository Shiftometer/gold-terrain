/* Gold Terrain — dates des titres miniers : ceux qui arrivent à leur date de fin, et depuis quand une demande attend.
   La liste vient du PC (gold/terrain_titres.py) avec cent jours d'avance ; le téléphone n'en montre que les 31 prochains.
   Une date de fin ne libère pas le terrain : c'est dit partout. Chargé avant app.js, dont il emploie les aides au moment de l'appel. */
'use strict';

const ENDING_DAYS = 31;
const TITLE_WAIT = { P: 'permis de prospection', E: 'permis d’exploration', M: 'baux miniers' };
let endingKind = '';                    // '' : tous les types
let endingNear = false;

const dayGap = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const countDays = (n) => (n === 0 ? 'aujourd’hui' : n === 1 ? 'demain' : `dans ${n} jours`);

function endingTitles(now = today(), kind = '') {
  return (region?.fins || []).filter((t) => t.fin >= now && dayGap(now, t.fin) <= ENDING_DAYS && (!kind || t.type === kind));
}

function titleDates(p, now = today()) {
  // Ce que disent les dates d'un titre touché sur la carte.
  if (p.statut === 'attente') {
    const months = region?.attente_mois?.[p.type];
    return `${p.debut ? `Demandé le ${formatDate(p.debut)}. ` : ''}Pas de date de fin : une demande attend jusqu’à la décision.`
      + `${months ? ` Dans la région, la moitié des ${TITLE_WAIT[p.type]} accordés depuis un an ont attendu moins de ${months} mois.` : ''}`;
  }
  if (!p.fin) return '';
  const left = dayGap(now, p.fin);
  if (left < 0) return `Date de fin passée (${formatDate(p.fin)}), mais encore au relevé : une prolongation est souvent en cours. Il compte toujours comme accordé.`;
  if (left <= ENDING_DAYS) return `Se termine ${countDays(left)}, le ${formatDate(p.fin)}, sauf s’il est prolongé.`;
  return `Jusqu’au ${formatDate(p.fin)}.`;
}

function showTitleOnMap(title) {
  closePanel();
  visible.titres = true;
  applyVisibility();
  mapInstance.jumpTo({ center: [title.lon, title.lat], zoom: 12.5 });
  mapInstance.once('idle', () => openHere([title.lon, title.lat]));
}

function endingLine(title) {
  const away = lastPosition ? ` · à ${formatDistance(distanceMetres(lastPosition, [title.lon, title.lat]))} de vous` : '';
  const node = button(`${title.id} : ${formatDate(title.fin)}`, () => showTitleOnMap(title), 'choix');
  node.append(el('span', { className: 'petit detail' }, `${TITLE_KINDS[title.type]} · ${title.ou}${away}`),
    title.mines || title.prolonge ? el('span', { className: 'petit detail' }, [title.mines ? `${title.mines} vieille${title.mines > 1 ? 's' : ''} mine${title.mines > 1 ? 's' : ''} d’or ou lieu${title.mines > 1 ? 'x' : ''} à pépites dedans` : '',
      title.prolonge ? 'déjà prolongée une fois' : ''].filter(Boolean).join(' · ')) : '');
  return node;
}

function openEnding() {
  openPanel(() => {
    const all = endingTitles();
    const from = endingNear && lastPosition;
    const shown = endingTitles(today(), endingKind).sort((a, b) => (from ? distanceMetres(from, [a.lon, a.lat]) - distanceMetres(from, [b.lon, b.lat]) : a.fin.localeCompare(b.fin) || a.id.localeCompare(b.id)));
    const kinds = { '': `Tous (${all.length})`, ...Object.fromEntries(['P', 'E', 'M'].map((k) => [k, `${k} (${all.filter((t) => t.type === k).length})`])) };
    return [el('h2', {}, 'Titres qui se terminent dans le mois'),
      el('p', {}, `${all.length} titres accordés (live) de la région, de Leinster à Kalgoorlie, d’après le relevé du ${formatDate(region.titres_du)}. Toucher un titre pour le voir sur la carte.`),
      el('p', { className: 'avertissement' }, 'Une date de fin ne libère pas le terrain. Tant que le titre est live sur TENGRAPH, il faut l’accord écrit du titulaire.'),
      ...choiceRow('Type', kinds, endingKind, (kind) => { endingKind = kind; renderPanel(); }),
      lastPosition ? el('div', { className: 'ligne-boutons' }, button(endingNear ? 'Ranger par date' : 'Les plus proches d’abord', () => { endingNear = !endingNear; renderPanel(); })) : null,
      el('div', { className: 'liste-choix' }, shown.length ? shown.map(endingLine) : el('p', {}, 'Aucun titre de ce type dans les 31 jours. Mettre l’appli à jour si le relevé est ancien.')),
      el('h3', {}, 'Ce qui arrive en vrai'),
      el('p', {}, 'Dans tout l’État, 304 titres P, E et M arrivaient à leur fin entre le 18 novembre et le 22 décembre 2026. Le 23 décembre, avaient disparu : 30 permis de prospection (P) sur 87, 11 baux miniers (M) sur 61, 9 permis d’exploration (E) sur 156. Les autres étaient toujours là.'),
      el('p', {}, 'Quand un titre disparaît, le terrain est souvent déjà redemandé : c’était le cas de 109 titres disparus sur 192. Il passe alors en attente (pending) au nom du nouveau demandeur.'),
      el('p', { className: 'petit' }, 'Personne ne peut savoir d’avance quel titre va tomber. Cette liste dit où regarder sur TENGRAPH.')].filter(Boolean);
  });
}
