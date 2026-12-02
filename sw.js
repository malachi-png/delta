'use strict';

/* BEGIN GENERATED PRECACHE */
// Run node scripts/build-sw.cjs after changing production files.
const BUILD = "f62c4b4d9b6c7c34070cea80a08652ed17daa9f7fa37750169f276c0c3820400";
const PRECACHE = [
  ["assets/icons/apple-touch-icon.png",["image/png"],"970155e7b3680db35f1c6ed6f786a053d93dc00f2a801a9df306455b8a5464eb"],
  ["assets/icons/favicon-32.png",["image/png"],"ac76160835c0c68100c1b9ba203d9af44c8474f00dfda841bf6cc7ee335d3a72"],
  ["assets/icons/icon-192.png",["image/png"],"e6015d1cf6b4fbcad1e9dca56e6e9676d9837a1401feb7f2fb857c2a275bc626"],
  ["assets/icons/icon-512.png",["image/png"],"07fda9ad88ccb2d314392c21f482ec4ac92690b2516e0a90cc0e6e83a4474833"],
  ["assets/icons/icon-maskable-512.png",["image/png"],"7d37d49b37c57308170cac0c0c61fdd291832dfd6c75c618644d7c97bed395de"],
  ["assets/icons/icon.svg",["image/svg+xml"],"9c9866047b154ae1e2a3dcf75403513dfdd847e4256da475fb2d0c5e83292d2b"],
  ["css/style.css",["text/css"],"3063eb312411aa02917c44a5dd4f517e861465ca063a06e861d0727d911cd914"],
  ["index.html",["text/html"],"1372a6542a529b84d6f46f8a44d617b3d06ed552bfdcf68785e8409357456177"],
  ["js/analysis-view.js",["text/javascript","application/javascript"],"70418bcfc767d6d32c2a228e8d7d1a94085b49271f2fabe8b25caf04ccd904e9"],
  ["js/analysis.js",["text/javascript","application/javascript"],"e8d00ccaf967e0f736df0dadc75613e2c7891f2c29a5be5765d324c37c3e4b1d"],
  ["js/app.js",["text/javascript","application/javascript"],"4ec5da74561e656878a57b9e877d77ab453d839310f1a7a2c9570af2e9f1e29b"],
  ["js/backup-reminder-view.js",["text/javascript","application/javascript"],"58d408b597a45637a69c51e6f2e4a4bc62e49d37122e9cdd7c215b3528d8ab53"],
  ["js/backup-reminder.js",["text/javascript","application/javascript"],"c1a9f4080d135b8daa929c2cfbf2f8be33def354b2dcb8fa63bedd34d8431694"],
  ["js/backup-view.js",["text/javascript","application/javascript"],"00893672eb8d52880f872aae2bd092d6466c6abe91f5c2eb5bc469b3bf08baf3"],
  ["js/backup.js",["text/javascript","application/javascript"],"81d06ca8d62c41dabb7af20fa4adf629fb7a384e5ba9761ca51e810845eea02a"],
  ["js/calculator.js",["text/javascript","application/javascript"],"643bf59d652c370feb6bbc77398ea9a2fdd7c1fda93099940d65086988e68d9a"],
  ["js/calories.js",["text/javascript","application/javascript"],"d35038576f3fb06f78e7cbb73885f1dbf55de5ef7d5a3c8e23e4e051fc5f67c1"],
  ["js/charts.js",["text/javascript","application/javascript"],"4b7309d5a06a00a4a8bb3956c72234966b31ace0e379f0e974599a10f1eec438"],
  ["js/correction-view.js",["text/javascript","application/javascript"],"8c6c3397b42d7b0f465c5d3b08f2afbff2cb5c92b1ebb4aaeaa9d3a350f7bf99"],
  ["js/correction.js",["text/javascript","application/javascript"],"654afaa0ade1cb7ff16c04e1843a8037b99f8aeeb3cebaae8eeb5ea209824050"],
  ["js/db.js",["text/javascript","application/javascript"],"fc56672bbc989e3c30d2f03cc1d8a3e8169945cffcc5c13a0da28794cc860666"],
  ["js/forecast-view.js",["text/javascript","application/javascript"],"79f505f35b96e3c42512b7d1035a9c492269211e2bec96b723a10b6458384c1e"],
  ["js/forecast.js",["text/javascript","application/javascript"],"e2ac2913d72f0a7bf8bbde6e5171d57fc9d945493dd097491f46b92d85a3b989"],
  ["js/number-format.js",["text/javascript","application/javascript"],"d3148cfe04ee2f8b79875419b353c24407cff7e37c3f2753b29e55e5221dd91f"],
  ["js/pwa.js",["text/javascript","application/javascript"],"ecae43ddcac202d0cfbbab752cea71d6a7f02e86d673613decc6fb752a13102c"],
  ["js/restore-view.js",["text/javascript","application/javascript"],"302cc16a352a2bc6c8a6bced91e8883427d364836a24920e6a324cfa6b1d3070"],
  ["js/restore.js",["text/javascript","application/javascript"],"ce51face65d3af00e82c3c7c0afbf23d0f8cdc107bbc3808af10d577817d429c"],
  ["js/settings.js",["text/javascript","application/javascript"],"d3279fa994de223fa7aff4a1bb0703e8c17955b412940d6afbcdf8735fb51768"],
  ["js/ui.js",["text/javascript","application/javascript"],"4e6045db433a9dbffffc9ef90564161b2f170b6949e7326abe3dabcde851e194"],
  ["manifest.webmanifest",["application/manifest+json"],"ad58d10dbd0c87d098cc5ff321c13834f21aa9eafc5e3f085594335bd08f65f1"],
];
/* END GENERATED PRECACHE */

const scope = self.registration.scope;
const prefix = 'DELTA:' + encodeURIComponent(scope) + ':';
const generation = prefix + BUILD;
const activatedMarker = new URL('.delta-cache-activated', scope).href;
const indexURL = new URL('index.html', scope).href;
const assets = new Map(PRECACHE.map(([file, mime, digest]) => [new URL(file, scope).href, { mime, digest }]));
let repairing;

function matchAsset(url, cacheName = generation) {
  return caches.match(url, { cacheName, ignoreVary: true });
}

async function cacheComplete() {
  const matches = await Promise.all([...assets.keys()].map(url => matchAsset(url)));
  return matches.every(Boolean);
}

async function fetchVerified(url, { mime, digest }, signal) {
  const response = await fetch(url, {
    cache: 'no-store', mode: 'same-origin', credentials: 'omit', redirect: 'error', signal,
  });
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== 200 || response.url !== url || response.redirected || !mime.includes(type)) {
    throw Error('Unexpected response for ' + url);
  }
  const hash = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
  const actual = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== digest) throw Error('Unexpected content for ' + url);
  return response;
}

async function populateCache() {
  const cancel = new AbortController();
  const deadline = setTimeout(() => cancel.abort(), 30000);
  try {
    const entries = await Promise.all([...assets].map(async ([url, asset]) => [
      url, await fetchVerified(url, asset, cancel.signal),
    ]));
    const cache = await caches.open(generation);
    for (const [url, response] of entries) await cache.put(url, response);
    return cache;
  } finally {
    clearTimeout(deadline);
    cancel.abort();
  }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const existed = await caches.has(generation);
    try {
      if (!existed || !await cacheComplete()) await populateCache();
    } catch (error) {
      // A repeated build may already belong to an active worker.
      if (!existed) await caches.delete(generation);
      throw error;
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    if (!await cacheComplete()) return;
    const cache = await caches.open(generation);
    await cache.put(activatedMarker, new Response('activated'));
    for (const name of await caches.keys()) {
      const hash = name.slice(prefix.length);
      if (name !== generation && name.startsWith(prefix) && /^[0-9a-f]{64}$/.test(hash) &&
          await matchAsset(activatedMarker, name)) {
        await caches.delete(name);
      }
    }
  })().catch(error => console.warn('DELTA cache cleanup failed', error)));
});

async function serveAsset(url, navigation) {
  try {
    return await matchAsset(url) ?? await fetchVerified(url, assets.get(url));
  } catch {
    if (!navigation) return Response.error();
    return new Response(`<!doctype html><html lang="ja"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>DELTA</title><h1>DELTAを起動できませんでした</h1>
      <p>起動に必要なファイルが見つかりません。ネットワークに接続し、すべてのDELTA画面を閉じてから開き直してください。</p>
      <a href="./">再読み込み</a></html>`, {
      status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const navigation = request.mode === 'navigate';
  const url = new URL(request.url);
  if (navigation) {
    url.search = '';
    if (url.href !== scope && url.href !== indexURL) return;
  }
  const canonical = url.href === scope ? indexURL : url.href;
  if (assets.has(canonical)) event.respondWith(serveAsset(canonical, navigation));
});

self.addEventListener('message', event => {
  const port = event.ports[0];
  if (!port || !['delta:cache-status', 'delta:repair-cache', 'delta:repair-waiting'].includes(event.data)) return;
  event.waitUntil((async () => {
    try {
      if (event.data !== 'delta:cache-status' && !await cacheComplete()) {
        repairing ??= populateCache().then(async cache => {
          if (event.data === 'delta:repair-cache') {
            await cache.put(activatedMarker, new Response('activated'));
          }
        })
          .finally(() => { repairing = undefined; });
        await repairing;
      }
      port.postMessage(await cacheComplete());
    } catch {
      port.postMessage(false);
    }
  })());
});
