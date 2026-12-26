/* Gold Terrain — service worker : garde la coquille de l'appli pour le mode avion.
   Les données (fichiers .enc et version.json) ne passent jamais par ce cache : l'appli les range
   elle-même, déchiffrées, dans le cache « gold-terrain-donnees ». */
'use strict';

const SHELL_PREFIX = 'gold-terrain-coquille-';
const SHELL = SHELL_PREFIX + '812573c373468619';
// Empreinte de chaque fichier, écrite à la publication : des fichiers de deux versions différentes donnent une page noire.
const HASHES = {
  "./app.js": "1df3b4ba4eec32d20e26dc6dd23dea223f335b3c907c3cef35d93cd53b2d8ee9",
  "./couches.js": "3458cf2ed65d123fbd19f5cf664ad7daae14e87c02531b8e88dd83493531a3de",
  "./icons/apple-touch-icon.png": "d6df990df7c48c05070ec8a7ac1f812bc496fd934f9b63dbb65a5ae8a64f0ebc",
  "./icons/icon-192.png": "3b2e9f25976117f5df86dc60873ecc60d1044868644c39a994f5170fc0bec81f",
  "./icons/icon-512.png": "5e493ac31f8ce5bd600797cbf8b2a805690e6326f9beb0e311c87225eed85fa1",
  "./index.html": "ed23d30c81d8b726b9f04000254998b37a267c4dc93494996df29dc1d3a5031e",
  "./manifest.webmanifest": "e728e724d57ce76f33806ec5fdf881f62de0dcd06396d779350e4088ddc6f793",
  "./materiel.js": "c06b6b51d77a0c0c6a70d941e31d3a2c46909ed7e9c2aa13ef914dca121d4af5",
  "./region.js": "da793b3b9a330c7632e0458e036d4d83822bbbb51b288e841bbc2c5a7d2fc32c",
  "./secteurs.js": "91e85a0ba2e3986fac3e4b7efc8f4c6ee3605a300ab427da3f4323da6c595f22",
  "./style.css": "96e40a2636a97ebb5299148ed21d14a7fad006ffcddddff30a70f48e8e7f4795",
  "./titres.js": "8b0b74ed04fa5e6e526e98c2ab80de33e55a4e1daf3fbd33a15769799512cd9b",
  "./top.js": "b4228a36c47d2efc6de31ae670250e834d79bf6fa5540f1747825a7246ef0d01",
  "./vendor/LICENSE-maplibre-gl.txt": "ee5fc05a0677eaf69601d2c7db0d9ecd6cc27c3abc1d0733bc9ed34707cf8ef2",
  "./vendor/LICENSE-pmtiles.txt": "2bc76617a1822df37b9bab1b4819f924ab584a2a94ac44d8bb14ce2417b68d0c",
  "./vendor/maplibre-gl.css": "ab1e70d59ec40465bae7e7030da2f3ccf28133fd502e62bd598eefbadfd7a732",
  "./vendor/maplibre-gl.js": "45a9b07a9189ce56054c620a947ccf41e291e58c95e9b61533b740aaa65ee5cb",
  "./vendor/pmtiles.js": "4aa8f046955d77116fc1c9bb71bc49d174654342af8f1284aa34c625c71fd676",
  "./zipf.js": "d13f5a788a239efadade0154cbd93271c6e2c037b38764ac5ba0a64a4c583455"
};
const FILES = [
  './',
  './index.html',
  './materiel.js',
  './secteurs.js',
  './region.js',
  './couches.js',
  './top.js',
  './titres.js',
  './zipf.js',
  './app.js',
  './style.css',
  './manifest.webmanifest',
  './vendor/maplibre-gl.js',
  './vendor/maplibre-gl.css',
  './vendor/pmtiles.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

async function keep(cache, url) {
  const response = await fetch(`${url}?v=${SHELL}`, { cache: 'reload' });
  if (!response.ok) throw new Error(`${url} : ${response.status}`);
  const expected = HASHES[url === './' ? './index.html' : url];
  if (expected) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer()));
    // Fichier d'une autre version encore servi par l'hébergeur : on garde l'ancienne appli, le téléphone réessaiera.
    if ([...digest].map((b) => b.toString(16).padStart(2, '0')).join('') !== expected) throw new Error(`${url} : autre version`);
  }
  await cache.put(url, response);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((cache) => Promise.all(FILES.map((url) => keep(cache, url))))
      .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith(SHELL_PREFIX) && key !== SHELL)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/version.json') || url.pathname.endsWith('.enc')) return;
  if (request.mode === 'navigate') {
    event.respondWith(
      caches.open(SHELL)
        .then((cache) => cache.match('./index.html'))
        .then((cached) => cached || fetch(request)));
    return;
  }
  event.respondWith(
    caches.open(SHELL)
      .then((cache) => cache.match(request, { ignoreSearch: true }))
      .then((cached) => cached || fetch(request)));
});
