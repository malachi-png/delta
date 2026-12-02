const container = window.isSecureContext ? navigator.serviceWorker : null;
const script = new URL('../sw.js', import.meta.url);
const scope = new URL('../', import.meta.url).href;
const details = document.getElementById('pwa-details');
const status = document.getElementById('pwa-status');
const network = document.getElementById('pwa-network');
const update = document.getElementById('pwa-update');
const retry = document.getElementById('pwa-retry');
const watched = new WeakSet();
let registration;
let updateFailed = false;
let busy = false;
let requestId = 0;

const isDeltaWorker = worker => worker?.scriptURL === script.href;

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function ask(worker, action, timeout = 3000) {
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    function finish(value) {
      clearTimeout(deadline);
      port1.close();
      resolve(value);
    }
    const deadline = setTimeout(() => finish(false), timeout);
    port1.onmessage = event => finish(event.data === true);
    try { worker.postMessage(action, [port2]); }
    catch { port2.close(); finish(false); }
  });
}

async function refresh() {
  const id = ++requestId;
  network.hidden = navigator.onLine;
  if (!container) {
    setText(status, 'この環境ではオフライン起動に未対応です。');
    return;
  }
  const active = isDeltaWorker(registration?.active) && registration.active.state === 'activated' ? registration.active : null;
  const controller = isDeltaWorker(container.controller) ? container.controller : null;
  const complete = active && await ask(controller ?? active, 'delta:cache-status');
  const waiting = active && registration.waiting;
  const updateReady = waiting && isDeltaWorker(waiting) && await ask(waiting, 'delta:cache-status');
  if (id !== requestId) return;

  if (complete) {
    setText(status, controller ? 'オフライン利用の準備完了' :
      '必要なファイルを保存しました。オフライン利用を始めるには、接続中にページを再読み込みしてください。');
  } else if (busy || registration?.installing || (registration?.active && !active)) {
    setText(status, 'オフライン利用の準備中');
  } else {
    setText(status, 'オフライン利用の準備ができませんでした。ネットワークに接続してから再試行してください。');
  }

  let message = '';
  if (active && registration.installing) message = '更新を準備中です。';
  else if (updateReady) message = '更新を待機中です。新しい版の準備ができました。未保存の入力は画面を閉じると失われます。記録を保存し、処理が終わってから、すべてのDELTA画面を閉じて開き直してください。';
  else if (waiting) message = '更新ファイルの準備を確認できませんでした。接続後に再試行してください。';
  else if (active && updateFailed) message = '更新を準備できませんでした。現在の版を引き続き使用できます。';
  update.hidden = !message;
  setText(update, message);
  retry.hidden = false;
  retry.disabled = busy || Boolean(registration?.installing) || !navigator.onLine;
  setText(retry, complete && !updateFailed ? '更新を確認' : '再試行');
}

function watchWorkers() {
  for (const worker of [registration.installing, registration.waiting, registration.active]) {
    if (!worker || watched.has(worker)) continue;
    watched.add(worker);
    const installing = worker === registration.installing;
    worker.addEventListener('statechange', () => {
      if (installing && worker.state === 'redundant' && !registration.waiting) updateFailed = true;
      if (worker === registration.active && worker.state === 'activated') updateFailed = false;
      void refresh();
    });
  }
}

async function prepare(checkForUpdate = false) {
  if (busy) return;
  busy = true;
  updateFailed = false;
  void refresh();
  try {
    if (!registration || !(registration.active || registration.installing || registration.waiting)) {
      const existing = await container.getRegistration(scope);
      if (existing?.scope === scope && [existing.active, existing.installing, existing.waiting].some(isDeltaWorker)) {
        registration = existing;
      } else {
        registration = await container.register(script, { scope, updateViaCache: 'none' });
      }
      registration.addEventListener('updatefound', () => {
        updateFailed = false;
        watchWorkers();
        void refresh();
      });
      watchWorkers();
    } else if (checkForUpdate) {
      const current = registration.active;
      if (isDeltaWorker(current) && current.state === 'activated') await ask(current, 'delta:repair-cache', 35000);
      if (isDeltaWorker(registration.waiting)) await ask(registration.waiting, 'delta:repair-waiting', 35000);
      await registration.update();
      watchWorkers();
    }
  } catch {
    updateFailed = true;
  } finally {
    busy = false;
    void refresh();
  }
}

if (container) {
  container.addEventListener('controllerchange', () => void refresh());
  retry.addEventListener('click', () => void prepare(true));
  details.addEventListener('toggle', () => void refresh());
  document.querySelector('[data-target="settings"]').addEventListener('click', () => void refresh());
  window.addEventListener('pageshow', () => void refresh());
  window.addEventListener('focus', () => void refresh());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refresh();
  });
  // A browser can evict Cache Storage without notifying the page.
  setInterval(() => {
    if (!document.hidden && details.open && !document.getElementById('settings').hidden) void refresh();
  }, 15000);
  void prepare();
} else {
  void refresh();
}
window.addEventListener('online', () => void refresh());
window.addEventListener('offline', () => void refresh());
