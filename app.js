/* Gold Terrain — appli téléphone hors ligne. Voir docs/CONCEPTION_GOLD_TERRAIN.md.
   L'appli n'écrit aucun contenu de fond : elle affiche le lot préparé et contrôlé par Python.
   Ce que l'utilisateur crée (points, photos, traces, journal) reste sur le téléphone, dans des
   magasins que les mises à jour des données ne touchent jamais, jusqu'à ce qu'il l'envoie lui-même. */
'use strict';

const APP_FORMAT = 4;                       // format compris (comparé à app_min_version) ; 4 = grande carte partagée
const SITE_FORMAT = 'gold-terrain/1';
const LOT_FORMAT = 'gold-terrain-lot/2';
const DB_NAME = 'gold-terrain';
const DB_VERSION = 2;
const STORES = ['etat', 'perso', 'traces', 'journal'];
const DATA_CACHE = 'gold-terrain-donnees';
const DATA_PREFIX = './_donnees/';
const STALE_DAYS = 7;
const ASK_ABOVE_BYTES = 5e6;               // au-delà, une mise à jour demande l'accord avant de télécharger
const GOOD_ACCURACY = 20;                  // mètres : précision qui suffit pour poser un point sans attendre
const TRACE_ACCURACY = 50;                 // mètres : une position moins précise n'entre pas dans une trace
const WORST_ACCURACY = 100;                // mètres : au-delà, la position est refusée plutôt qu'enregistrée fausse
const MIN_ITERATIONS = 100000;
const MAGIC = [0x47, 0x54, 0x45, 0x31];      // « GTE1 »
const JOURNAL_FORMAT = 'gold-journal-terrain/1';
const JOURNAL_FIELDS = [
  ['date', 'Date', 'date'],
  ['zone', 'Zone', 'text'],
  ['autorisation', 'Autorisation utilisée (40E, permission écrite, Miner’s Right…)', 'text'],
  ['autorisation_reference', 'Référence de l’autorisation', 'text'],
  ['lieu_exact', 'Lieu exact (part avec votre envoi)', 'textarea'],
  ['appareil', 'Appareil et réglages', 'textarea'],
  ['sol', 'Nature du sol', 'textarea'],
  ['resultat', 'Résultat', 'textarea'],
  ['outil_manque', 'Ce que l’outil n’avait pas dit', 'textarea'],
  ['notes', 'Notes', 'textarea'],
];
const SOILS = ['latérite', 'quartz', 'alluvions', 'calcrète', 'argile', 'sable', 'sol salé', 'roche en place', 'autre'];
const CATEGORIES = {
  trou: { label: 'Trou ou ancien chantier repéré', color: '#8e5a2b' },
  trouvaille: { label: 'Trouvaille', color: '#d4a017' },
  vehicule: { label: 'Véhicule ou campement', color: '#1f8a4c' },
  danger: { label: 'Danger (puits, fosse…)', color: '#d62828' },
  autre: { label: 'Autre', color: '#6c6c6c' },
};
// Couleur libre d'un point : chacun lui donne son sens (taille, forme, profondeur de la pépite…).
const COLORS = { __proto__: null, jaune: '#f2c230', orange: '#f08a24', rouge: '#d62828', rose: '#e85fa8', violet: '#7b4bd1', bleu: '#2f7de1',
  vert: '#2fa84f', noir: '#222222' };
const OBSERVATION_RESULTS = {
  or_natif: 'Or natif (métal observé dans l’objet ou l’échantillon)',
  or_non_natif: 'Or identifié sous une autre forme minérale',
  or_natif_et_non_natif: 'Or natif et or sous une autre forme minérale',
  or_forme_inconnue: 'Or signalé, forme inconnue',
  objet_non_or: 'Objet identifié comme autre chose que de l’or',
  non_detecte: 'Recherche effectuée, or non détecté',
  indetermine: 'Résultat indéterminé',
};
const OBSERVATION_CONTEXTS = {
  inconnu: 'Inconnu', alluvions: 'Alluvions', roche_en_place: 'Roche en place',
  versant: 'Dépôt de versant', remanie: 'Terrain remanié (remblai, déblais…)',
};
const OBSERVATION_CHECKS = {
  terrain: 'Observation de terrain', specialiste: 'Avis d’un spécialiste',
  laboratoire: 'Analyse de laboratoire',
};
const KIND_LABELS = {
  collier: 'Sondage',
  centre_secteur: 'Centre de secteur',
  centre_groupe: 'Groupe de proximité',
  verification: 'Point à vérifier',
};

const $ = (id) => document.getElementById(id);
const encoder = new TextEncoder();
let currentLot = null;
let currentVersion = null;
let currentZoneKey = null;
let mapInstance = null;
let geolocate = null;
let locating = false;
let lastPosition = null;
let lastPositionAt = 0;
let lastAccuracy = null;
let panelStack = [];
let traceWatch = null;
let currentTrace = null;
let vehicleWatch = null;
let headingHandler = null;
let preparedShare = null;
const visible = { titres: true, gold: true, perso: true, puits: true, ouvrages: false, mines: true, korong: true, cadres: true, top: true, secteurs: false, ravines: false, pentes: false, geologie: false, vallees: false, recouvert: false,
  relief: false, changements: false, frise: false, mineralogie: false, oxyde_fer: false, argiles: false,
  sol_materiel: false, or_surface: false, sondages: false, drainage: false, confluences: false, lidar_ortho: false, lidar_relief: false, lidar_lrm: false, lidar_drainage: false };
let basemap = 'carte';
let friseYears = [];
// Images de la zone posées sur le fond ; ordre et transparence dans couches.js.
const OVERLAYS = ['relief', 'pentes', 'sol_materiel', 'mineralogie', 'oxyde_fer', 'argiles', 'drainage', 'lidar_ortho', 'lidar_relief', 'lidar_lrm', 'lidar_drainage'];
let pmProtocol = null;
let photoUrls = [];
let pmPointer = null;
const pmLoaded = new Set();

// --- Petites aides ------------------------------------------------------------------------------

function show(screen) {
  for (const id of ['ecran-installation', 'ecran-phrase', 'ecran-attente', 'ecran-carte']) {
    $(id).hidden = id !== screen;
  }
}

function waiting(message, progress) {
  show('ecran-attente');
  $('attente-message').textContent = message;
  $('attente-erreur').textContent = '';
  $('attente-reessayer').hidden = true;
  $('attente-barre').style.width = `${Math.round((progress || 0) * 100)}%`;
}

function waitingError(message) {
  show('ecran-attente');
  $('attente-erreur').textContent = message;
  $('attente-reessayer').hidden = false;
}

function notify(message, action) {
  const box = $('notification');
  box.textContent = message;
  if (action?.garder) box.dataset.garder = '1';        // la seule façon de saisir une nouvelle phrase : reste quand un panneau s'ouvre
  else delete box.dataset.garder;
  if (action) {
    const button = el('button', { type: 'button', className: 'bouton-secondaire sombre' }, action.label);
    button.addEventListener('click', () => { box.hidden = true; action.run(); });
    box.appendChild(button);
  }
  // Sur la carte, le message se place au-dessus des boutons du bas au lieu de les couvrir.
  const overMap = !$('ecran-carte').hidden && $('panneau').hidden && $('pose').hidden && $('dessin').hidden;
  const below = overMap && ['.puces-carte', '.mentions'].map((name) => document.querySelector(name)).find((node) => node.getClientRects().length);
  box.style.bottom = below ? `${window.innerHeight - below.getBoundingClientRect().top + 8}px` : '';
  box.style.right = below ? '72px' : '';          // ne couvre pas « Position »
  box.hidden = false;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { box.hidden = true; }, action ? 20000 : 6000);
}

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}

function button(label, run, className) {
  const node = el('button', { type: 'button', className: className || 'bouton-secondaire' }, label);
  node.addEventListener('click', run);
  return node;
}

function normalizeSecret(text) {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeSearch(text) {
  return String(text).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
}

function b64(text) {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

function uid(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${hex(crypto.getRandomValues(new Uint8Array(4)))}`;
}

function formatDate(iso) {
  if (!iso) return 'inconnue';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function ageInDays(isoDate) {
  if (!isoDate) return null;
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  const then = Date.UTC(y, m - 1, d);
  const now = new Date();
  const now0 = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.floor((now0 - then) / 86400000);
}

function distanceMetres(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

function bearingDegrees(a, b) {
  const rad = Math.PI / 180;
  const y = Math.sin((b[0] - a[0]) * rad) * Math.cos(b[1] * rad);
  const x = Math.cos(a[1] * rad) * Math.sin(b[1] * rad)
    - Math.sin(a[1] * rad) * Math.cos(b[1] * rad) * Math.cos((b[0] - a[0]) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

function formatDistance(m) {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1).replace('.', ',')} km`;
}

function formatMoment(iso) {
  const date = new Date(iso);
  return `${date.toLocaleDateString('fr-FR')} à ${date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
}

function formatMegabytes(bytes) {
  return `${Math.max(1, Math.round(bytes / 1e6))} Mo`;
}

function formatCoords(lonlat) {
  return `${lonlat[1].toFixed(5)}, ${lonlat[0].toFixed(5)}`;
}

function xmlEscape(text) {
  return String(text ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
}

class UserError extends Error {}
class MissingData extends Error {}

// --- Stockage (IndexedDB) -----------------------------------------------------------------------
// « etat » : clé d'enveloppe, pointeur vers les données en place. « perso », « traces », « journal » :
// ce que l'utilisateur crée. Les mises à jour des données n'écrivent que dans « etat » et le cache.

let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        for (const name of STORES) {
          if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
        }
      };
      request.onsuccess = () => {
        request.result.onclose = () => { dbPromise = null; };
        resolve(request.result);
      };
      request.onerror = () => { dbPromise = null; reject(request.error); };
      request.onblocked = () => notify('Une autre fenêtre de Gold Terrain est ouverte : la fermer pour continuer.');
    });
  }
  return dbPromise;
}

async function openStore(store, mode = 'readonly') {
  // iOS coupe parfois la base pendant que l'appli est en arrière-plan : on la rouvre alors une fois.
  try {
    return (await openDb()).transaction(store, mode);
  } catch (err) {
    dbPromise = null;
    return (await openDb()).transaction(store, mode);
  }
}

async function dbGet(key, store = 'etat') {
  const tx = await openStore(store);
  return new Promise((resolve, reject) => {
    const request = tx.objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function dbSet(key, value, store = 'etat') {
  const tx = await openStore(store, 'readwrite');
  return new Promise((resolve, reject) => {
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function dbDelete(key, store) {
  const tx = await openStore(store, 'readwrite');
  return new Promise((resolve, reject) => {
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbAll(store) {
  const tx = await openStore(store);
  return new Promise((resolve, reject) => {
    const request = tx.objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

// --- Chiffrement --------------------------------------------------------------------------------

async function deriveKekBits(phrase, kdf) {
  if (kdf.alg !== 'PBKDF2-SHA-256' || !(kdf.iterations >= MIN_ITERATIONS)) {
    throw new UserError('Paramètres de chiffrement inattendus : publication à vérifier.');
  }
  const base = await crypto.subtle.importKey('raw', encoder.encode(normalizeSecret(phrase)), 'PBKDF2',
    false, ['deriveBits']);
  return crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: b64(kdf.salt), iterations: kdf.iterations, hash: 'SHA-256' }, base, 256);
}

function importKek(raw) {
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['unwrapKey']);
}

async function storeKek(raw, kek) {
  // On garde de préférence une clé non exportable. Si ce téléphone refuse de la ranger dans
  // IndexedDB, on garde ses octets : les données déchiffrées sont de toute façon sur l'appareil.
  try {
    await dbSet('cle', kek);
  } catch (err) {
    await dbSet('cle', new Uint8Array(raw));
  }
}

async function loadKek() {
  const stored = await dbGet('cle');
  if (!stored) return null;
  if (stored instanceof CryptoKey) return stored;
  return importKek(stored);
}

function unwrapDataKey(record, kek) {
  return crypto.subtle.unwrapKey('raw', b64(record.wrapped), kek,
    { name: 'AES-GCM', iv: b64(record.iv), additionalData: encoder.encode(record.aad) },
    { name: 'AES-GCM' }, false, ['decrypt']);
}

function chunkAad(name, index, count, size) {
  const nameBytes = encoder.encode(name);
  const out = new Uint8Array(4 + nameBytes.length + 16);
  out.set(MAGIC, 0);
  out.set(nameBytes, 4);
  const view = new DataView(out.buffer, 4 + nameBytes.length);
  view.setUint32(0, index, true);
  view.setUint32(4, count, true);
  view.setBigUint64(8, BigInt(size), true);
  return out;
}

async function decryptFile(buffer, key, name) {
  const bytes = new Uint8Array(buffer);
  if (MAGIC.some((b, i) => bytes[i] !== b)) throw new Error(`Fichier « ${name} » non reconnu.`);
  const view = new DataView(buffer);
  const size = Number(view.getBigUint64(8, true));
  const count = view.getUint32(16, true);
  const parts = [];
  let pos = 20;
  let total = 0;
  for (let index = 0; index < count; index++) {
    const iv = bytes.slice(pos, pos + 12);
    const length = view.getUint32(pos + 12, true);
    const sealed = bytes.subarray(pos + 16, pos + 16 + length);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: chunkAad(name, index, count, size) }, key, sealed);
    parts.push(plain);
    total += plain.byteLength;
    pos += 16 + length;
  }
  if (total !== size || pos !== bytes.length) throw new Error(`Fichier « ${name} » tronqué.`);
  return parts;
}

// --- Téléchargement et installation d'une version ----------------------------------------------
// Règles : un téléchargement se fait dans un dossier neuf (« préfixe ») ; le pointeur « courant »
// ne bascule qu'une fois tout vérifié ; le dossier désigné par le pointeur n'est jamais effacé ;
// les anciens dossiers ne sont effacés qu'au démarrage suivant, quand la carte ne les lit plus.
// Un téléchargement coupé garde ce qu'il a déjà reçu (« telechargement » dans « etat ») et reprend de là.

let installing = false;
let lostFiles = [];                    // images de la version en place dont un morceau a disparu du téléphone
let offeredUpdate = null;              // { bytes } : une version plus récente attend un oui

let lockChain = Promise.resolve();

function withLock(task) {
  const run = lockChain.then(task, task);
  lockChain = run.catch(() => {});
  return run;
}

async function fetchVersion() {
  let response;
  try {
    response = await fetch('version.json', { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  } catch (err) {
    throw new UserError('Pas de réseau. Se connecter au Wi-Fi puis réessayer.');
  }
  if (!response.ok) throw new UserError(`Le serveur ne répond pas (code ${response.status}).`);
  let version;
  try {
    version = await response.json();
  } catch (err) {
    throw new UserError('Réponse inattendue du réseau (Wi-Fi avec page de connexion ?). Réessayer ailleurs.');
  }
  if (version.format !== SITE_FORMAT) throw new UserError('Publication non reconnue.');
  return version;
}

function unchangedFile(version, previous, name) {
  // « same » est une empreinte opaque du contenu, posée à la publication : égale, le fichier déjà rangé
  // sur l'appareil est le même et n'a pas à être retéléchargé.
  const kept = previous?.files?.[name];
  return kept?.same && kept.same === version.files[name].same ? kept : null;
}

function alreadyReceived(version, begun) {
  // Fichiers d'un téléchargement coupé, encore bons même si une autre version a été publiée entre-temps.
  return Object.fromEntries(Object.entries(begun?.files || {}).filter(([name, file]) => file.same && file.same === version.files[name]?.same));
}

function bytesToDownload(version, previous, begun = null) {
  const received = alreadyReceived(version, begun);
  return Object.keys(version.files).reduce((sum, name) => sum
    + (received[name] || unchangedFile(version, previous, name) ? 0 : version.files[name].size), 0);
}

async function copyKeptFile(cache, previous, kept, name, prefix) {
  for (let i = 0; i < kept.chunks; i++) {
    const response = await cache.match(`${DATA_PREFIX}${previous.prefix}/${name}/${i}`);
    if (!response) return false;
    await cache.put(`${DATA_PREFIX}${prefix}/${name}/${i}`, response);
  }
  return true;
}

const RETRY_AFTER = [2000, 6000];

async function fetchData(path) {
  // Un Wi-Fi qui saute quelques secondes ne doit pas arrêter des centaines de mégaoctets.
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(path, { cache: 'no-store' });
      if (!response.ok) throw new Error(String(response.status));
      return await response.arrayBuffer();
    } catch (err) {
      if (attempt >= RETRY_AFTER.length) throw new UserError('Téléchargement interrompu. Ce qui est déjà reçu est gardé : relancer avec du réseau, il reprendra au même endroit.');
      await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER[attempt]));
    }
  }
}

async function installVersion(version, kek, onProgress) {
  installing = true;                   // l'écran reste allumé : un iPhone verrouillé coupe le téléchargement
  refreshAwake();
  try {
    return await receiveVersion(version, kek, onProgress);
  } finally {
    installing = false;
    refreshAwake();
  }
}

async function receiveVersion(version, kek, onProgress) {
  if (version.app_min_version > APP_FORMAT) {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) registration.update();
    throw new UserError('Une nouvelle version de l’appli est nécessaire : la fermer complètement puis la rouvrir avec du réseau.');
  }
  const dataKey = await unwrapDataKey(version.key, kek);
  const cache = await caches.open(DATA_CACHE);
  const previous = await dbGet('courant');
  const begun = await dbGet('telechargement');
  const totalBytes = Math.max(1, bytesToDownload(version, previous, begun));
  const prefix = begun?.prefix || `${version.version}-${hex(crypto.getRandomValues(new Uint8Array(4)))}`;
  const files = alreadyReceived(version, begun);
  const zoneLabels = begun?.zoneLabels || {};
  for (const [name, old] of Object.entries(begun?.files || {})) {
    for (let i = 0; !files[name] && i < old.chunks; i++) await cache.delete(`${DATA_PREFIX}${prefix}/${name}/${i}`);
  }
  const progress = { prefix, files, zoneLabels };
  const names = Object.keys(version.files).filter((name) => !files[name]);
  await dbSet('telechargement', progress);
  let doneBytes = 0;
  try {
    for (const name of names) {
      const file = version.files[name];
      const kept = unchangedFile(version, previous, name);
      if (kept && await copyKeptFile(cache, previous, kept, name, prefix)) {
        files[name] = { ...kept };
        const zone = name.split('/')[0];
        const label = previous.zones?.find((z) => z.key === zone)?.label;
        if (file.kind === 'lot' && label) zoneLabels[zone] = label;
        await dbSet('telechargement', progress);
        continue;
      }
      const buffer = await fetchData(file.path);
      if (buffer.byteLength !== file.size || hex(await crypto.subtle.digest('SHA-256', buffer)) !== file.sha256) {
        throw new UserError(`Fichier « ${name} » incomplet ou altéré : réessayer.`);
      }
      const parts = await decryptFile(buffer, dataKey, name);
      for (let i = 0; i < parts.length; i++) {
        await cache.put(`${DATA_PREFIX}${prefix}/${name}/${i}`, new Response(parts[i]));
      }
      files[name] = { chunks: parts.length, size: parts.reduce((s, p) => s + p.byteLength, 0), kind: file.kind || 'pmtiles', same: file.same };
      if (file.kind === 'lot' && name.includes('/')) {
        try {
          const lot = JSON.parse(await new Blob(parts).text());
          zoneLabels[name.split('/')[0]] = lot.zone?.label || name;
        } catch (err) { /* le libellé manquera, la zone reste utilisable */ }
      }
      await dbSet('telechargement', progress);
      doneBytes += file.size;
      if (onProgress) onProgress(Math.min(1, doneBytes / totalBytes));
    }
  } catch (err) {
    if (err && err.name === 'QuotaExceededError') {
      await deleteDataExcept(null, prefix);
      await dbSet('telechargement', null);
      throw new UserError('Plus assez de place sur le téléphone : la version précédente est conservée.');
    }
    throw err;
  }
  const pointer = {
    version: version.version,
    prefix,
    published_at: version.published_at,
    tenement_snapshot_date: version.tenement_snapshot_date,
    // Rangs opaques des zones (« z1 », « z2 »…) ; absent pour une publication d'une seule zone (format 2).
    zones: Array.isArray(version.zones) ? version.zones.map((key) => ({ key, label: zoneLabels[key] || key })) : null,
    files,
  };
  await dbSet('courant', pointer);     // bascule d'un coup vers la nouvelle version
  await dbSet('telechargement', null);
  return pointer;
}

async function deleteDataExcept(keepPrefix, onlyPrefix) {
  const cache = await caches.open(DATA_CACHE);
  const begun = onlyPrefix ? null : (await dbGet('telechargement'))?.prefix;
  for (const request of await cache.keys()) {
    const path = request.url.split('/_donnees/')[1] || '';
    const prefix = path.split('/')[0];
    if (onlyPrefix ? prefix === onlyPrefix : prefix !== keepPrefix && prefix !== begun) await cache.delete(request);
  }
}

// Vue d'une zone : les fichiers « z2/satellite » y apparaissent sous « satellite », comme avant les zones.
function zoneView(pointer, key) {
  if (!key) return pointer;
  const files = {};
  for (const [name, info] of Object.entries(pointer.files || {})) {
    if (name.startsWith(`${key}/`)) files[name.slice(key.length + 1)] = { ...info, key: name };
  }
  return { ...pointer, zoneKey: key, files };
}

async function chosenZone(pointer) {
  const zones = pointer.zones || [];
  if (!zones.length) return null;
  // Une carte retirée de l'appli décale les numéros des suivantes : le nom gardé dit laquelle était ouverte.
  const [saved, name] = [await dbGet('zone'), await dbGet('zone-nom')];
  return (zones.find((z) => (name ? z.label === name : z.key === saved)) || zones[0]).key;
}

function openZones() {
  const zones = currentVersion?.zones || [];
  openPanel(() => [el('h2', {}, 'Changer de zone'),
    region ? button('Voir toutes les zones sur la carte', showAllZones, 'bouton-principal') : null,
    el('p', { className: 'petit' }, 'Toutes les zones sont enregistrées sur l’appareil et marchent sans réseau. '
      + 'Mes points, traces et journal restent les mêmes quelle que soit la zone.'),
    el('div', { className: 'dossier-liste' }, zones.map((zone) => button(
      zone.key === currentZoneKey ? `${zone.label} (affichée)` : zone.label, () => switchZone(zone.key), 'choix')))].filter(Boolean));
}

async function switchZone(key, at = null) {
  if (key === currentZoneKey) {
    closePanel();
    const [w, s, e, n] = currentLot.zone.bbox;
    if (at) mapInstance.jumpTo({ center: at, zoom: Math.max(PIN_ZOOM, mapInstance.getZoom()) });
    else mapInstance.fitBounds([[w, s], [e, n]], { padding: framed(24) });
    return;
  }
  if (currentTrace) {
    notify('Arrêter d’abord la trace en cours (bouton « Trace »), puis changer de zone.');
    return;
  }
  if (installing) return notify('Téléchargement en cours : attendre la fin, puis changer de zone.');
  if (zoneCorners?.length) return notify('Terminer ou annuler d’abord le dessin de la zone fouillée, puis changer de zone.');
  await flushPending();
  // La zone s'ouvre sur elle-même, même si on l'avait quittée en regardant ailleurs sur la grande carte.
  const saved = await dbGet(`vue:${key}`).catch(() => null);
  const box = region?.zones.find((z) => z.key === key)?.bbox;
  const nom = currentVersion?.zones?.find((z) => z.key === key)?.label;
  if (at) await dbSet(`vue:${key}`, { ...saved, nom, center: at, zoom: PIN_ZOOM });
  else if (saved?.center && box && !inBox(box, saved.center)) await dbSet(`vue:${key}`, { ...saved, center: null });
  await dbSet('zone', key);
  await dbSet('zone-nom', nom || null);
  location.reload();
}

async function readData(pointer, name) {
  const cache = await caches.open(DATA_CACHE);
  const parts = [];
  const info = pointer.files && pointer.files[name];
  if (!info || !pointer.prefix) throw new MissingData(name);
  for (let i = 0; i < info.chunks; i++) {
    const response = await cache.match(`${DATA_PREFIX}${pointer.prefix}/${info.key || name}/${i}`);
    if (!response) throw new MissingData(name);
    parts.push(await response.blob());
  }
  return new Blob(parts);
}

// --- Géométrie simple (couches publiques) --------------------------------------------------------

function pointInRing(point, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > point[1]) !== (yj > point[1]) && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointInGeometry(point, geometry) {
  if (!geometry) return false;
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates]
    : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
  return polygons.some((rings) => rings.length && pointInRing(point, rings[0])
    && !rings.slice(1).some((hole) => pointInRing(point, hole)));
}

// --- Carte --------------------------------------------------------------------------------------

function baseStyle(lot, pmtilesNames) {
  const lines = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
  const style = {
    version: 8,
    sources: { fond: { type: 'vector', url: `pmtiles://${pmtilesNames.includes('carte') ? 'carte' : 'region-carte'}.pmtiles` } },
    layers: [
      { id: 'fond-terre', type: 'background', paint: { 'background-color': '#efe7d6' } },
      { id: 'terre', type: 'fill', source: 'fond', 'source-layer': 'earth', paint: { 'fill-color': '#efe7d6' } },
      { id: 'couvert', type: 'fill', source: 'fond', 'source-layer': 'landcover',
        paint: { 'fill-color': ['match', ['get', 'kind'], 'forest', '#cfdcbc', 'scrub', '#dfe0c2',
          'grassland', '#e4e8c8', 'barren', '#eedfc6', '#e9e2d0'], 'fill-opacity': 0.8 } },
      { id: 'usage', type: 'fill', source: 'fond', 'source-layer': 'landuse',
        paint: { 'fill-color': '#e2d6c2', 'fill-opacity': 0.6 } },
      { id: 'eau', type: 'fill', source: 'fond', 'source-layer': 'water', paint: { 'fill-color': '#a9c9dd' } },
    ],
  };
  for (const name of ['satellite', ...OVERLAYS]) {
    if (pmtilesNames.includes(name)) {
      style.sources[name] = { type: 'raster', url: `pmtiles://${name}.pmtiles`, tileSize: 256 };
    }
  }
  if (region) addRegionBase(style, region.names);
  if (style.sources.satellite) {
    style.layers.push({ id: 'satellite', type: 'raster', source: 'satellite', layout: { visibility: 'none' } });
  }
  style.layers.push({ id: 'frise-place', type: 'background', paint: { 'background-opacity': 0 } });
  for (const name of OVERLAYS) {
    if (style.sources[name]) style.layers.push({ id: name, type: 'raster', source: name, layout: { visibility: 'none' } });
  }
  style.layers.push(
    { id: 'eau-lignes', type: 'line', source: 'fond', 'source-layer': 'water', filter: lines,
      paint: { 'line-color': '#6fa3c6', 'line-width': 1 } },
    { id: 'limites', type: 'line', source: 'fond', 'source-layer': 'boundaries',
      paint: { 'line-color': '#9a8f9e', 'line-width': 1, 'line-dasharray': [3, 2] } },
    { id: 'pistes', type: 'line', source: 'fond', 'source-layer': 'roads',
      filter: ['!', ['in', ['get', 'kind'], ['literal', ['highway', 'major_road']]]],
      paint: { 'line-color': '#a8977a', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.4, 14, 1.6, 17, 3] } },
    { id: 'routes', type: 'line', source: 'fond', 'source-layer': 'roads',
      filter: ['in', ['get', 'kind'], ['literal', ['highway', 'major_road']]],
      paint: { 'line-color': '#d08a1e', 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.6, 12, 2.2, 17, 6] } },
    ...NAME_LAYERS,
  );
  return style;
}

function addDataLayers(map, lot) {
  const vectors = lot.layers?.vectors || {};
  addRocks(map);
  addStateTitles(map);
  map.addSource('titres', { type: 'geojson', data: lot.tenements });
  map.addLayer({ id: 'titres-fond', type: 'fill', source: 'titres',
    paint: { 'fill-color': '#7b2d8b', 'fill-opacity': 0.04 } });
  // Liseré clair, affiché sur le satellite seulement : le violet des titres se perd sur la terre rouge.
  map.addLayer({ id: 'titres-halo', type: 'line', source: 'titres', layout: { visibility: 'none' },
    paint: { 'line-color': '#ffffff', 'line-opacity': 0.55,
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 2.4, 14, 5] } });
  map.addLayer({ id: 'titres', type: 'line', source: 'titres',
    paint: { 'line-color': ['match', ['get', 'status'], 'pending', '#b0569b', '#7b2d8b'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 14, 2.2],
      'line-dasharray': ['match', ['get', 'status'], 'pending', ['literal', [2, 2]], ['literal', [1, 0]]] } });
  addAnalysisLayers(map, lot);
  if (vectors.or_surface) {
    map.addSource('or_surface', { type: 'geojson', data: surfaceFeatures(vectors.or_surface.data) });
    map.addLayer({ id: 'or_surface', type: 'circle', source: 'or_surface',
      layout: { visibility: 'none', 'circle-sort-key': ['get', 'rang'] },      // les plus fortes valeurs par-dessus
      paint: { 'circle-color': ['get', 'couleur'], 'circle-stroke-color': '#ffffff',
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 0.3, 14, 1],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, ['+', 1.2, ['*', 0.7, ['get', 'rang']]],
          15, ['+', 4, ['*', 1.6, ['get', 'rang']]]] } });
  }
  if (vectors.korong) {
    map.addSource('korong', { type: 'geojson', data: vectors.korong.data });
    map.addLayer({ id: 'korong', type: 'circle', source: 'korong',
      paint: { 'circle-color': '#24a89d', 'circle-stroke-color': '#133e3b', 'circle-stroke-width': 1.2,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 2.5, 16, 5.5] } });
  }
  if (vectors.confluences) {
    map.addSource('confluences', { type: 'geojson', data: vectors.confluences.data });
    map.addLayer({ id: 'confluences', type: 'circle', source: 'confluences',
      layout: { visibility: visible.confluences ? 'visible' : 'none' },
      paint: {
        'circle-color': ['match', ['get', 'kind'], 'rupture_pente', '#eb9b14', 'confluence_et_rupture', '#d95f02', '#1d70b8'],
        'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 3.5, 15, 7.5],
      } });
  }
  const patches = lot.imagery?.patches || [];
  map.addSource('changements-points', { type: 'geojson', data: { type: 'FeatureCollection', features: patches
    .filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat))
    .map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: p })) } });
  map.addLayer({ id: 'changements-points', type: 'circle', source: 'changements-points',
    layout: { visibility: 'none' },
    paint: { 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#e4572e', 'circle-stroke-width': 2,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 4, 14, 9] } });
  map.addSource('fouilles', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'fouilles', type: 'fill', source: 'fouilles', filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.18 } });
  map.addLayer({ id: 'fouilles-bord', type: 'line', source: 'fouilles', layout: { 'line-cap': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': 3, 'line-dasharray': [1, 1.6] } });
  map.addLayer({ id: 'fouilles-coins', type: 'circle', source: 'fouilles', filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-radius': 6, 'circle-color': '#1f5fa8', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
  addWaterLayer(map);
  map.addSource('traces', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'traces', type: 'line', source: 'traces',
    paint: { 'line-color': '#e4572e', 'line-width': 3, 'line-opacity': 0.85 } });
  map.addSource('vers-vehicule', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'vers-vehicule', type: 'line', source: 'vers-vehicule',
    paint: { 'line-color': '#1f8a4c', 'line-width': 2.5, 'line-dasharray': [2, 1.5] } });
  map.addSource('points', { type: 'geojson', data: lot.points });
  map.addLayer({ id: 'points', type: 'circle', source: 'points', filter: ['!=', ['get', 'kind'], 'verification'],
    paint: {
      'circle-color': ['match', ['get', 'kind'], 'collier', '#7a4a12', 'centre_secteur', '#1f5fa8',
        'centre_groupe', '#6b45b0', '#555555'],
      'circle-radius': ['interpolate', ['linear'], ['zoom'],
        9, ['match', ['get', 'kind'], 'collier', 3, 5],
        15, ['match', ['get', 'kind'], 'collier', 7, 10]],
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: 'verification', type: 'circle', source: 'points', filter: ['==', ['get', 'kind'], 'verification'],
    paint: { 'circle-color': '#ffffff', 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 5, 15, 11],
      'circle-stroke-color': '#c0392b', 'circle-stroke-width': 3 } });
  map.addSource('perso', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'perso', type: 'circle', source: 'perso',
    paint: { 'circle-color': ['get', 'couleur'], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 6, 15, 11],
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.5 } });
  addRegionLayers(map);
  placeStack();
  applyVisibility();
}

function setVisibility(layer, on) {
  if (mapInstance?.getLayer(layer)) mapInstance.setLayoutProperty(layer, 'visibility', on ? 'visible' : 'none');
}

function applyVisibility() {
  if (!mapInstance) return;
  // La grande carte porte déjà tous les titres, en couleur : ceux de la zone feraient double emploi.
  const zoneTitles = visible.titres && !hasStateTitles();
  setVisibility('titres', zoneTitles);
  setVisibility('titres-fond', zoneTitles);
  setVisibility('titres-halo', zoneTitles && basemap === 'satellite');
  setVisibility('points', visible.gold);
  setVisibility('verification', visible.gold);
  for (const layer of ['perso', 'traces', 'fouilles', 'fouilles-bord', 'fouilles-coins']) setVisibility(layer, visible.perso);
  setVisibility('descente', visible.pentes);
  for (const layer of ['secteurs', 'secteurs-bord', 'secteurs-num', 'peu-analyses', 'peu-analyses-num', 'departs', 'proposes']) setVisibility(layer, visible.secteurs);
  setVisibility('or-surface', visible.or_surface);
  for (const name of ['puits', 'ouvrages', 'mines', 'sondages', 'korong', 'or_surface', 'confluences', 'geologie', 'vallees', 'recouvert', 'relief',
    'mineralogie', 'oxyde_fer', 'argiles', 'drainage', 'sol_materiel', 'ravines', 'pentes',
    'lidar_ortho', 'lidar_relief', 'lidar_lrm', 'lidar_drainage']) {
    setVisibility(name, visible[name]);
  }
  $('legende-titres-etat').hidden = !visible.titres || !hasStateTitles();
  $('legende-titre').hidden = !visible.titres || hasStateTitles();
  showSoilLegend(visible.sol_materiel);
  showSurfaceLegend(visible.or_surface);
  showWorkingsLegend();
  showRocksLegend();
  showAnalysisLegend();
  for (const node of document.querySelectorAll('.legende-gold')) node.hidden = !visible.gold || !currentLot?.points?.features.length;
  $('legende-korong').hidden = !visible.korong || !currentLot?.layers?.vectors?.korong;
  showLevel();
  setVisibility('changements-points', visible.changements);
  const sat = basemap === 'satellite';
  setVisibility('satellite', sat);
  setRegionVisibility(sat);
  for (const layer of ['terre', 'couvert', 'usage', 'eau']) setVisibility(layer, !sat);
  showFrise(visible.frise);
  showOpacities();
  rememberView();
}

// L'iPhone referme souvent l'appli en arrière-plan : elle rouvre où on l'avait laissée. Les titres miniers
// ne sont jamais rouverts masqués, et la frise des années (lourde) reste fermée.
const NOT_REMEMBERED = ['titres', 'frise'];
let viewTimer = null;

function rememberView() {
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => {
    if (!mapInstance) return;
    const { lng, lat } = mapInstance.getCenter();
    const layers = Object.fromEntries(Object.entries(visible).filter(([name]) => !NOT_REMEMBERED.includes(name)));
    // Le cadrage est propre à chaque zone ; les couches choisies suivent d'une zone à l'autre.
    dbSet(`vue:${currentZoneKey || ''}`, { nom: currentLot?.zone?.label, center: [lng, lat], zoom: mapInstance.getZoom() }).catch(() => {});
    dbSet('affichage', { basemap, layers, pile: { ordre: stackOrder, opacites: stackOpacity } }).catch(() => {});
  }, 600);
}

async function restoreView(bbox, hasSatellite) {
  // Le fond ordinaire est presque vide dans ces régions : le satellite sert de fond par défaut.
  basemap = hasSatellite ? 'satellite' : 'carte';
  const view = await dbGet(`vue:${currentZoneKey || ''}`).catch(() => null);
  const chosen = await dbGet('affichage').catch(() => null) || view;      // avant le 24/12/2026, tout était gardé par zone
  const same = !view?.nom || view.nom === currentLot?.zone?.label;         // sinon : cadrage d'une autre carte, qui avait ce numéro
  const saved = view || chosen ? { ...chosen, center: same ? view?.center : null, zoom: view?.zoom } : null;
  // Première ouverture avec l'analyse préalable : carte légère, quel que soit l'affichage d'avant.
  if (currentLot?.analyse && !('secteurs' in (saved?.layers || {}))) {
    applyLevel(visible, USUAL_LEVEL);
    if (saved) saved.layers = {};
  }
  if (!saved) return null;
  if (saved.basemap === 'carte') basemap = 'carte';
  ({ order: stackOrder, opacity: stackOpacity } = cleanStack(saved.pile));
  for (const [name, on] of Object.entries(saved.layers || {})) {
    if (name in visible && !NOT_REMEMBERED.includes(name)) visible[name] = !!on;
  }
  const [lon, lat] = saved.center || [];
  const inside = inBox(region ? STATE_BOUNDS.flat() : [bbox[0] - 1, bbox[1] - 1, bbox[2] + 1, bbox[3] + 1], [lon, lat]);
  return inside && Number.isFinite(saved.zoom) ? { center: [lon, lat], zoom: saved.zoom } : null;
}

async function ensurePmtiles(name, pointer = pmPointer, stored = name) {
  // Les images d'une année ne sont lues dans le stockage qu'au moment où on les affiche.
  if (pmLoaded.has(name)) return;
  const file = new File([await readData(pointer, stored)], `${name}.pmtiles`);
  pmProtocol.add(new pmtiles.PMTiles(new pmtiles.FileSource(file)));
  pmLoaded.add(name);
}

async function openImage(name, pointer = pmPointer, stored = name) {
  // Un morceau effacé par le téléphone ne doit pas priver de toute la carte : on ouvre sans cette image.
  try {
    await ensurePmtiles(name, pointer, stored);
    return true;
  } catch (err) {
    if (!(err instanceof MissingData)) throw err;
    lostFiles.push(pointer.files[stored]?.key || stored);
    return false;
  }
}

async function refreshPersoLayer() {
  if (!mapInstance?.getSource('perso')) return;
  const points = await dbAll('perso');
  mapInstance.getSource('perso').setData({ type: 'FeatureCollection', features: points.map((p) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
    properties: { id: p.id, name: p.name, category: p.category, couleur: COLORS[p.couleur] || categoryOf(p.category).color },
  })) });
  await refreshTraceLayer();
  updateBadge(points);                 // les photos ne sont pas relues une seconde fois
}

let savedTraces = null;

async function refreshTraceLayer(reload = true) {
  // Pendant une trace, seule la ligne est redessinée : les points et leurs photos ne sont pas relus.
  if (!mapInstance?.getSource('traces')) return;
  if (reload || savedTraces === null) savedTraces = await dbAll('traces');
  mapInstance.getSource('fouilles')?.setData(zoneFeatures(savedTraces.filter((t) => t.zone)));
  const traces = savedTraces.filter((t) => !t.zone);
  if (currentTrace) traces.push(currentTrace);
  mapInstance.getSource('traces').setData({ type: 'FeatureCollection', features: traces
    .filter((t) => t.points.length > 1)
    .map((t) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: t.points.map((p) => [p[0], p[1]]) },
      properties: { id: t.id } })) });
}

const PIN_HEAD = 21;

function featuresAt(map, point, layers) {
  const pad = 18;
  const existing = layers.filter((l) => map.getLayer(l) && map.getLayoutProperty(l, 'visibility') !== 'none');
  if (!existing.length) return [];
  const found = map.queryRenderedFeatures([[point.x - pad, point.y - pad], [point.x + pad, point.y + pad]],
    { layers: existing });
  const scored = found.map((feature) => {
    const projected = map.project(feature.geometry.coordinates);
    if (['departs', 'proposes'].includes(feature.layer.id)) projected.y -= PIN_HEAD;      // on touche la tête de l'épingle, pas sa pointe
    return { feature, distance: Math.hypot(projected.x - point.x, projected.y - point.y) };
  }).sort((a, b) => a.distance - b.distance);
  if (!scored.length) return [];
  const limit = scored[0].distance + 8;
  const seen = new Set();
  return scored.filter((s) => s.distance <= limit).map((s) => s.feature).filter((f) => {
    const key = `${f.layer.id}|${f.properties.id || f.properties.name || f.geometry.coordinates.join()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function onMapClick(event) {
  if (!$('pose').hidden) return;
  if (zoneCorners) return addZoneCorner([event.lngLat.lng, event.lngLat.lat]);
  const map = mapInstance;
  const features = featuresAt(map, event.point, ['perso', 'top', 'secteurs-num', 'peu-analyses-num', 'departs', 'proposes', 'verification', 'points', 'mines', 'korong', 'confluences', 'changements-points', 'or_surface', 'or-surface', 'sondages', 'puits', 'ouvrages', 'zones-departs', 'zones-nom', 'zones-point']);
  if (features.length === 1) openFeature(features[0]);
  else if (features.length > 1) {
    // Une couche d'analyses serrées ne doit jamais chasser un point personnel ou un sondage de la liste.
    const crowded = (f) => ['or_surface', 'or-surface', 'sondages', 'puits', 'ouvrages'].includes(f.layer.id);
    const dense = features.filter(crowded);
    const listed = features.filter((f) => !crowded(f)).concat(dense.slice(0, 8));
    openPanel(() => [
      el('p', { className: 'fiche-type' }, 'Plusieurs points ici'),
      el('h2', {}, 'Choisir un point'),
      el('div', { className: 'liste-choix' }, listed.map((f) => button(describeFeature(f), () => openFeature(f), 'choix'))),
      dense.length > 8 ? el('p', { className: 'petit' }, `Et ${dense.length - 8} autres : zoomer pour les séparer.`) : null,
    ]);
  } else {
    openHere([event.lngLat.lng, event.lngLat.lat]);
  }
}

function describeFeature(feature) {
  const p = feature.properties;
  if (feature.layer.id === 'perso') return `Mon point : ${p.name || categoryOf(p.category).label}`;
  if (feature.layer.id === 'top') {
    const place = listedPlaces().find((t) => t.id === p.id);
    return `${topTitle(place)} : ${place.nom}`;
  }
  if (feature.layer.id === 'secteurs-num') return `Secteur ${p.id}`;
  if (feature.layer.id === 'zones-departs') return `${shortZone(region.zones.find((z) => z.key === p.zone).label)} : lieu ${p.lieu}`;
  if (feature.layer.id.startsWith('zones-')) return `Zone : ${shortZone(region.zones.find((z) => z.key === p.id).label)}`;
  if (feature.layer.id === 'proposes') return `Départ proposé ${p.id}`;
  if (feature.layer.id === 'departs') return `Où commencer : secteur ${p.id}`;
  if (feature.layer.id === 'peu-analyses-num') return `Endroit ${p.id}, peu analysé`;
  if (feature.layer.id === 'mines') return `${MINE_KINDS[p.genre].label} : ${p.nom || 'sans nom'}`;
  if (feature.layer.id === 'korong') return `Forage historique : ${p.label}`;
  if (feature.layer.id === 'or_surface') return `Analyse en surface : ${surfaceValue(p.v)}`;
  if (feature.layer.id === 'or-surface') return `Analyse en surface : ${goldText(Number(p.v))}`;
  if (feature.layer.id === 'sondages') return `Sondages : au plus ${goldText(Number(p.m) || 0)}`;
  if (['puits', 'ouvrages'].includes(feature.layer.id)) return `${p.nom}${p.profondeur ? `, ${p.profondeur}` : ''}`;
  if (feature.layer.id === 'confluences') return `${p.label || 'Point hydrologique'} (${p.catchment_ha} ha)`;
  if (feature.layer.id === 'changements-points') return `Changement de ${p.change_year}`;
  return `${KIND_LABELS[p.kind] || p.kind} : ${p.name}`;
}

function openFeature(feature) {
  const p = feature.properties;
  if (feature.layer.id === 'perso') return openPersoPoint(p.id);
  if (feature.layer.id === 'top') return openTopPlace(p.id);
  if (feature.layer.id === 'zones-departs') return openZoneSheet(p.zone, p.lieu);
  if (feature.layer.id.startsWith('zones-')) return openZoneSheet(p.id);
  if (feature.layer.id === 'proposes') return openProposal(p.id);
  if (['secteurs-num', 'peu-analyses-num', 'departs'].includes(feature.layer.id)) return openSector(p.id);
  if (feature.layer.id === 'mines') return openPanel(() => mineInfo(p));
  if (feature.layer.id === 'korong') return openPanel(() => korongInfo(p));
  if (feature.layer.id === 'or_surface') return openPanel(() => surfaceInfo(p.id));
  if (['or-surface', 'sondages'].includes(feature.layer.id)) return openPanel(() => companyGoldInfo(feature.layer.id, p, feature.geometry.coordinates));
  if (['puits', 'ouvrages'].includes(feature.layer.id)) return openPanel(() => workingInfo(p));
  if (feature.layer.id === 'confluences') return openPanel(() => confluenceInfo(p));
  if (feature.layer.id === 'changements-points') return openPanel(() => changeInfo(p));
  return openSection(p.section, null, { ...p, coordinates: feature.geometry.coordinates });
}

// --- Panneau (fiches, dossier, couches, points, journal…) ---------------------------------------

function openPanel(render, options = {}) {
  if ($('panneau').hidden && !$('notification').dataset.garder) $('notification').hidden = true;
  if (!options.replace && !$('panneau').hidden && panelStack.length) panelStack.push(render);
  else {
    panelStack = [render];
    stopGuide();
  }
  renderPanel();
}

function renderPanel() {
  const render = panelStack[panelStack.length - 1];
  const content = $('panneau-contenu');
  content.replaceChildren(...[].concat(render()).filter(Boolean));
  $('panneau-retour').hidden = panelStack.length < 2;
  freshness($('panneau-fraicheur'));
  $('panneau').hidden = false;
  $('panneau').scrollTop = 0;          // sans effet tant que le panneau est masqué
}

function closePanel() {
  $('panneau').hidden = true;
  panelStack = [];
  openRecords.clear();
  stopGuide();                         // sans panneau de guidage, ni GPS, ni boussole, ni écran allumé
}

function backPanel() {
  if (panelStack.length > 1) {
    panelStack.pop();
    renderPanel();
  }
}

// Sur Android, le bouton Retour du téléphone quitterait l'appli, même pendant un guidage ou une trace.
// Une étape d'avance dans l'historique, remise à chaque toucher, lui fait d'abord fermer ce qui est ouvert.
function guardBack() {
  if (isAndroid() && !history.state?.retour) history.pushState({ retour: true }, '');
}

function phoneBack() {
  if (!isAndroid()) return;
  if (panelStack.length > 1) backPanel();
  else if (!$('panneau').hidden) closePanel();
  else if (!$('pose').hidden) stopPlacing();
  else if (traceWatch !== null) notify('Trace en cours : l’arrêter avec le bouton « Trace » avant de quitter.');
  else {
    notify('Appuyer encore une fois sur Retour pour quitter.');
    return;
  }
  guardBack();
}

function openSection(sid, inner, point) {
  const section = currentLot.sections[sid];
  if (!section) {
    notify('Fiche introuvable dans ces données.');
    return;
  }
  openPanel(() => {
    const body = el('div', { className: 'fiche-contenu' });
    body.innerHTML = section.html;       // texte produit et échappé par Python (fieldpack_html)
    wireLinks(body);
    const nodes = [];
    if (point) {
      nodes.push(el('p', { className: 'fiche-type' }, KIND_LABELS[point.kind] || ''));
      const coords = point.coordinates || null;
      if (coords) nodes.push(el('p', { className: 'petit' }, formatCoords(coords)));
    }
    nodes.push(el('h2', {}, section.title), body);
    if (inner) {
      setTimeout(() => {
        const target = document.getElementById(inner);
        if (target) target.scrollIntoView({ block: 'start' });
      }, 50);
    }
    return nodes;
  });
}

function wireLinks(root) {
  for (const link of root.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    if (href.startsWith('#')) {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        const target = decodeURIComponent(href.slice(1));
        const sid = target.split('.')[0];
        if (sid === 'journal') return openJournal();
        openSection(sid, target.includes('.') ? target : null);
      });
    } else if (href.startsWith('https://')) {
      link.target = '_blank';
      link.rel = 'noreferrer';
      link.title = 'Lien officiel : demande du réseau';
    }
  }
}

function openDossier() {
  openPanel(() => {
    const input = el('input', { type: 'search', hidden: !currentLot.summary.some((entry) => entry.group === 'Sondages'),
      placeholder: 'Nom d’un sondage ou d’un secteur (MOAC064…)',
      autocomplete: 'off', spellcheck: false });
    const list = el('div', { className: 'dossier-liste' });
    const renderList = () => {
      const q = normalizeSearch(input.value);
      list.replaceChildren();
      let group = null;
      let count = 0;
      for (const entry of currentLot.summary) {
        const text = normalizeSearch(`${entry.label} ${entry.search || ''}`);
        if (q && !text.includes(q)) continue;
        if (entry.group !== group) {
          group = entry.group;
          list.append(el('h3', {}, group));
        }
        list.append(button(entry.label, () => openSection(entry.section), 'choix'));
        count += 1;
        if (q && count >= 60) break;
      }
      if (!count) list.append(el('p', { className: 'petit' }, 'Aucune fiche de ce nom.'));
    };
    input.addEventListener('input', renderList);
    renderList();
    const zones = currentVersion?.zones || [];
    const switcher = zones.length > 1
      ? button(`Changer de zone (${zones.length} zones sur l’appareil)`, openZones, 'bouton-secondaire') : null;
    const notebook = currentLot.cahier ? button('Cahier des analyses (toutes les zones)', openCahier, 'bouton-principal') : null;
    return [el('h2', {}, 'Dossier de la zone'), notebook, switcher, input, list].filter(Boolean);
  });
}

function openHere(lonlat) {
  openPanel(() => {
    const nodes = [el('p', { className: 'fiche-type' }, 'Ici'), el('h2', {}, formatCoords(lonlat))];
    const other = zoneUnder(lonlat);
    if (other) nodes.push(button(`Ouvrir l’analyse : ${shortZone(other.label)}`, () => switchZone(other.key, lonlat), 'bouton-principal'));
    nodes.push(photoLink(lonlat));
    const sector = sectorAt(lonlat);
    if (sector) nodes.push(button(`Dans ${isPlace(sector) ? 'l’endroit' : 'le secteur'} ${sector.id} : voir pourquoi`, () => openSector(sector.id), 'choix'));
    for (const z of zoneAt(lonlat)) nodes.push(button(zoneTitle(z), () => openZone(z.id), 'choix'));
    const titles = currentLot.tenements.features.filter((f) => pointInGeometry(lonlat, f.geometry));
    nodes.push(el('h3', {}, 'Titres miniers'));
    const [zw, zs, ze, zn] = currentLot.zone.bbox;
    const insideZone = lonlat[0] >= zw && lonlat[0] <= ze && lonlat[1] >= zs && lonlat[1] <= zn;
    if (!insideZone && hasStateTitles()) nodes.push(...stateTitlesHere(lonlat));
    nodes.push(...closedLandsHere(lonlat));
    if (!insideZone && !hasStateTitles()) {
      // Le relevé n'a gardé que les titres qui touchent la zone : ailleurs, on ne sait pas.
      nodes.push(el('p', { className: 'avertissement' }, 'Hors de la zone du relevé : les titres miniers de cet endroit ne sont pas dans l’appli. Vérifier sur TENGRAPH.'));
    } else if (insideZone && !currentLot.tenement_snapshot.date) {
      nodes.push(el('p', { className: 'avertissement' }, 'Aucun relevé des titres dans ces données.'));
    } else if (insideZone && !titles.length) {
      nodes.push(el('p', {}, `Aucun titre du relevé du ${formatDate(currentLot.tenement_snapshot.date)} ne touche ce point. Ce n’est pas une autorisation : vérifier sur TENGRAPH le jour même.`));
    }
    for (const t of insideZone || !hasStateTitles() ? titles : []) {
      const p = t.properties;
      nodes.push(el('div', { className: 'carte-info' },
        el('strong', {}, p.tenement_id), ` — ${p.type || ''}, ${p.status_label} (${p.statut_au})`,
        el('br'), el('span', { className: 'src' }, p.titulaire || (p.holders || []).join(' ; ')),
        el('br'), button('Démarche et fiche du titre', () => openSection('titres', p.anchor), 'lien')));
    }
    nodes.push(el('p', { className: 'petit' }, UNKNOWN_LAND));
    nodes.push(...reliefHere(lonlat));
    const vectors = currentLot.layers?.vectors || {};
    nodes.push(...rocksHere(lonlat));
    if (vectors.or_surface) nodes.push(...surfaceHere(lonlat, vectors.or_surface));
    nodes.push(...groundHere(lonlat));
    nodes.push(el('div', { className: 'ligne-boutons' },
      button('Poser un point ici', () => { closePanel(); editPersoPoint(null, lonlat); }, 'bouton-principal')));
    return nodes;
  });
}

// --- Or déjà analysé en surface -----------------------------------------------------------------
// Une analyse de laboratoire sur un échantillon de sol ou de roche : ni une pépite, ni un forage.
// v : ppb mesurés ; négatif = sous cette limite de détection ; 0 = sous une limite non précisée.

const SURFACE_CLASSES = [
  { from: 250, label: '250 ppb et plus', color: '#00331a' },
  { from: 50, label: '50 à 250', color: '#1f8f4a' },
  { from: 10, label: '10 à 50', color: '#8fd08a' },
  { from: -Infinity, label: 'moins de 10', color: '#eef4e4' },
];
// Valeur douteuse, ou limite de détection inconnue ou trop haute : ni pauvre ni riche.
const SURFACE_DOUBT = { label: 'non concluant', color: '#8a8a8a' };
const SURFACE_RADIUS = 500;

function surfaceClass(v, doubtful) {
  if (doubtful || v === 0 || v < -10) return SURFACE_DOUBT;
  return SURFACE_CLASSES.find((c) => v >= c.from);
}

function surfaceValue(v) {
  const text = (n) => `${n.toLocaleString('fr-FR', { maximumSignificantDigits: 4 })} ppb`;
  if (v > 0) return text(v);
  return v < 0 ? `moins de ${text(-v)}` : 'non détecté, limite inconnue';
}

function surfacePoint(data, n) {
  return [data.west + data.x[n] / 1e5, data.south + data.y[n] / 1e5];
}

function surfaceFeatures(data) {
  const doubtful = new Set(data.d);
  return { type: 'FeatureCollection', features: data.v.map((v, n) => {
    const kind = surfaceClass(v, doubtful.has(n));
    return { type: 'Feature', geometry: { type: 'Point', coordinates: surfacePoint(data, n) },
      properties: { id: n, v, couleur: kind.color, rang: kind === SURFACE_DOUBT ? 0 : 3 - SURFACE_CLASSES.indexOf(kind) } };
  }) };
}

function surfaceRank(data, n) {
  // Comparé aux seuls échantillons du même type : une roche choisie à la main ne se compare pas à un sol.
  const doubtful = new Set(data.d);
  if (doubtful.has(n) || !(data.v[n] > 0)) return null;
  const others = data.v.filter((v, k) => k !== n && data.t[k] === data.t[n] && surfaceClass(v, doubtful.has(k)) !== SURFACE_DOUBT);
  if (others.length < 30) return null;
  return { share: Math.floor(100 * others.filter((v) => Math.max(v, 0) < data.v[n]).length / others.length), total: others.length };
}

function surfaceInfo(n) {
  const layer = currentLot.layers.vectors.or_surface;
  const { data } = layer;
  const v = data.v[n];
  const doubtful = data.d.includes(n);
  const rank = surfaceRank(data, n);
  const reports = data.reports[data.r[n]].split(' ').filter(Boolean);
  return [el('p', { className: 'fiche-type' }, 'Or analysé en surface'),
    el('h2', {}, surfaceValue(v)),
    el('p', {}, `${data.types[data.t[n]]}${data.i[n] ? `, échantillon ${data.i[n]}` : ''} · ${formatCoords(surfacePoint(data, n))}`),
    doubtful ? el('p', { className: 'avertissement' }, 'Valeur douteuse : unité improbable, appareil portable peu fiable pour l’or, valeur isolée, ou rapports qui se contredisent. À vérifier dans le rapport.') : null,
    !doubtful && surfaceClass(v, false) === SURFACE_DOUBT ? el('p', { className: 'avertissement' }, 'Non concluant : la limite de détection du laboratoire est inconnue ou trop haute pour dire si ce sol est pauvre.') : null,
    rank ? el('p', {}, `${rank.share === 100 ? 'Plus élevé que tous les autres échantillons du même type autour de la zone' : `Plus élevé que ${rank.share} % des autres échantillons du même type autour de la zone`} (${rank.total.toLocaleString('fr-FR')}).`) : null,
    el('p', {}, 'Mesure de laboratoire sur un seul échantillon. Elle signale de l’or dans le sol ou la roche, souvent trop fin pour un détecteur : ce n’est pas une pépite.'),
    ...(reports.length ? [el('h3', {}, reports.length > 1 ? 'Rapports' : 'Rapport'), ...reports.map((id) => el('p', {},
      el('a', { href: `https://wamex.dmp.wa.gov.au/Wamex/Search/ReportDetails?ANumber=${id.slice(1)}`, target: '_blank', rel: 'noopener' }, `WAMEX ${id}`)))] : []),
    layer.note ? el('p', { className: 'petit' }, layer.note) : null,
    el('p', { className: 'petit' }, `1 000 ppb = 1 g/t. Résultats fournis par les compagnies, non contrôlés par l’administration. Source : ${layer.source}, ${formatDate(layer.date)}, ${layer.licence}.`)];
}

function surfaceHere(lonlat, layer) {
  const { data } = layer;
  const doubtful = new Set(data.d);
  let count = 0;
  let best = null;
  let nearest = Infinity;
  for (let n = 0; n < data.v.length; n++) {
    const d = distanceMetres(lonlat, surfacePoint(data, n));
    if (d < nearest) nearest = d;
    if (d > SURFACE_RADIUS) continue;
    count += 1;
    if (!doubtful.has(n) && data.v[n] > 0 && (best === null || data.v[n] > data.v[best])) best = n;
  }
  const nodes = [el('h3', {}, 'Or déjà analysé en surface')];
  if (!count) {
    nodes.push(el('p', {}, `Aucune analyse connue à moins de ${SURFACE_RADIUS} m. La plus proche est à ${formatDistance(nearest)}. Cela veut dire « pas de résultat dans ce fichier », pas « pas d’or ».`));
  } else {
    nodes.push(el('p', {}, `${count} ${count > 1 ? 'échantillons' : 'échantillon'} à moins de ${SURFACE_RADIUS} m.${best === null ? ' Aucune valeur d’or mesurée.' : ` Le plus élevé : ${surfaceValue(data.v[best])}.`}`));
    if (best !== null) nodes.push(button('Voir cet échantillon', () => openPanel(() => surfaceInfo(best)), 'lien'));
  }
  return nodes;
}

function showSurfaceLegend(on) {
  const box = $('legende-or');
  const layer = on ? currentLot?.layers?.vectors?.or_surface : null;
  const around = on && hasRocks('or-surface');
  box.hidden = !layer && !around;
  if (box.hidden) return;
  box.replaceChildren(el('strong', {}, 'Or analysé'),
    ...[...SURFACE_CLASSES].reverse().concat(SURFACE_DOUBT)
      .map((c) => el('span', {}, colorChip(c.color), c.label)),
    el('span', {}, around ? 'Loin de la zone ouverte : 50 ppb et plus seulement.' : 'Sans point : pas d’analyse connue.'));
}

function korongInfo(p) {
  const type = { DDH: 'Diamant', PERC: 'Percussion', RC: 'Circulation inverse' }[p.drill_type];
  const depth = p.depth_m.toLocaleString('fr-FR', { maximumFractionDigits: 6 });
  return [el('p', { className: 'fiche-type' }, 'Forage historique de Korong'), el('h2', {}, p.label),
    el('p', {}, `${type} (${p.drill_type}) · profondeur finale ${depth} m le long du trou.`),
    el('p', {}, `Date de début : ${formatDate(p.start_date)}.`),
    el('p', { className: 'petit' }, `Source : A121156, annexe C — DRILLHOLES, ligne ${p.source_row}. Le point situe le collier en surface.`),
    ...(p.processed_first_row ? [
      el('h3', {}, 'Intervalles du fichier traité'),
      el('p', {}, `${p.processed_length_m.toLocaleString('fr-FR', { maximumFractionDigits: 6 })} m cumulés avec une valeur Au supérieure à zéro dans le fichier traité et un identifiant d’échantillon.`),
      el('p', {}, `Codes de support : ${p.processed_supports || 'inconnus'}. Codes de méthode : ${p.processed_methods || 'inconnus'}.`),
      el('p', { className: 'petit' }, `Source : korholes_180611.dm, enregistrements ${p.processed_first_row} à ${p.processed_last_row} pour ce trou. Des valeurs peuvent provenir du traitement des codes de détection.`),
    ] : []),
    button('Voir le bilan de Korong', () => openSection('historique-korong'), 'lien')];
}

function changeInfo(p) {
  return [el('p', { className: 'fiche-type' }, 'Changement visible sur les images'),
    el('h2', {}, `Vers ${p.change_year}`),
    el('p', {}, `Surface : ${p.area_ha} ha. Sol nu avant : ${p.bare_soil_before} %, après : ${p.bare_soil_after} %. Changement ${p.persistence}.`),
    el('p', { className: 'petit' }, 'Détection sur les images Landsat annuelles. Un pixel de 30 m couvre environ 900 m². Comparer les années de la frise pour interpréter le changement.')];
}

function confluenceInfo(p) {
  const slope = p.slope_deg != null ? `${p.slope_deg}°` : 'inconnue';
  const drop = p.slope_drop_deg != null ? `${p.slope_drop_deg}°` : 'inconnue';
  return [el('p', { className: 'fiche-type' }, 'Hydrologie calculée sur le MNT'),
    el('h2', {}, p.label || 'Point de drainage'),
    el('p', {}, `Bassin drainé en amont : ${p.catchment_ha} ha · affluents en chenal : ${p.tributaries}.`),
    el('p', {}, `Altitude : ${p.elevation_m} m · pente locale : ${slope} · baisse de pente amont→aval : ${drop}.`),
    el('p', { className: 'petit' }, `Source : ${p.source || 'MNT'}. Calcul purement géométrique : indique une convergence ou un replat du chenal, jamais la présence d’or.`)];
}

function freshness(element) {
  if (!element) return;
  const date = currentLot?.tenement_snapshot?.date;
  const age = ageInDays(date);
  element.classList.remove('ancien');
  if (!currentLot) {
    element.textContent = '';
  } else if (!date) {
    element.textContent = 'Aucun relevé des titres miniers dans ces données.';
    element.classList.add('ancien');
  } else if (!Number.isFinite(age) || age < 0) {
    element.textContent = `Date du relevé des titres douteuse (${date}) : vérifier sur TENGRAPH avant toute sortie.`;
    element.classList.add('ancien');
  } else if (age > STALE_DAYS) {
    element.textContent = `Titres miniers du ${formatDate(date)}, trop anciens (${age} jours) : mettre à jour et vérifier sur TENGRAPH.`;
    element.classList.add('ancien');
  } else {
    element.textContent = `Titres miniers : statut au ${formatDate(date)}.`;
  }
}

// --- Couches ------------------------------------------------------------------------------------

function openLayers() {
  openPanel(() => {
    const vectors = currentLot.layers?.vectors || {};
    const rasters = currentLot.layers?.rasters || {};
    const nodes = [el('h2', {}, 'Couches'), updateRow()].filter(Boolean);
    const fond = el('div', { className: 'ligne-boutons' });
    for (const [value, label, available] of [['carte', 'Carte', true], ['satellite', 'Satellite', !!rasters.satellite]]) {
      if (!available) continue;
      fond.append(button(label, () => { basemap = value; applyVisibility(); renderPanel(); },
        basemap === value ? 'bouton-principal' : 'bouton-secondaire'));
    }
    nodes.push(el('h3', {}, 'Fond'), fond);
    nodes.push(button('Carte nue : cacher repères, cadres et images', bareMap, 'choix'), ...stackRows());
    const analysis = !!currentLot.analyse;
    const toggles = [...(analysis ? [['secteurs', 'Secteurs à regarder d’abord', true], ['ravines', 'Ravines', true],
      ['pentes', rasters.pentes?.label || 'Hauteurs et pentes', !!rasters.pentes]] : []),
      ['titres', 'Titres miniers', true], ['cadres', 'Cadres, points et noms des cartes étudiées', !!region],
      ['top', 'Les endroits à cocher : classés et oubliés', listedPlaces().length > 0],
      ['gold', 'Sondages lus en détail par Gold', !!currentLot.points?.features.length],
      ['perso', 'Mes points et traces', true],
      ...(hasWorkings() ? [['puits', 'Anciens puits (danger)', true], ['ouvrages', 'Anciens grattages, tranchées et déblais', true]] : []),
      ['mines', 'Mines d’or et zones à pépites', hasRocks('mines')],
      ...(vectors.korong ? [['korong', vectors.korong.label, true]] : []),
      ['or_surface', 'Or trouvé en surface par les compagnies', !!vectors.or_surface || hasRocks('or-surface')],
      ['sondages', 'Sondages des compagnies', hasRocks('sondages')],
      ['geologie', 'Roches du sous-sol', hasRocks('geologie')],
      ['vallees', 'Grandes vallées anciennes (rivières disparues)', hasRocks('vallees')],
      ['recouvert', 'Terrain recouvert, peu favorable (sable, dunes, lacs salés)', hasRocks('recouvert')],
      ['relief', rasters.relief?.label || 'Relief', !!rasters.relief],
      ['frise', `Frise des années${friseYears.length ? ` (${friseYears[0]} à ${friseYears.at(-1)})` : ''}`, friseYears.length > 0],
      ['changements', 'Grands changements depuis 1986', !!(currentLot.imagery?.patches || []).length]].filter(([, , available]) => available);
    const list = el('div', { className: 'bascules' });
    const addToggles = (target, items) => {
      for (const [key, label, available] of items) {
        if (!available) continue;
        const box = el('input', { type: 'checkbox', checked: !!visible[key] });
        box.addEventListener('change', () => {
          visible[key] = box.checked;
          // Une image qu'on vient de cocher passe au-dessus : sinon, on pourrait ne pas la voir.
          if (key in STACK_DEFAULT && box.checked) { stackOrder = bringToTop(stackOrder, key); placeStack(); }
          applyVisibility();
          if (key in STACK_DEFAULT) {
            const at = $('panneau').scrollTop;
            renderPanel();
            $('panneau').scrollTop = at;
          }
          if (box.checked && ZONE_IMAGES.includes(key)) goToZone(label);
          else if (box.checked) {
            zoomToSee(key, label);
            if (['vallees', 'recouvert', 'puits', 'ouvrages', 'mines', 'korong', 'or_surface', 'sondages'].includes(key)) nothingHere(key, label);
          }
        });
        target.append(el('label', { className: 'bascule' }, box, ` ${label}`));
      }
    };
    addToggles(list, toggles);
    nodes.push(el('h3', {}, 'Afficher'), list);

    const surfaceToggles = [
      ['sol_materiel', rasters.sol_materiel?.label || 'Sols probables pour le matériel', !!rasters.sol_materiel],
      ['mineralogie', rasters.mineralogie?.label || 'Minéralogie spectrale (composite RGB)', !!rasters.mineralogie],
      ['oxyde_fer', rasters.oxyde_fer?.label || 'Oxydes de fer / latérite (indice spectral)', !!rasters.oxyde_fer],
      ['argiles', rasters.argiles?.label || 'Argiles / altération (indice SWIR)', !!rasters.argiles],
      ...(analysis ? [] : [['drainage', rasters.drainage?.label || 'Drainage et ruptures de pente (MNT)', !!rasters.drainage],
        ['confluences', vectors.confluences?.label || 'Confluences et ruptures de pente', !!vectors.confluences]]),
    ];
    if (surfaceToggles.some(([, , avail]) => avail)) {
      const surfaceList = el('div', { className: 'bascules' });
      addToggles(surfaceList, surfaceToggles);
      nodes.push(el('h3', {}, 'Sols et couleurs vus du ciel'), surfaceList);
      nodes.push(el('p', { className: 'petit' }, 'Indices spectraux (Sentinel-2, 20 m, végétation dense masquée) : R = argiles, V = oxydes de fer, B = fer ferreux. Contrastes de surface, jamais une détection d’or.'));
    }

    const lidarToggles = [
      ['lidar_relief', rasters.lidar_relief?.label || 'Micro-relief LiDAR / drone', !!rasters.lidar_relief],
      ['lidar_lrm', rasters.lidar_lrm?.label || 'Anomalies de micro-relief (LRM)', !!rasters.lidar_lrm],
      ['lidar_drainage', rasters.lidar_drainage?.label || 'Micro-drainage LiDAR', !!rasters.lidar_drainage],
      ['lidar_ortho', rasters.lidar_ortho?.label || 'Orthophoto drone', !!rasters.lidar_ortho],
    ].filter(([, , avail]) => avail);
    if (lidarToggles.length) {
      const lidarList = el('div', { className: 'bascules' });
      addToggles(lidarList, lidarToggles);
      const lm = currentLot.lidar || {};
      nodes.push(el('h3', {}, 'Levé drone / LiDAR'), lidarList);
      if (lm.resolution_cm || lm.sensor) {
        nodes.push(el('p', { className: 'petit' }, `${lm.sensor || 'LiDAR'} · ${lm.resolution_cm || '?'} cm/px · ${formatDate(lm.date)}. Creux (puits, ravines) en bleu, haldes/buttes en ocre.`));
      }
      if (Array.isArray(lm.bounds_wgs84) && lm.bounds_wgs84.length === 4) {
        const [lw, ls, le, ln] = lm.bounds_wgs84;
        nodes.push(button('Centrer la carte sur le levé LiDAR', () => {
          closePanel();
          visible.lidar_relief = true;
          applyVisibility();
          mapInstance.fitBounds([[lw, ls], [le, ln]], { padding: framed(36), maxZoom: 19 });
        }, 'choix'));
      }
    }
    if (vectors.korong?.data.features.length) {
      nodes.push(button('Centrer la carte sur Korong', () => {
        const bounds = new maplibregl.LngLatBounds();
        for (const f of vectors.korong.data.features) bounds.extend(f.geometry.coordinates);
        closePanel();
        visible.korong = true;
        applyVisibility();
        mapInstance.fitBounds(bounds, { padding: framed(45), maxZoom: 16 });
      }, 'choix'));
    }
    const imagery = currentLot.imagery;
    if (imagery?.patches?.length) {
      nodes.push(el('h3', {}, 'Plus grands changements visibles'));
      const rule = imagery.change_rule;
      if (rule) {
        nodes.push(el('p', { className: 'petit' }, `${rule.shown} changements durables montrés sur ${rule.detected_total} détectés : les autres sont surtout des variations de végétation, visibles dans la frise des années.`));
      }
      const top = [...imagery.patches].sort((a, b) => b.area_ha - a.area_ha).slice(0, 8);
      nodes.push(el('div', {}, top.map((p) => button(`${p.change_year} · ${p.area_ha} ha · ${p.persistence}`,
        () => { closePanel(); visible.changements = true; applyVisibility(); mapInstance.flyTo({ center: [p.lon, p.lat], zoom: 14 }); }, 'choix'))));
    }
    nodes.push(el('p', { className: 'petit' }, (currentLot.attributions || []).join(' · ')));
    return nodes;
  });
}

// --- Mes points ---------------------------------------------------------------------------------

function startPlacing() {
  if (zoneCorners) stopZone();
  closePanel();
  $('viseur').hidden = false;
  $('pose').hidden = false;
}

function stopPlacing() {
  $('viseur').hidden = true;
  $('pose').hidden = true;
}

function setPosition(coords) {
  lastPosition = [coords.longitude, coords.latitude];
  lastPositionAt = Date.now();
  lastAccuracy = coords.accuracy;
  checkSoilChange(lastPosition, coords.accuracy);
  refreshAwake();
}

function positionActive() {
  return Date.now() - lastPositionAt < 90000;
}

// --- Écran allumé -------------------------------------------------------------------------------
// iOS coupe la position dès que l'écran se verrouille. Pendant une trace, un retour guidé ou l'alerte de sol,
// l'appli demande donc à garder l'écran allumé, et le rend dès que ce n'est plus utile.

let awakeLock = null;
let awakePending = false;
let awakeTimer = null;

function awakeNeeded() {
  return installing || traceWatch !== null || vehicleWatch !== null || (soilWatch !== null && positionActive());
}

async function refreshAwake() {
  clearTimeout(awakeTimer);
  if (!awakeNeeded()) {
    const lock = awakeLock;
    awakeLock = null;
    await lock?.release().catch(() => {});
    return false;
  }
  awakeTimer = setTimeout(refreshAwake, 95000);
  if (awakeLock || awakePending || document.visibilityState !== 'visible' || !navigator.wakeLock) return !!awakeLock;
  awakePending = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    awakeLock = lock;
    lock.addEventListener('release', () => { if (awakeLock === lock) awakeLock = null; });
  } catch (err) { /* batterie faible ou iOS ancien : l'écran suit le réglage du téléphone */ }
  awakePending = false;
  return awakeNeeded() ? !!awakeLock : refreshAwake();
}

function currentPositionOnce() {
  // Position fraîche et précise, ou un refus clair : un véhicule ou une trouvaille enregistrés à 900 m près
  // seraient pires que rien. Le téléphone affine souvent sa position en quelques secondes.
  return new Promise((resolve, reject) => {
    if (lastPosition && Date.now() - lastPositionAt < 15000 && lastAccuracy <= GOOD_ACCURACY) {
      return resolve({ lonlat: lastPosition, accuracy: lastAccuracy });
    }
    if (!navigator.geolocation) return reject(new UserError('Position indisponible sur cet appareil.'));
    notify('Recherche d’une position précise…');
    let best = null;
    const finish = (error) => {
      navigator.geolocation.clearWatch(watch);
      clearTimeout(timer);
      if (best && best.accuracy <= WORST_ACCURACY) resolve(best);
      else if (best) reject(new UserError(`Position trop imprécise (± ${formatDistance(best.accuracy)}) : rien n’est enregistré. Attendre à découvert et réessayer, ou poser le point à la croix.`));
      else reject(error || new UserError('Position pas encore trouvée : rester à découvert une ou deux minutes.'));
    };
    const timer = setTimeout(() => finish(), 20000);
    const watch = navigator.geolocation.watchPosition((pos) => {
      setPosition(pos.coords);
      const { accuracy } = pos.coords;
      if (!best || accuracy <= best.accuracy) best = { lonlat: lastPosition, accuracy };
      if (accuracy <= GOOD_ACCURACY) finish();
    }, (err) => {
      if (err.code === 1) finish(new UserError('Position refusée : voir Réglages › Confidentialité › Service de localisation.'));
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 });
  });
}

// Texte tapé dans un point : enregistré une demi-seconde après la dernière frappe, car chaque enregistrement
// réécrit aussi les photos du point. flushPending() l'écrit tout de suite (appli quittée, envoi du journal).
let pendingSave = null;

function flushPending() {
  const save = pendingSave;
  pendingSave = null;
  return save ? save() : Promise.resolve();
}

// Une seule copie par enregistrement tant que le panneau est ouvert, même si sa fiche est empilée deux fois : sinon,
// revenir à l'ancienne fiche réécrirait l'ancien texte par-dessus la note ou la photo qu'on vient d'ajouter.
const openRecords = new Map();

async function openRecord(id, store) {
  if (!openRecords.has(id)) {
    await flushPending();
    const record = await dbGet(id, store);
    if (record && !openRecords.has(id)) openRecords.set(id, record);
  }
  return openRecords.get(id) || null;
}

async function editPersoPoint(id, lonlat, accuracy) {
  const existing = id ? await openRecord(id, 'perso') : null;
  const record = existing || { id: uid('pt'), category: 'trou', name: '', note: '', lon: lonlat[0], lat: lonlat[1],
    created_at: new Date().toISOString(), photos: [], envoye: false,
    ...(Number.isFinite(accuracy) ? { precision_m: Math.round(accuracy) } : {}) };
  const draft = record;
  draft.photos = draft.photos || [];
  openRecords.set(draft.id, draft);
  let typing = null;
  const forget = () => { clearTimeout(typing); if (pendingSave === save) pendingSave = null; };
  const saveSoon = () => {
    clearTimeout(typing);
    pendingSave = save;
    typing = setTimeout(save, 500);
  };
  const save = async () => {
    forget();
    if (draft.supprime) return;
    draft.updated_at = new Date().toISOString();
    draft.envoye = false;
    try {
      await dbSet(draft.id, draft, 'perso');
    } catch (err) {
      notify('Point non enregistré (téléphone plein ?) : libérer de la place puis réessayer.');
      return;
    }
    await refreshPersoLayer();
    return true;
  };
  openPanel(() => {
    const category = el('select', {}, Object.entries(CATEGORIES).map(([k, v]) => el('option', { value: k, selected: draft.category === k }, v.label)));
    const title = el('h2', {}, draft.name || categoryOf(draft.category).label);
    const weight = el('input', { type: 'number', min: 0, step: 'any', inputMode: 'decimal', value: draft.poids_g ?? '' });
    weight.addEventListener('input', () => {
      const grams = Number(weight.value);
      if (weight.value !== '' && Number.isFinite(grams) && grams >= 0) draft.poids_g = grams;
      else delete draft.poids_g;
      saveSoon();
    });
    const weightRow = el('div', {}, el('label', {}, 'Poids en grammes (facultatif)'), weight,
      zipfOn ? button('Lire ce patch (loi de Zipf)', async () => { if (await save()) openPatch(draft.id); }) : null);
    weightRow.hidden = draft.category !== 'trouvaille';
    category.addEventListener('change', async () => {
      draft.category = category.value;
      title.textContent = draft.name || categoryOf(draft.category).label;
      weightRow.hidden = draft.category !== 'trouvaille';
      await save();
    });
    const name = el('input', { type: 'text', value: draft.name, placeholder: 'Nom (facultatif)' });
    name.addEventListener('input', () => { draft.name = name.value; saveSoon(); });
    const note = el('textarea', { rows: 3, placeholder: 'Note' }, draft.note);
    note.addEventListener('input', () => { draft.note = note.value; saveSoon(); });
    const photos = el('div', { className: 'photos' });
    for (const url of photoUrls) URL.revokeObjectURL(url);      // libère les aperçus du rendu précédent
    photoUrls = [];
    for (const photo of draft.photos) {
      const url = URL.createObjectURL(new Blob([photo.data], { type: photo.type || 'image/jpeg' }));
      photoUrls.push(url);
      const soil = el('select', {}, el('option', { value: '' }, 'Sol : non précisé'), SOILS.map((s) => el('option', { value: s, selected: photo.sol === s }, `Sol : ${s}`)));
      soil.addEventListener('change', async () => { photo.sol = soil.value; await save(); });
      photos.append(el('figure', {}, el('img', { src: url, alt: 'Photo du point' }), soil,
        button('Supprimer la photo', async () => {
          if (!confirm('Supprimer cette photo du téléphone ?')) return;
          draft.photos = draft.photos.filter((p) => p !== photo);
          await save();
          renderPanel();
        }, 'lien')));
    }
    const addPhoto = button('Ajouter une photo', () => {
      const input = $('photo-fichier');
      input.value = '';
      input.onchange = async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        try {
          const data = await shrinkPhoto(file);
          // La fiche a pu être fermée puis rouverte pendant la réduction : la photo va dans la copie ouverte.
          const target = openRecords.get(draft.id) || draft;
          target.photos.push({ id: uid('ph'), type: 'image/jpeg', data, sol: '', taken_at: new Date().toISOString() });
          if (target === draft) await save();
          else await dbSet(target.id, Object.assign(target, { updated_at: new Date().toISOString(), envoye: false }), 'perso');
          if (panelStack.length) renderPanel();
        } catch (err) {
          notify('Photo illisible : réessayer.');
        }
      };
      input.click();
    });
    return [
      el('p', { className: 'fiche-type' }, 'Mon point'),
      title,
      el('p', { className: 'petit' }, `${formatCoords([draft.lon, draft.lat])}${Number.isFinite(draft.precision_m) ? ` (± ${draft.precision_m} m)` : ''} · ${formatMoment(draft.created_at)}`),
      el('label', {}, 'Catégorie'), category,
      el('label', {}, 'Couleur (à vous de lui donner un sens)'), colorRow(draft, save), weightRow,
      el('label', {}, 'Nom'), name,
      el('label', {}, 'Note'), note,
      pointObservationForm(draft, save),
      el('h3', {}, 'Photos'), photos, addPhoto,
      el('p', { className: 'petit' }, 'Pour une photo du sol, préciser sa nature : elle servira plus tard à juger ce qu’une IA sait reconnaître.'),
      el('div', { className: 'ligne-boutons' },
        button('Retour vers ce point', () => { closePanel(); guideTo([draft.lon, draft.lat], draft.name || 'ce point'); }),
        button('Supprimer le point', async () => {
          if (!confirm('Supprimer ce point et ses photos du téléphone ?')) return;
          forget();
          draft.supprime = true;
          await dbDelete(draft.id, 'perso');
          await refreshPersoLayer();
          closePanel();
        }, 'bouton-danger')),
    ];
  }, { replace: !existing });
  if (!existing) await save();
}

function colorRow(draft, save) {
  const row = el('div', { className: 'couleurs' });
  for (const [key, color] of [['', null], ...Object.entries(COLORS)]) {
    const chip = button(color ? '' : 'Aucune', async () => {
      if (key) draft.couleur = key;
      else delete draft.couleur;
      for (const other of row.children) other.setAttribute('aria-pressed', String(other === chip));
      await save();
    }, 'couleur');
    if (color) { chip.style.background = color; chip.setAttribute('aria-label', key); }
    chip.setAttribute('aria-pressed', String((draft.couleur || '') === key));
    row.append(chip);
  }
  return row;
}

function pointObservationForm(draft, save) {
  const observation = draft.observation || {};
  const select = (field, choices, placeholder) => el('select', { required: field === 'resultat' },
    placeholder ? el('option', { value: '' }, placeholder) : null,
    Object.entries(choices).map(([value, label]) => el('option', { value, selected: observation[field] === value }, label)));
  const result = select('resultat', OBSERVATION_RESULTS, 'Choisir un résultat');
  const date = el('input', { type: 'date', required: true, value: observation.date || today() });
  const context = select('contexte', OBSERVATION_CONTEXTS);
  const check = select('verification', OBSERVATION_CHECKS);
  const reference = el('input', { type: 'text', maxLength: 500, value: observation.reference || '' });
  const hypothesis = el('input', { type: 'text', maxLength: 80, value: observation.hypothese || '',
    pattern: '[A-Za-z0-9_.:\\-]{1,80}', placeholder: 'Ex. MON-HYDRO-01', autocapitalize: 'characters' });
  const method = el('input', { type: 'text', maxLength: 500, value: observation.methode || '',
    placeholder: 'Ex. détecteur et réglages, batée ou méthode de labo' });
  const conditions = el('textarea', { rows: 2, maxLength: 2000, placeholder: 'Ex. durée, surface ou volume, profondeur, nature du sol' },
    observation.conditions || '');
  const status = el('p', { className: 'petit', role: 'status' });
  const submit = el('button', { type: 'submit', className: 'bouton-secondaire' }, 'Enregistrer l’observation');
  const field = (name, label, control) => {
    control.id = `observation-${name}`;
    return [el('label', { htmlFor: control.id }, label), control];
  };
  const form = el('form', {},
    field('resultat', 'Résultat', result), field('date', 'Date de l’observation', date),
    field('contexte', 'Contexte du prélèvement ou de la recherche', context),
    field('verification', 'Vérification utilisée', check), field('reference', 'Référence de la preuve (facultatif)', reference),
    field('hypothese', 'Identifiant de l’essai (facultatif)', hypothesis), field('methode', 'Méthode', method),
    field('conditions', 'Effort de recherche et conditions', conditions), submit, status);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const previous = draft.observation;
    const next = { resultat: result.value, date: date.value, contexte: context.value, verification: check.value,
      reference: reference.value.trim(), hypothese: hypothesis.value.trim().toUpperCase(), methode: method.value.trim(),
      conditions: conditions.value.trim() };
    if (next.resultat === 'non_detecte' && (!next.methode || !next.conditions)) {
      status.textContent = 'Préciser la méthode et l’effort pour utiliser cette recherche dans un essai.';
      return;
    }
    submit.disabled = true;
    try {
      draft.observation = { ...next, updated_at: new Date().toISOString() };
      if (await save()) {
        status.textContent = 'Observation enregistrée. Elle sera jointe au journal au prochain envoi.';
      } else {
        draft.observation = previous;
        status.textContent = 'L’observation reste à enregistrer.';
      }
    } finally {
      submit.disabled = false;
    }
  });
  return el('details', { className: 'carte-info' }, el('summary', {}, 'Observation de terrain'),
    el('p', { className: 'petit' }, 'Décrire le résultat et le contexte. Une recherche sans détection vaut pour les conditions indiquées.'), form);
}

function openPersoPoint(id) {
  editPersoPoint(id);
}

async function shrinkPhoto(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  canvas.width = 0;
  canvas.height = 0;
  return blob.arrayBuffer();     // octets plutôt qu'un Blob : plus sûr dans IndexedDB sur iOS
}

// --- Trace --------------------------------------------------------------------------------------

function keepTrace() {
  // Écrite en cours de route : si le téléphone referme l'appli, seules les dernières positions manquent.
  if (!currentTrace || currentTrace.points.length < 2) return;
  dbSet(currentTrace.id, currentTrace, 'traces').then(() => { traceUnsaved = false; }, () => {
    if (!traceUnsaved) notify('La trace ne s’enregistre plus (téléphone plein ?) : libérer de la place sans fermer l’appli.');
    traceUnsaved = true;
  });
}

let traceUnsaved = false;

async function reportCutTrace() {
  // Une trace sans fin est une trace coupée : le téléphone a refermé l'appli, ou la batterie s'est vidée.
  for (const trace of await dbAll('traces')) {
    if (trace.ended_at || trace.zone || trace.importee || trace.id === currentTrace?.id || !trace.points?.length) continue;
    const last = new Date(trace.points.at(-1)[2]).toISOString();
    await dbSet(trace.id, { ...trace, ended_at: last }, 'traces');
    notify(`Trace coupée le ${formatMoment(last)} : l’appli s’est fermée. ${trace.points.length} positions sont gardées. Toucher « Trace » pour en relancer une.`);
  }
}

async function toggleTrace() {
  if (traceWatch !== null || currentTrace) {
    if (traceWatch !== null) navigator.geolocation.clearWatch(traceWatch);
    traceWatch = null;
    if (currentTrace && currentTrace.points.length > 1) {
      currentTrace.ended_at = new Date().toISOString();
      try {
        await dbSet(currentTrace.id, currentTrace, 'traces');
        notify(`Trace enregistrée : ${currentTrace.points.length} positions.`);
      } catch (err) {
        refreshAwake();
        return notify('Trace pas encore enregistrée (téléphone plein ?) : libérer de la place sans fermer l’appli, puis toucher de nouveau « Trace ».');
      }
    } else if (currentTrace) notify('Trace arrêtée : aucune position assez précise n’a été reçue.');
    currentTrace = null;
    traceUnsaved = false;
    refreshAwake();
    $('trace-indicateur').hidden = true;
    $('bouton-trace').classList.remove('actif');
    await refreshPersoLayer();
    return;
  }
  if (!navigator.geolocation) return notify('Position indisponible sur cet appareil.');
  visible.perso = true;                    // une trace en cours se voit toujours
  applyVisibility();
  currentTrace = { id: uid('tr'), started_at: new Date().toISOString(), points: [], envoye: false };
  $('trace-indicateur').hidden = false;
  $('bouton-trace').classList.add('actif');
  traceWatch = navigator.geolocation.watchPosition(async (pos) => {
    const p = [pos.coords.longitude, pos.coords.latitude, Date.now()];
    setPosition(pos.coords);
    if (pos.coords.accuracy > TRACE_ACCURACY) return;      // une position à 1 500 m près ajouterait des kilomètres
    const last = currentTrace.points[currentTrace.points.length - 1];
    if (!last || distanceMetres(last, p) >= 5) {
      currentTrace.points.push(p);
      if (currentTrace.points.length % 10 === 0) keepTrace();
      refreshTraceLayer(false);
    }
  }, (err) => {
    if (err.code === 1) {
      notify('Position refusée : la trace ne peut pas s’enregistrer.');
      toggleTrace();
    }
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 60000 });
  const awake = await refreshAwake();
  if (!currentTrace) return;
  notify(awake
    ? 'Trace en cours. L’écran reste allumé : garder l’appli ouverte.'
    : 'Trace en cours. Elle s’arrête si l’écran se verrouille : Réglages › Luminosité et affichage › Verrouillage auto › Jamais.');
}

// --- Retour au véhicule (ou vers un point) ------------------------------------------------------

const PARKED = 'Véhicule';
const MOVED_FROM = 'Position précédente :';

async function parkVehicle(previous) {
  // Un seul point « Véhicule », déplacé à chaque arrêt. L'ancienne position reste dans sa note, au cas où.
  const { lonlat, accuracy } = await currentPositionOnce();
  const now = new Date().toISOString();
  let record = { id: uid('pt'), category: 'vehicule', name: PARKED, note: '', photos: [] };
  if (previous?.name === PARKED) {
    const kept = String(previous.note || '').split('\n').filter((line) => line && !line.startsWith(MOVED_FROM));
    const moved = `${MOVED_FROM} ${formatCoords([previous.lon, previous.lat])} (${formatMoment(previous.created_at)})`;
    record = { ...previous, note: [moved, ...kept].join('\n') };
  }
  Object.assign(record, { lon: lonlat[0], lat: lonlat[1], precision_m: Math.round(accuracy), created_at: now,
    updated_at: now, envoye: false });
  await dbSet(record.id, record, 'perso');
  await refreshPersoLayer();
  closePanel();
  notify(`Véhicule enregistré à votre position (± ${record.precision_m} m).`);
}

function parkButton(label, previous, className) {
  const node = button(label, async () => {
    if (previous && !confirm(`Remplacer la position du véhicule posée le ${formatMoment(previous.created_at)} par votre position actuelle ?`)) return;
    node.disabled = true;
    try {
      await parkVehicle(previous);
    } catch (err) {
      notify(errorText(err));
    } finally {
      node.disabled = false;
    }
  }, className);
  return node;
}

async function openVehicle() {
  const target = (await dbAll('perso')).filter((p) => p.category === 'vehicule')
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  if (!target) {
    openPanel(() => [el('h2', {}, 'Retour au véhicule'),
      el('p', {}, 'Aucun point « Véhicule ou campement » pour l’instant. En arrivant, poser un point à sa position.'),
      el('div', { className: 'ligne-boutons' }, parkButton('Poser le véhicule à ma position', null, 'bouton-principal'))]);
    return;
  }
  const parkedToday = new Date(target.created_at).toDateString() === new Date().toDateString();
  guideTo([target.lon, target.lat], !target.name || target.name === PARKED ? 'le véhicule' : target.name, () => [
    el('p', { className: parkedToday ? 'petit' : 'avertissement' }, `Position posée le ${formatMoment(target.created_at)}.`
      + (parkedToday ? '' : ' Le véhicule a peut-être bougé depuis.')),
    parkButton('Le véhicule est maintenant ici', target)]);
}

function formatAge(ms) {
  if (ms < 90000) return `${Math.round(ms / 1000)} s`;
  return ms < 5400000 ? `${Math.round(ms / 60000)} min` : `${Math.round(ms / 3600000)} h`;
}

function guideTo(target, label, extra = () => []) {
  stopGuide();
  const arrow = el('div', { className: 'fleche' }, '↑');
  const distance = el('p', { className: 'guide-distance' }, 'Recherche de la position…');
  const detail = el('p', { className: 'petit' }, '');
  const quality = el('p', { className: 'petit' }, '');
  let heading = null;
  let turn = 0;                          // angle cumulé : la flèche passe par le plus court chemin, même au nord
  let drawnAt = 0;
  let problem = '';
  let seen = false;
  const draw = () => {
    drawnAt = Date.now();
    if (!lastPosition) return;
    const age = drawnAt - lastPositionAt;
    const vague = lastAccuracy > WORST_ACCURACY;
    const b = bearingDegrees(lastPosition, target);
    turn += ((((b - (heading || 0) - turn) % 360) + 540) % 360) - 180;
    arrow.style.transform = `rotate(${turn}deg)`;
    arrow.hidden = vague;
    distance.textContent = vague ? 'Position trop imprécise pour guider' : `${formatDistance(distanceMetres(lastPosition, target))} vers ${label}`;
    detail.textContent = vague ? 'Rester à découvert : la distance reviendra avec une meilleure position.'
      : `Cap ${Math.round(b)}°${heading === null ? ' (boussole non activée : la flèche indique le nord en haut)' : ''}.`;
    quality.textContent = `Position à ± ${formatDistance(lastAccuracy)}${age > 30000 ? `, vieille de ${formatAge(age)}` : ''}.${problem}`;
    quality.className = age > 30000 || vague ? 'avertissement' : 'petit';
  };
  const drawLine = () => {
    if (lastPosition) mapInstance?.getSource('vers-vehicule')?.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: [lastPosition, target] } });
  };
  const frame = () => {
    // Le but et la position restent visibles au-dessus du panneau.
    if (!mapInstance) return;
    const box = mapInstance.getContainer().getBoundingClientRect();
    const bottom = box.bottom - $('panneau').getBoundingClientRect().top + 20;
    const bounds = new maplibregl.LngLatBounds(target, target);
    if (lastPosition && lastAccuracy <= WORST_ACCURACY) bounds.extend(lastPosition);
    mapInstance.fitBounds(bounds, { maxZoom: 15, duration: 800,
      padding: box.height - bottom > 130 ? { top: 70, bottom, left: 40, right: 40 } : 20 });
  };
  const compass = button('Activer la boussole', async () => {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const answer = await DeviceOrientationEvent.requestPermission();
        if (answer !== 'granted') {
          return notify(isAndroid() ? 'Boussole refusée. Dans Chrome : menu ⋮ › Paramètres › Paramètres du site › Capteurs de mouvement, les autoriser, puis réessayer.' : 'Boussole refusée.');
        }
      }
      if (vehicleWatch === null) return;       // guidage fermé pendant la question du téléphone
      headingHandler = (event) => {
        heading = compassHeading(event, screen.orientation?.angle ?? window.orientation ?? 0) ?? heading;
        if (Date.now() - drawnAt >= 200) draw();                                  // cinq fois par seconde suffisent
      };
      window.addEventListener(compassEvent(), headingHandler, true);
      compass.hidden = true;
      const asked = headingHandler;
      setTimeout(() => {
        // Certains téléphones n'ont pas de boussole : le dire, plutôt que laisser croire que la flèche tourne.
        if (headingHandler !== asked || heading !== null) return;
        window.removeEventListener(compassEvent(), headingHandler, true);
        headingHandler = null;
        compass.hidden = false;
        notify('Aucune boussole trouvée sur ce téléphone. La flèche reste comme sur une carte, nord en haut : suivre plutôt le point bleu sur la carte.');
      }, 4000);
    } catch (err) {
      notify('Boussole indisponible sur cet appareil.');
    }
  });
  openPanel(() => [el('p', { className: 'fiche-type' }, 'Vers'), el('h2', {}, label), arrow, distance, quality, detail, compass,
    ...extra(),
    el('p', { className: 'petit' }, 'Ligne droite : elle peut traverser un titre accordé ou passer près d’un ancien puits. Regarder la carte avant de partir. Ne remplace ni une carte papier ni une balise de détresse.')]);
  vehicleWatch = navigator.geolocation?.watchPosition((pos) => {
    problem = '';
    setPosition(pos.coords);
    draw();
    drawLine();
    if (!seen && lastAccuracy <= WORST_ACCURACY) frame();
    seen = seen || lastAccuracy <= WORST_ACCURACY;
  }, (err) => {
    // Une dernière position connue reste affichée avec son âge ; l'erreur s'ajoute sans l'effacer.
    problem = err.code === 1 ? ' Position refusée : voir Réglages.' : ' La position n’arrive plus, la recherche continue.';
    if (lastPosition) draw();
    else distance.textContent = err.code === 1 ? 'Position refusée : voir Réglages.' : 'Position pas encore trouvée.';
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 60000 }) ?? null;
  guideTimer = setInterval(draw, 5000);
  refreshAwake();
  draw();
  drawLine();
  frame();
}

let guideTimer = null;

// L'iPhone donne le cap dans « deviceorientation ». Chrome sur Android n'y met qu'un angle sans rapport avec le nord :
// la vraie boussole arrive par « deviceorientationabsolute ».
const compassEvent = () => ('ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation');

function compassHeading(event, turned = 0) {
  if (Number.isFinite(event.webkitCompassHeading)) return (event.webkitCompassHeading + turned + 360) % 360;
  return event.absolute && Number.isFinite(event.alpha) ? (360 - event.alpha + turned + 360) % 360 : null;
}

function stopGuide() {
  if (guideTimer === null) return;
  clearInterval(guideTimer);
  guideTimer = null;
  if (vehicleWatch !== null) navigator.geolocation.clearWatch(vehicleWatch);
  vehicleWatch = null;
  if (headingHandler) window.removeEventListener(compassEvent(), headingHandler, true);
  headingHandler = null;
  refreshAwake();
  mapInstance?.getSource('vers-vehicule')?.setData({ type: 'FeatureCollection', features: [] });
}

// --- Journal et envoi ---------------------------------------------------------------------------

async function updateBadge(points) {
  try {
    const pending = (await dbAll('journal')).filter((e) => !e.envoye).length
      + (points || await dbAll('perso')).filter((p) => !p.envoye).length
      + (await dbAll('traces')).filter((t) => !t.envoye).length
      + Object.values(topReturns).filter((r) => r.a_envoyer).length;
    $('journal-badge').hidden = pending === 0;
    $('journal-badge').textContent = String(pending);
  } catch (err) { /* sans badge */ }
}

function stamp(record) {
  // Empreinte d'un enregistrement au moment où il est préparé pour l'envoi : s'il change avant la fin du
  // partage, il n'est pas marqué « envoyé ».
  return String(record.updated_at || record.ended_at || record.created_at || '');
}

async function openJournal() {
  // Relu à chaque affichage (y compris au retour d'une sortie) : la liste et l'envoi sont toujours à jour.
  const render = () => {
    const entries = [...journalCache].sort((a, b) => String(b.date || b.created_at).localeCompare(String(a.date || a.created_at)));
    const zones = (savedTraces || []).filter((t) => t.zone);
    preparedShare = null;
    const sentPhotos = el('div', {});
    let resend = false;
    // Préparé à l'avance : le partage doit suivre le toucher sans attente.
    const prepare = async () => {
      preparedShare = null;
      const alreadySent = await prepareShare(resend);
      if (!alreadySent || sentPhotos.childNodes.length) return;
      const box = el('input', { type: 'checkbox' });
      box.addEventListener('change', () => { resend = box.checked; prepare(); });
      sentPhotos.append(el('label', { className: 'bascule' }, box, ` Renvoyer aussi les photos déjà envoyées (${alreadySent})`));
    };
    prepare();
    return [
      el('h2', {}, 'Journal de terrain'),
      el('p', { className: 'petit' }, 'Privé : reste sur ce téléphone jusqu’à l’envoi. Envoyer après chaque sortie : si le téléphone effaçait un jour les données de l’appli, ce qui n’est pas envoyé serait perdu.'),
      el('div', { className: 'ligne-boutons' },
        button('Nouvelle sortie', (event) => { event.currentTarget.disabled = true; editEntry(null); }, 'bouton-principal'),
        button('Dessiner une zone fouillée', startZone),
        button('Envoyer', shareAll),
        button('Copier le journal', copyJournal),
        button('Importer un GPX ou un journal', importGpx)),
      sentPhotos,
      el('p', { className: 'petit' }, 'L’envoi contient tout, avec les positions exactes et les heures : sorties, points (véhicule compris), traces, zones fouillées, retours du classement et nouvelles photos. À envoyer seulement à une personne de confiance.'),
      el('div', {}, entries.map((e) => button(`${formatDate(e.date) || '—'} · ${e.zone || 'sans zone'}${e.envoye ? '' : ' · non envoyé'}`, () => editEntry(e.uid), 'choix'))),
      zones.length ? el('h3', {}, 'Zones fouillées') : null,
      ...zones.map((z) => button(`${zoneTitle(z)}${z.envoye ? '' : ' · non envoyé'}`, () => openZone(z.id), 'choix')),
      el('h3', {}, 'Option'),
      ...zipfSwitch(),
    ];
  };
  journalCache = await dbAll('journal');
  savedTraces = await dbAll('traces');
  openPanel(render);
}

let journalCache = [];

function cacheEntry(entry, removed) {
  journalCache = journalCache.filter((e) => e.uid !== entry.uid);
  if (!removed) journalCache.push({ ...entry });
}

async function editEntry(id) {
  const existing = id ? await openRecord(id, 'journal') : null;
  const entry = existing || { uid: uid('j'), created_at: new Date().toISOString(), date: today(),
    zone: currentLot?.zone?.label || '', envoye: false };
  const save = async () => {
    entry.envoye = false;
    entry.updated_at = new Date().toISOString();
    try {
      await dbSet(entry.uid, entry, 'journal');
      cacheEntry(entry);
      updateBadge();
    } catch (err) {
      notify('Enregistrement impossible (téléphone plein ?) : copier le texte ailleurs par sécurité.');
    }
  };
  if (!existing) await save();
  openPanel(() => {
    const nodes = [el('h2', {}, 'Sortie'), el('p', { className: 'petit' }, 'Enregistré à chaque frappe.')];
    for (const [key, label, type] of JOURNAL_FIELDS) {
      const input = type === 'textarea' ? el('textarea', { rows: 3 }, entry[key] || '')
        : el('input', { type, value: entry[key] || '' });
      input.addEventListener('input', () => { entry[key] = input.value; save(); });
      nodes.push(el('label', {}, label), input);
      if (key === 'sol') {
        nodes.push(el('div', { className: 'puces' }, SOILS.map((s) => button(s, () => {
          input.value = input.value ? `${input.value}, ${s}` : s;
          entry.sol = input.value;
          save();
        }, 'puce'))));
      }
    }
    nodes.push(el('div', { className: 'ligne-boutons' }, button('Supprimer cette sortie', async () => {
      if (!confirm('Supprimer cette sortie du téléphone ?')) return;
      await dbDelete(entry.uid, 'journal');
      cacheEntry(entry, true);
      updateBadge();
      backPanel();
    }, 'bouton-danger')));
    return nodes;
  });
}

function journalDocument(entries, points, traces = []) {
  const fields = JOURNAL_FIELDS.map(([k]) => k);
  const journal = { format: JOURNAL_FORMAT, exported_at: new Date().toISOString(), entries: entries.map((e) => {
    const out = { uid: e.uid, created_at: e.created_at || '' };
    for (const f of fields) out[f] = typeof e[f] === 'string' ? e[f] : '';
    return out;
  }) };
  const observations = points.filter((p) => p.observation).map((p) => ({
    ...p.observation, point_id: p.id, lon: p.lon, lat: p.lat,
  }));
  if (observations.length) journal.observations = observations;
  const finds = points.filter((p) => p.category === 'trouvaille').map((p) => ({ id: p.id, lon: p.lon, lat: p.lat,
    created_at: p.created_at, name: p.name || '', note: p.note || '', couleur: COLORS[p.couleur] ? p.couleur : '',
    poids_g: Number.isFinite(p.poids_g) ? p.poids_g : null, precision_m: Number.isFinite(p.precision_m) ? p.precision_m : null }));
  journal.trouvailles = finds;             // même vides : un envoi complet remplace le précédent sur le PC
  const zones = traces.filter((t) => t.zone).map((z) => ({ id: z.id, date: z.date || '', name: z.name || '', note: z.note || '',
    appareil: z.appareil || '', minutes: Number.isFinite(z.minutes) ? z.minutes : null, contour: z.points.map((p) => [p[0], p[1]]) }));
  journal.zones_fouillees = zones;
  journal.classement = topExport(topReturns);
  return journal;
}

function categoryOf(key) {
  return Object.prototype.hasOwnProperty.call(CATEGORIES, key) ? CATEGORIES[key] : CATEGORIES.autre;
}

function photoFileName(point, photo, index) {
  // L'identifiant du point est dans le nom : chaque photo se rattache à son point du fichier GPX.
  const label = (point.name || point.category || 'point').replace(/[^A-Za-z0-9À-ÿ_-]+/g, '-').slice(0, 40);
  return `photo-${point.id}-${label}-${photo.sol || 'sol-non-precise'}-${index + 1}.jpg`.replace(/\s+/g, '-');
}

function gpxDocument(points, traces) {
  const wpts = points.map((p) => {
    const grams = p.category === 'trouvaille' && Number.isFinite(p.poids_g) ? p.poids_g : null;
    const links = (p.photos || []).map((photo, i) => `<link href="${xmlEscape(photoFileName(p, photo, i))}"><text>photo ${i + 1}</text></link>`).join('');
    return `  <wpt lat="${p.lat}" lon="${p.lon}"><time>${xmlEscape(p.created_at)}</time><name>${xmlEscape(p.name || categoryOf(p.category).label)}</name><desc>${xmlEscape([categoryOf(p.category).label, COLORS[p.couleur] ? p.couleur : '', grams === null ? '' : `${grams} g`, p.note].filter(Boolean).join(' — '))}</desc>${links}<type>${xmlEscape(p.category)}</type><extensions><gold-id>${xmlEscape(p.id)}</gold-id>${p.note ? `<gold-note>${xmlEscape(p.note)}</gold-note>` : ''}${Number.isFinite(p.precision_m) ? `<gold-precision-m>${p.precision_m}</gold-precision-m>` : ''}${COLORS[p.couleur] ? `<gold-couleur>${p.couleur}</gold-couleur>` : ''}${grams === null ? '' : `<gold-poids-g>${grams}</gold-poids-g>`}</extensions></wpt>`;
  });
  const trks = traces.filter((t) => t.points.length > 1).map((t) => `  <trk><name>${xmlEscape(t.zone ? zoneTitle(t) : `Trace ${t.started_at}`)}</name>${t.zone ? '<type>zone-fouillee</type>' : ''}<trkseg>\n${(t.zone ? [...t.points, t.points[0]] : t.points).map((q) => `    <trkpt lat="${q[1]}" lon="${q[0]}"><time>${new Date(q[2]).toISOString()}</time></trkpt>`).join('\n')}\n  </trkseg></trk>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Gold Terrain" xmlns="http://www.topografix.com/GPX/1/1">\n${wpts.concat(trks).join('\n')}\n</gpx>\n`;
}

let shareTurn = 0;

async function prepareShare(resend) {
  const turn = ++shareTurn;          // case cochée puis décochée très vite : seule la dernière demande compte
  // Le journal et le GPX sont toujours complets. Les photos des points déjà envoyés ne repartent que sur demande :
  // après deux semaines, un courriel les refuserait toutes ensemble. Renvoie le nombre de photos déjà envoyées.
  await flushPending();
  const entries = await dbAll('journal');
  const points = await dbAll('perso');
  const traces = await dbAll('traces');
  const day = today();
  // Chrome sur Android refuse de partager .json et .gpx : les mêmes contenus partent en .txt. L'import lit le contenu,
  // pas le nom du fichier.
  const file = (text, name, type) => (isAndroid() ? new File([text], `${name}.txt`, { type: 'text/plain' }) : new File([text], name, { type }));
  const files = [
    file(JSON.stringify(journalDocument(entries, points, traces), null, 2), `journal-${day}.json`, 'application/json'),
    file(gpxDocument(points, traces), `mes-points-${day}.gpx`, 'application/gpx+xml'),
  ];
  let alreadySent = 0;
  for (const p of points) {
    if (p.envoye) alreadySent += (p.photos || []).length;
    if (p.envoye && !resend) continue;
    (p.photos || []).forEach((photo, i) => {
      files.push(new File([photo.data], photoFileName(p, photo, i), { type: 'image/jpeg' }));
    });
  }
  const snapshot = (list, key) => list.map((r) => [r[key], stamp(r)]);
  if (turn !== shareTurn) return alreadySent;
  preparedShare = { files, ids: { journal: snapshot(entries, 'uid'), perso: snapshot(points, 'id'), traces: snapshot(traces, 'id'),
    classement: Object.values(topReturns).filter((r) => r.a_envoyer).map((r) => [r.id, r.a_envoyer]) } };
  return alreadySent;
}

function downloadShare(files) {
  const labels = ['Télécharger le journal JSON', 'Télécharger les points et traces GPX'];
  openPanel(() => [el('h2', {}, 'Télécharger les fichiers du journal'),
    ...files.map((file, i) => button(labels[i] || `Télécharger la photo ${i - 1}`, () => {
      const url = URL.createObjectURL(file);
      el('a', { href: url, download: file.name.replace(/\.(json|gpx)\.txt$/, '.$1') }).click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }, 'choix')),
  ]);
}

function shareAll() {
  // Appelé directement par le toucher : aucune attente avant navigator.share (sinon iOS refuse).
  if (!preparedShare) return notify('Préparation en cours, réessayer dans une seconde.');
  const payload = { files: preparedShare.files };      // fichiers seuls : iOS échoue sur fichiers + texte
  const ids = preparedShare.ids;
  if (navigator.share && navigator.canShare?.(payload)) {
    navigator.share(payload).then(() => markSent(ids)).catch((err) => {
      if (err?.name !== 'AbortError') downloadShare(payload.files);
    });
  } else {
    downloadShare(payload.files);
  }
}

async function markSent(ids) {
  let changed = 0;
  for (const [store, list] of Object.entries(ids)) {
    if (store === 'classement') continue;
    for (const [key, sentStamp] of list) {
      const record = await dbGet(key, store);
      if (!record) continue;
      if (stamp(record) !== sentStamp) { changed += 1; continue; }   // modifié pendant l'envoi : reste à envoyer
      record.envoye = true;
      await dbSet(key, record, store);
      if (store === 'journal') cacheEntry(record);
    }
  }
  await topSent(ids.classement);
  updateBadge();
  notify(changed ? `Envoyé. ${changed} élément(s) modifié(s) entre-temps restent à envoyer.`
    : 'Envoyé. Les données restent aussi sur le téléphone.');
}

async function copyJournal() {
  const [entries, points, traces] = await Promise.all([dbAll('journal'), dbAll('perso'), dbAll('traces')]);
  const text = JSON.stringify(journalDocument(entries, points, traces), null, 2);
  try {
    await navigator.clipboard.writeText(text);
    notify('Journal copié, avec la position exacte des trouvailles et des zones fouillées : à coller seulement dans un message privé.');
  } catch (err) {
    openPanel(() => [el('h2', {}, 'Journal (texte)'), el('p', { className: 'petit' }, 'Sélectionner tout le texte, puis « Copier ». Il contient la position exacte des trouvailles.'),
      el('textarea', { rows: 14, readOnly: true }, text)]);
  }
}

async function importJournal(text) {
  // Remet sur le téléphone un journal envoyé plus tôt. Ce qui est déjà là n'est jamais remplacé.
  const doc = JSON.parse(text);
  if (doc?.format !== JOURNAL_FORMAT) throw new UserError('Ce fichier n’est pas un journal de Gold Terrain.');
  const list = (key) => (Array.isArray(doc[key]) ? doc[key] : []);
  const place = (p) => Number.isFinite(p.lon) && Number.isFinite(p.lat);
  const words = (value) => (typeof value === 'string' ? value : '');
  const points = await dbAll('perso');
  let added = 0;
  const put = async (store, id, record) => {
    if (typeof id !== 'string' || !id || await dbGet(id, store)) return;
    await dbSet(id, record, store);
    added += 1;
  };
  for (const e of list('entries')) {
    await put('journal', e.uid, { ...Object.fromEntries(JOURNAL_FIELDS.map(([k]) => [k, words(e[k])])), uid: e.uid, created_at: words(e.created_at), envoye: true });
  }
  const same = (p) => points.find((q) => Math.abs(q.lon - p.lon) < 1e-6 && Math.abs(q.lat - p.lat) < 1e-6);
  for (const p of list('trouvailles')) {
    if (!place(p) || same(p)) continue;
    await put('perso', p.id, { id: p.id, category: 'trouvaille', name: words(p.name), note: words(p.note), lon: p.lon, lat: p.lat,
      created_at: words(p.created_at), photos: [], envoye: true, ...(COLORS[p.couleur] ? { couleur: p.couleur } : {}),
      ...(Number.isFinite(p.poids_g) ? { poids_g: p.poids_g } : {}), ...(Number.isFinite(p.precision_m) ? { precision_m: p.precision_m } : {}) });
  }
  for (const o of list('observations')) {
    if (!place(o)) continue;
    const { point_id: id, lon, lat, ...observation } = o;
    const point = await dbGet(id, 'perso') || same(o);
    if (!point) await put('perso', id, { id, category: 'autre', name: '', note: '', lon, lat, created_at: words(o.updated_at), photos: [], envoye: true, observation });
    else if (!point.observation) await dbSet(point.id, { ...point, observation }, 'perso');
  }
  for (const z of list('zones_fouillees')) {
    const corners = Array.isArray(z.contour) ? z.contour.filter((c) => Number.isFinite(c?.[0]) && Number.isFinite(c?.[1])) : [];
    if (corners.length < 3) continue;
    const at = Number.isNaN(Date.parse(z.date)) ? new Date().toISOString() : new Date(z.date).toISOString();
    await put('traces', z.id, { id: z.id, zone: true, points: corners.map(([lon, lat]) => [lon, lat, Date.parse(at)]), name: words(z.name), note: words(z.note),
      appareil: words(z.appareil), minutes: Number.isFinite(z.minutes) ? z.minutes : null, date: words(z.date), started_at: at, updated_at: at, envoye: true });
  }
  for (const r of list('classement')) {
    if (typeof r.id !== 'string' || topReturns[r.id]?.statut || !place(r)) continue;
    topReturns[r.id] = { ...topReturns[r.id], ...r };
    added += 1;
  }
  await dbSet('classement', topReturns);
  return added;
}

async function importTracks(doc) {
  // Traces et itinéraires d'une autre appli (Trilobite…), posés sur la carte avec « Mes points et traces ».
  const known = new Set((await dbAll('traces')).map((t) => t.importee).filter(Boolean));
  let added = 0;
  for (const [tag, dots] of [['trkseg', 'trkpt'], ['rte', 'rtept']]) {
    for (const line of [...doc.getElementsByTagName(tag)]) {
      // Une zone fouillée revient par le journal, avec sa durée et ses notes, pas comme une simple trace.
      if (tag === 'trkseg' && line.parentNode?.getElementsByTagName('type')[0]?.textContent === 'zone-fouillee') continue;
      const points = [...line.getElementsByTagName(dots)].map((p) => [Number(p.getAttribute('lon')), Number(p.getAttribute('lat')),
        Date.parse(p.getElementsByTagName('time')[0]?.textContent || '') || 0]).filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat) && (lon || lat));
      if (points.length < 2) continue;
      const mark = `${points.length}|${points[0].join()}|${points.at(-1).join()}`;
      if (known.has(mark)) continue;
      known.add(mark);
      const id = uid('tr');
      await dbSet(id, { id, importee: mark, started_at: new Date(points[0][2] || Date.now()).toISOString(), points, envoye: true }, 'traces');
      added += 1;
    }
  }
  return added;
}

function importGpx() {
  const input = $('gpx-fichier');
  input.value = '';
  if (isAndroid()) input.removeAttribute('accept');      // Android ne connaît pas le type .gpx et griserait le fichier
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      if (text.trimStart().startsWith('{')) {
        const back = await importJournal(text);
        await refreshPersoLayer();
        refreshTopLayer();
        closePanel();
        return notify(back ? `${back} élément(s) du journal remis sur ce téléphone. Importer ensuite le GPX du même envoi pour les autres points et les traces.`
          : 'Tout ce que contient ce journal est déjà sur ce téléphone.');
      }
      const doc = new DOMParser().parseFromString(text, 'application/xml');
      if (doc.getElementsByTagName('parsererror').length) throw new UserError('Fichier GPX illisible.');
      const existing = await dbAll('perso');
      const known = new Set(existing.map((p) => `${Number(p.lat).toFixed(6)}|${Number(p.lon).toFixed(6)}|${p.name || ''}`));
      const ids = new Set(existing.map((p) => p.id));
      let added = 0;
      let skipped = 0;
      for (const w of [...doc.getElementsByTagName('wpt')]) {
        const lat = Number(w.getAttribute('lat'));
        const lon = Number(w.getAttribute('lon'));
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        const type = w.getElementsByTagName('type')[0]?.textContent || '';
        // Notre export écrit la catégorie à la place d'un nom vide, et garde l'identifiant du point.
        const own = /^pt-[\w-]{4,60}$/.exec(w.getElementsByTagName('gold-id')[0]?.textContent || '')?.[0];
        const written = w.getElementsByTagName('name')[0]?.textContent || '';
        const name = own && written === categoryOf(type).label ? '' : written;
        const key = `${lat.toFixed(6)}|${lon.toFixed(6)}|${name}`;
        if (known.has(key) || (own && ids.has(own))) { skipped += 1; continue; }       // déjà présent : pas de doublon
        known.add(key);
        const time = w.getElementsByTagName('time')[0]?.textContent || '';
        // Un point importé ne devient jamais « Véhicule » : le retour au véhicule ne doit viser que le
        // véhicule posé sur place, pas celui d'une ancienne sortie.
        const category = type !== 'vehicule' && Object.prototype.hasOwnProperty.call(CATEGORIES, type) ? type : 'autre';
        const created = Number.isNaN(Date.parse(time)) ? new Date().toISOString() : new Date(time).toISOString();
        const color = w.getElementsByTagName('gold-couleur')[0]?.textContent;
        const grams = parseFloat(w.getElementsByTagName('gold-poids-g')[0]?.textContent);
        const note = w.getElementsByTagName('gold-note')[0]?.textContent;
        const precision = parseFloat(w.getElementsByTagName('gold-precision-m')[0]?.textContent);
        const id = own || uid('pt');
        ids.add(id);
        await dbSet(id, { id, category, name, ...(Number.isFinite(precision) ? { precision_m: precision } : {}), ...(COLORS[color] ? { couleur: color } : {}), ...(Number.isFinite(grams) && grams >= 0 ? { poids_g: grams } : {}), note: note || w.getElementsByTagName('desc')[0]?.textContent || `Importé d’un GPX${type === 'vehicule' ? ' (ancien véhicule)' : ''}`,
          lon, lat, created_at: created, photos: [], envoye: true }, 'perso');
        added += 1;
      }
      const lines = await importTracks(doc);
      await refreshPersoLayer();
      if (added || lines) { visible.perso = true; applyVisibility(); }
      notify(`${added} point(s)${lines ? ` et ${lines} trace(s)` : ''} importé(s)${skipped ? `, ${skipped} déjà présent(s)` : ''}.`);
    } catch (err) {
      notify(err instanceof UserError ? err.message : 'Fichier illisible : choisir un GPX ou un journal de Gold Terrain.');
    }
  };
  input.click();
}

// --- Rendu de la carte --------------------------------------------------------------------------

async function renderMap(fullPointer) {
  const zoneKey = await chosenZone(fullPointer);
  const pointer = zoneView(fullPointer, zoneKey);
  const lotBlob = await readData(pointer, 'lot');
  const lot = JSON.parse(await lotBlob.text());
  if (lot.format !== LOT_FORMAT) throw new UserError('Données d’un format inconnu : mettre à jour l’appli.');
  const pmtilesNames = Object.entries(pointer.files).filter(([, f]) => f.kind !== 'lot').map(([name]) => name);
  const protocol = new pmtiles.Protocol();
  pmProtocol = protocol;
  pmPointer = pointer;
  pmLoaded.clear();
  lostFiles = [];
  for (const name of pmtilesNames.filter((n) => !n.startsWith('frise-'))) {
    if (!await openImage(name)) pmtilesNames.splice(pmtilesNames.indexOf(name), 1);
  }
  await loadRegion(fullPointer);
  await loadTopReturns();
  await loadZipf();
  for (const name of pmtilesNames.filter((n) => ['satellite', 'relief', 'mineralogie'].includes(n) || n.startsWith('frise-'))) clipBoxes.set(name, lot.zone.bbox);
  currentLot = lot;
  currentVersion = fullPointer;
  currentZoneKey = zoneKey;
  if (zoneKey) dbSet('zone-nom', lot.zone.label).catch(() => {});
  friseYears = pmtilesNames.filter((n) => /^frise-\d{4}$/.test(n)).map((n) => Number(n.slice(6))).sort((a, b) => a - b);
  setupFrise();

  $('zone-nom').textContent = lot.zone.label;
  const severalZones = (fullPointer.zones || []).length > 1;
  $('bouton-zone').hidden = !severalZones;
  $('zone-nom').hidden = severalZones;
  $('bouton-zone').textContent = `▾ ${lot.zone.label}`;
  setupGround(lot);
  setupAnalysis(lot);
  await restoreSoilAlert();
  freshness($('fraicheur'));
  freshness($('legende-fraicheur'));
  const [w, s, e, n] = lot.zone.bbox;
  const view = await restoreView(lot.zone.bbox, pmtilesNames.includes('satellite') || !!region?.names.includes('satellite-etat'));
  show('ecran-carte');

  if (mapInstance) { mapInstance.remove(); mapInstance = null; }
  maplibregl.removeProtocol?.('pmtiles');
  maplibregl.addProtocol('pmtiles', async (request, controller) => {
    const response = await protocol.tile(request, controller);
    // Une tuile raster hors couverture arrive à null. MapLibre attend une erreur 404 pour terminer la requête.
    if (response.data === null) throw new maplibregl.AJAXError(404, AWAY, request.url, new Blob());
    // Loin de la région détaillée, la carte garde ses tuiles larges : une tuile vide les effacerait, une erreur les laisse.
    const [, far] = /^pmtiles:\/\/region-carte\.pmtiles\/(\d+)\//.exec(request.url) || [];
    if (+far >= REGION_MAP_DETAIL && !response.data.byteLength) throw new Error(AWAY);
    return clipTile(response, request.url);
  });

  const map = new maplibregl.Map({
    container: 'carte',
    style: baseStyle(lot, pmtilesNames),
    ...(view || { bounds: [[w, s], [e, n]], fitBoundsOptions: { padding: framed(24) } }),
    maxBounds: region ? STATE_BOUNDS : [[w - 3, s - 3], [e + 3, n + 3]],
    renderWorldCopies: false,
    maxZoom: 20,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
  });
  map.touchZoomRotate.disableRotation();
  mapInstance = map;
  map.on('error', (event) => { if (!String(event.error?.message).includes(AWAY)) console.error(event.error); });
  map.on('styleimagemissing', (event) => drawMissingImage(map, event.id));
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: lot.attributions }));
  foldAttribution();        // sinon les crédits couvrent la moitié de la carte pendant le chargement
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  geolocate = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true, timeout: 60000, maximumAge: 15000 },
    trackUserLocation: true,
    showAccuracyCircle: true,
    fitBoundsOptions: { maxZoom: 14 },
  });
  map.addControl(geolocate, 'top-right');
  geolocate.on('error', (event) => {
    if (event.code === 1) {
      setLocating(false);
      openPanel(locationDenied);
    } else notify('Position pas encore trouvée, la recherche continue : rester à découvert une ou deux minutes.');
  });
  geolocate.on('outofmaxbounds', () => notify('Vous êtes hors de la carte enregistrée.'));
  geolocate.on('trackuserlocationstart', () => { setLocating(true); });
  geolocate.on('trackuserlocationend', () => { setLocating(false); });
  geolocate.on('geolocate', (event) => { setPosition(event.coords); });

  map.on('load', async () => {
    foldAttribution();
    addDataLayers(map, lot);
    await refreshPersoLayer();
    reportCutTrace().catch(() => {});
    map.on('click', onMapClick);
    map.on('moveend', rememberView);
    map.on('moveend', () => { showNeighbours(map); showZoneHere(map); });
    showNeighbours(map);
    showZoneHere(map);
    if (soilWatch) geolocate.trigger();      // alerte de sol restée cochée : la position repart avec l'appli
  });
}

// Les commandes posées en haut et en bas de la carte ne doivent pas couvrir ce qu'on veut montrer.
function framed(margin) {
  const { width, height } = $('carte-cadre').getBoundingClientRect();
  const top = Math.max(48, document.querySelector('.haut-carte').offsetHeight + 8);
  return { top: margin + (width < height ? Math.min(top, height * 0.45) : 48), bottom: margin + 40, left: margin, right: margin };
}

function foldAttribution() {
  const attribution = document.querySelector('.maplibregl-ctrl-attrib');
  attribution?.classList.remove('maplibregl-compact-show');
  attribution?.removeAttribute('open');
}

const isAndroid = () => /Android/i.test(globalThis.navigator?.userAgent || '');

function locationDenied() {
  if (isAndroid()) {
    return [el('h2', {}, 'Position refusée'),
      el('p', {}, 'Le téléphone n’autorise pas Gold Terrain à connaître la position. Pour l’autoriser :'),
      el('ol', { className: 'etapes' },
        el('li', {}, 'Vérifier que la localisation du téléphone est allumée (panneau des réglages rapides, en haut de l’écran).'),
        el('li', {}, 'Garder le doigt sur l’icône Gold Terrain › Infos sur l’appli › Autorisations › Position › « Seulement si l’appli est en cours d’utilisation », avec « Position exacte ».'),
        el('li', {}, 'Si la position reste refusée, faire la même chose pour l’appli Chrome.'),
        el('li', {}, 'Revenir dans Gold Terrain et appuyer de nouveau sur « Position ».'))];
  }
  return [el('h2', {}, 'Position refusée'),
    el('p', {}, 'L’iPhone n’autorise pas Gold Terrain à connaître la position. Pour l’autoriser :'),
    el('ol', { className: 'etapes' },
      el('li', {}, 'Ouvrir Réglages › Confidentialité et sécurité › Service de localisation.'),
      el('li', {}, 'Choisir « Sites web Safari », puis « Lorsque l’app est active », et activer « Position exacte ».'),
      el('li', {}, 'Revenir dans Gold Terrain et appuyer de nouveau sur « Position ».')),
    el('p', { className: 'petit' }, 'En secours, les mêmes points sont dans Organic Maps (paquet de fichiers).')];
}

// --- Écrans et déroulé --------------------------------------------------------------------------

// Chrome propose l'installation par un signal qui peut arriver avant que l'écran soit prêt : on le garde.
let installPrompt = null;
globalThis.addEventListener?.('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  offerInstall();
});

function offerInstall() {
  const node = $('installer');
  node.hidden = !installPrompt || !isAndroid();
  node.onclick = () => {
    installPrompt?.prompt();             // ne sert qu'une fois ; ensuite, le menu de Chrome
    installPrompt = null;
    node.hidden = true;
  };
}

function isStandalone() {
  const dev = ['localhost', '127.0.0.1'].includes(location.hostname)
    && new URLSearchParams(location.search).has('dev');
  return dev || navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

function errorText(err) {
  return err instanceof UserError ? err.message : `Erreur : ${(err && err.message) || err}`;
}

function firstDownload(kek, version) {
  return withLock(async () => {
    waiting('Téléchargement des cartes… Garder l’appli ouverte.', 0);
    const target = version || await fetchVersion();
    const pointer = await installVersion(target, kek, (p) => waiting('Téléchargement des cartes… Garder l’appli ouverte.', p));
    try { await navigator.storage?.persist?.(); } catch (err) { /* sans effet sur certains appareils */ }
    await renderMap(pointer);
    notify(navigator.serviceWorker?.controller ? 'Prêt pour le mode avion.'
      : 'Carte téléchargée. Rouvrir l’appli avec du réseau pour préparer le démarrage hors ligne.');
  });
}

function showPhrase(message) {
  show('ecran-phrase');
  $('phrase-message').textContent = message || '';
  $('phrase-retour').hidden = !currentLot;
}

async function onPhraseSubmit(event) {
  event.preventDefault();
  const phrase = $('phrase').value;
  const message = $('phrase-message');
  message.textContent = '';
  if (normalizeSecret(phrase).length < 16) {
    message.textContent = 'La phrase compte 16 lettres et chiffres.';
    return;
  }
  const submit = event.target.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const version = await fetchVersion();
    const raw = await deriveKekBits(phrase, version.kdf);
    const kek = await importKek(raw);
    try {
      await unwrapDataKey(version.key, kek);
    } catch (err) {
      throw new UserError('Phrase incorrecte. Vérifier les lettres et recommencer.');
    }
    await storeKek(raw, kek);
    await dbSet('sel', version.kdf.salt);
    await dbSet('nouvelle_phrase', false);
    $('phrase').value = '';
    await firstDownload(kek, version);
  } catch (err) {
    showPhrase(errorText(err));
  } finally {
    submit.disabled = false;
  }
}

function isNewer(version, pointer) {
  return !pointer || String(version.version) > String(pointer.version);
}

async function rememberTags(version, pointer) {
  // Version installée par une ancienne appli, qui ne notait pas les empreintes : elles sont reprises de la même
  // version en ligne, sinon la mise à jour suivante retéléchargerait tout une fois de plus.
  if (!pointer || version.version !== pointer.version) return;
  const missing = Object.keys(pointer.files).filter((name) => !pointer.files[name].same && version.files[name]?.same);
  if (!missing.length) return;
  for (const name of missing) pointer.files[name].same = version.files[name].same;
  await dbSet('courant', pointer);
}

function reopen() {
  if (currentTrace) notify('Arrêter d’abord la trace en cours (bouton « Trace »), puis rouvrir l’appli.');
  else location.reload();
}

function setOffer(offer) {
  offeredUpdate = offer;
  $('menu-badge').hidden = !offer;
}

function updateRow() {
  // En haut de Menu et de Couches : un message qui disparaît au bout de 20 secondes se manque facilement.
  if (!offeredUpdate) return null;
  const { bytes, received } = offeredUpdate;
  return button(received ? 'Mise à jour reçue : l’afficher' : `Mise à jour à télécharger : ${formatMegabytes(bytes)}`,
    received ? reopen : openState, 'bouton-principal');
}

async function markLost(pointer) {
  // Les images dont un morceau a disparu sont à reprendre, même si la version n'a pas changé.
  for (const name of lostFiles) if (pointer.files[name]) pointer.files[name].same = null;
  await dbSet('courant', pointer);
}

function checkForUpdate(manual, status) {
  if (!manual && !navigator.onLine) return Promise.resolve();
  const say = (text) => {
    if (manual && status) status.textContent = text;
    else if (manual) notify(text);
  };
  say(installing ? 'Téléchargement déjà en cours…' : 'Recherche d’une mise à jour…');
  navigator.serviceWorker?.getRegistration?.().then((registration) => registration?.update()).catch(() => {});
  return withLock(async () => {
    try {
      const kek = await loadKek();
      if (!kek) return;
      const version = await fetchVersion();
      if (version.kdf.salt !== await dbGet('sel')) {
        await dbSet('nouvelle_phrase', true);
        say('Nouvelle phrase secrète nécessaire pour mettre à jour.');
        notify('Une nouvelle phrase secrète a été publiée.', { label: 'La saisir', garder: true, run: () => showPhrase() });
        return;
      }
      const pointer = await dbGet('courant');
      if (lostFiles.length && pointer?.version === currentVersion?.version) await markLost(pointer);
      else if (!isNewer(version, pointer)) {
        await rememberTags(version, pointer);
        const waitingToShow = pointer && currentVersion && pointer.version !== currentVersion.version;
        setOffer(waitingToShow ? { received: true } : null);
        say(waitingToShow ? 'Mise à jour déjà reçue : fermer l’appli et la rouvrir pour l’afficher.' : 'Déjà à jour.');
        return;
      }
      const bytes = bytesToDownload(version, pointer, await dbGet('telechargement'));
      setOffer({ bytes });
      if (!manual && bytes > ASK_ABOVE_BYTES) {
        // Pas de gros téléchargement surprise sur un forfait mobile.
        notify(`Mise à jour disponible : ${formatMegabytes(bytes)} à télécharger.`, {
          label: 'Télécharger', run: () => checkForUpdate(true) });
        return;
      }
      say(`Téléchargement de ${formatMegabytes(bytes)}… Garder l’appli ouverte.`);
      const installed = await installVersion(version, kek,
        (p) => say(`Téléchargement de ${formatMegabytes(bytes)} : ${Math.round(p * 100)} %. Garder l’appli ouverte.`));
      setOffer({ received: true });
      say('Mise à jour reçue.');
      notify(`Mise à jour reçue : titres au ${formatDate(installed.tenement_snapshot_date)}.`, {
        label: 'Afficher', run: reopen });
    } catch (err) {
      say(errorText(err));
    }
  });
}

async function openState() {
  const rows = [];
  const add = (label, value) => rows.push(el('dt', {}, label), el('dd', {}, value));
  add('Zone', currentLot?.zone?.label || '—');
  if ((currentVersion?.zones || []).length > 1) add('Zones sur l’appareil', currentVersion.zones.map((z) => z.label).join(' · '));
  add('Version du lot', currentVersion?.version || '—');
  add('Version de l’appli', (await caches.keys().catch(() => [])).filter((name) => name.startsWith('gold-terrain-coquille-')).map((name) => name.slice(22, 30)).join(', ') || '—');
  if (lostFiles.length) add('Images à reprendre', `${lostFiles.length} (toucher « Mettre à jour maintenant » avec du réseau)`);
  add('Relevé des titres miniers', formatDate(currentLot?.tenement_snapshot?.date));
  add('Données publiées le', currentVersion?.published_at ? new Date(currentVersion.published_at).toLocaleString('fr-FR') : '—');
  add('Points Gold', String(currentLot?.counts?.total_points ?? '—'));
  add('Fiches', String(currentLot?.counts?.sections ?? '—'));
  add('Mes points', String((await dbAll('perso')).length));
  add('Démarrage hors ligne', navigator.serviceWorker?.controller ? 'prêt' : 'à préparer avec du réseau');
  let persisted = 'inconnu';
  try {
    if (navigator.storage?.persisted) persisted = (await navigator.storage.persisted()) ? 'oui' : 'non (le téléphone peut effacer les données si l’appli reste longtemps fermée)';
  } catch (err) { /* ignoré */ }
  add('Données protégées par le téléphone', persisted);
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate?.usage) add('Espace utilisé', `${(estimate.usage / 1048576).toFixed(1)} Mo`);
  } catch (err) { /* ignoré */ }
  try {
    const stored = await dbGet('cle');
    add('Clé gardée', stored instanceof CryptoKey ? 'clé protégée' : 'octets (repli)');
    if (await dbGet('nouvelle_phrase')) add('Phrase secrète', 'une nouvelle phrase est à saisir');
  } catch (err) { /* ignoré */ }
  add('Réseau', navigator.onLine ? 'disponible' : 'aucun (mode avion ?)');
  const status = el('p', { className: 'message', role: 'status' });
  openPanel(() => [el('h2', {}, 'État de l’application'), el('dl', {}, rows),
    button('Mettre à jour maintenant', () => checkForUpdate(true, status), 'bouton-principal'), status,
    el('p', { className: 'petit' }, (currentLot?.attributions || []).join(' · '))]);
}

function setLocating(on) {
  locating = on;
  $('bouton-position').classList.toggle('actif', on);
}

function openMenu() {
  const entry = (label, detail, run) => {
    const node = button(label, run, 'choix');
    node.append(el('span', { className: 'petit detail' }, detail));
    return node;
  };
  const zones = currentVersion?.zones?.length || 0;
  openPanel(() => [el('h2', {}, 'Menu'), updateRow(), el('div', { className: 'dossier-liste' },
    topPlaces().length ? entry(`Où aller : les ${Math.min(TOP_FIRST, topPlaces().length)} meilleurs endroits`, 'Classés, à cocher une fois faits', openTop) : null,
    forgottenPlaces().length ? entry(`Les ${forgottenPlaces().length} endroits oubliés`, 'Sans titre accordé, peu ou pas fouillés', openForgotten) : null,
    region?.fins?.length ? entry('Titres qui se terminent dans le mois', `${endingTitles().length} titres accordés, avec leur date de fin`, openEnding) : null,
    entry('Dossier de la zone', 'Cahier des analyses, titres et démarches, rapports', openDossier),
    entry('Matériel', 'Tête, réglage et méthode selon le sol', openGear),
    zones > 1 ? entry('Changer de zone', `${zones} zones sur l’appareil`, openZones) : null,
    entry('État et mise à jour', 'Version, espace utilisé, préparation hors ligne', openState))].filter(Boolean));
}

function showLegend(on) {
  $('legende').hidden = !on;
  $('bouton-legende').setAttribute('aria-expanded', String(on));
}

function toggleFullMap() {
  const on = $('ecran-carte').classList.toggle('plein');
  $('bouton-plein').setAttribute('aria-pressed', String(on));
}

function onLocateTap() {
  if (!geolocate) return;
  if (locating) {
    if (!lastPosition) return notify('Recherche de la position en cours : rester à découvert une ou deux minutes.');
    const here = mapInstance.project(lastPosition);
    const centre = mapInstance.project(mapInstance.getCenter());
    if (Math.hypot(here.x - centre.x, here.y - centre.y) > 25) {
      mapInstance.easeTo({ center: lastPosition }, { geolocateSource: true });      // la carte continue de suivre
    } else {
      geolocate.trigger();             // déjà centrée : un second toucher éteint le GPS
      if (!locating) notify('Position arrêtée pour économiser la batterie.');
    }
    return;
  }
  // Après une erreur carte déplacée, le premier appel ne fait qu'éteindre : le second relance.
  if (!geolocate.trigger()) notify('Carte pas encore prête, réessayer dans un instant.');
  else if (!locating) geolocate.trigger();
}

async function start() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* l'appli marche sans, mais pas hors ligne */ });
  }
  $('panneau-fermer').addEventListener('click', closePanel);
  $('panneau-retour').addEventListener('click', backPanel);
  $('form-phrase').addEventListener('submit', onPhraseSubmit);
  $('phrase-retour').addEventListener('click', () => show('ecran-carte'));
  $('bouton-zone').addEventListener('click', openZones);
  $('bouton-secteurs').addEventListener('click', openSectors);
  $('niveau-moins').addEventListener('click', () => stepLevel(-1));
  $('niveau-plus').addEventListener('click', () => stepLevel(1));
  $('dessin-fin').addEventListener('click', finishZone);
  $('dessin-retour').addEventListener('click', () => { zoneCorners.pop(); drawZone(); });
  $('dessin-annuler').addEventListener('click', stopZone);
  $('bouton-menu').addEventListener('click', openMenu);
  $('eau-effacer').addEventListener('click', clearWater);
  $('bouton-legende').addEventListener('click', () => showLegend($('legende').hidden));
  $('legende-fermer').addEventListener('click', () => showLegend(false));
  $('bouton-plein').addEventListener('click', toggleFullMap);
  $('bouton-couches').addEventListener('click', openLayers);
  $('bouton-position').addEventListener('click', onLocateTap);
  $('bouton-point').addEventListener('click', startPlacing);
  $('bouton-trace').addEventListener('click', toggleTrace);
  $('bouton-vehicule').addEventListener('click', openVehicle);
  $('bouton-journal').addEventListener('click', openJournal);
  $('pose-annuler').addEventListener('click', stopPlacing);
  $('pose-ici').addEventListener('click', () => {
    const c = mapInstance.getCenter();
    stopPlacing();
    editPersoPoint(null, [c.lng, c.lat]);
  });
  $('pose-position').addEventListener('click', async () => {
    $('pose-position').disabled = true;
    try {
      const { lonlat, accuracy } = await currentPositionOnce();
      if ($('pose').hidden) return;          // annulé pendant la recherche
      stopPlacing();
      $('notification').hidden = true;
      editPersoPoint(null, lonlat, accuracy);
    } catch (err) {
      notify(errorText(err));
    } finally {
      $('pose-position').disabled = false;
    }
  });
  document.addEventListener('visibilitychange', () => {
    refreshAwake();
    if (document.visibilityState !== 'hidden') return;
    flushPending();
    if (traceWatch !== null) keepTrace();
  });
  $('frise-annee').addEventListener('input', () => { stopFrise(); showFrise(true); });
  $('frise-lecture').addEventListener('click', playFrise);
  for (const node of document.querySelectorAll('#frise-force button')) node.addEventListener('click', () => setFriseStrength(Number(node.value)));
  $('dessus').addEventListener('input', () => setTopOpacity(Number($('dessus').value) / 100));
  $('dessus-ordre').addEventListener('click', openLayers);
  $('attente-reessayer').addEventListener('click', () => location.reload());
  $('ecran-carte').addEventListener('click', guardBack, true);
  window.addEventListener('popstate', phoneBack);

  if (!isStandalone()) {
    const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent);
    $('autre-appareil').hidden = iphone || isAndroid();
    $('etapes-android').hidden = !isAndroid();
    $('etapes-iphone').hidden = isAndroid();
    offerInstall();
    show('ecran-installation');
    return;
  }

  let kek = null;
  let pointer = null;
  try {
    kek = await loadKek();
    pointer = await dbGet('courant');
  } catch (err) {
    waitingError('Stockage du téléphone indisponible. Fermer l’appli et la rouvrir.');
    return;
  }
  if (!kek) {
    showPhrase();
    return;
  }
  if (!pointer) {
    try {
      await firstDownload(kek);
    } catch (err) {
      waitingError(errorText(err));
    }
  } else {
    try {
      await renderMap(pointer);
      withLock(() => deleteDataExcept(pointer.prefix)).catch(() => {});
    } catch (err) {
      if (!(err instanceof MissingData) && !(err instanceof UserError)) {
        waitingError(errorText(err));
        return;
      }
      // Données effacées par iOS, ou d'un format plus ancien que l'appli : on retélécharge. Le pointeur reste :
      // seuls les fichiers disparus ou changés sont repris.
      try {
        await firstDownload(kek);
      } catch (inner) {
        waitingError(err instanceof MissingData
          ? 'Les données de la carte ont été effacées par le téléphone. Se connecter au Wi-Fi puis réessayer.'
          : errorText(inner));
        return;
      }
    }
  }
  if (await dbGet('nouvelle_phrase')) {
    notify('Une nouvelle phrase secrète a été publiée.', { label: 'La saisir', garder: true, run: () => showPhrase() });
  } else if (lostFiles.length) {
    notify('Le téléphone a effacé une partie des cartes, peut-être aussi des titres miniers. Se connecter pour les reprendre.', { label: 'Voir', garder: true, run: openState });
  }
  updateBadge();
  window.addEventListener('online', () => checkForUpdate(false));
  checkForUpdate(false);
}

// Pendant qu'une nouvelle appli s'installe, l'ancienne page peut recevoir les nouveaux fichiers : on recharge une fois.
start().then(() => sessionStorage.removeItem('relance'), (err) => {
  if (sessionStorage.getItem('relance')) return waitingError(`L’appli n’a pas pu s’ouvrir. La fermer complètement, puis la rouvrir avec du réseau. (${errorText(err)})`);
  sessionStorage.setItem('relance', '1');
  location.reload();
});
