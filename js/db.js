import {
  addCalendarMonths, bmiBelow, bmiMinimum, calculateAge, calculateBmi, calculateEnergyExpenditure, calculateGoal, calculateGoalAtDeadline,
  displayableMaintenanceRange, isMaintenanceGoal, isOpenMaintenanceGoal, isSafeSavedIntake, localDate, MAINTENANCE_RANGE_RATE,
  maintenanceWeightRange, positiveTenth, validateDate,
} from './calculator.js';

export { addCalendarMonths, calculateAge, localDate, validateDate } from './calculator.js';

const DATABASE_NAME = 'DELTA';
const DATABASE_VERSION = 4;
const WEIGHT_STORE = 'weightRecords';
const CALORIE_STORE = 'calorieRecords';
const PROFILE_STORE = 'profile';
const GOAL_STORE = 'goals';
const REVIEW_STORE = 'correctionReviews';
export const BACKUP_STORES = Object.freeze([WEIGHT_STORE, CALORIE_STORE, PROFILE_STORE, GOAL_STORE, REVIEW_STORE]);
const PROFILE_ID = 'default';
const goalChanges = new EventTarget();
const goalChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('DELTA-goals') : null;
goalChannel?.addEventListener('message', () => goalChanges.dispatchEvent(new Event('change')));
const correctionChanges = new EventTarget();
const correctionChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('DELTA-corrections') : null;
correctionChannel?.addEventListener('message', ({ data }) => {
  correctionChanges.dispatchEvent(new CustomEvent('change', { detail: { store: data, remote: true } }));
});

export function onGoalChange(listener) {
  goalChanges.addEventListener('change', listener);
}

export function onCorrectionChange(listener) {
  correctionChanges.addEventListener('change', listener);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('IndexedDBを利用できません。'));
      return;
    }

    const request = globalThis.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    let blocked = false;

    request.onupgradeneeded = (event) => {
      // 将来の移行はバージョン順に追加し、既存ストアを保持する。
      if (event.oldVersion < 1 && !request.result.objectStoreNames.contains(WEIGHT_STORE)) {
        request.result.createObjectStore(WEIGHT_STORE, { keyPath: 'date' });
      }
      if (event.oldVersion < 2) {
        request.result.createObjectStore(CALORIE_STORE, { keyPath: 'date' });
      }
      if (event.oldVersion < 3) {
        request.result.createObjectStore(PROFILE_STORE, { keyPath: 'id' });
        request.result.createObjectStore(GOAL_STORE, { keyPath: 'id' }).createIndex('status', 'status');
      }
      if (event.oldVersion < 4) {
        const reviews = request.result.createObjectStore(REVIEW_STORE, { keyPath: 'id' });
        reviews.createIndex('weekKey', 'weekKey', { unique: true });
        reviews.createIndex('goalId', ['goalId', 'weekKey']);
        reviews.createIndex('status', 'status');
      }
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('別のタブがデータベースを開いているため、更新できません。'));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      if (blocked) {
        database.close();
        return;
      }
      resolve(database);
    };
  });
}

export async function initializeDatabase() {
  const database = await openDatabase();
  database.close();
}

const RESTORE_GENERATION_KEY = 'DELTA:restoreGeneration';
const WRITE_LOCK = 'DELTA-database-write';
const readGeneration = () => typeof window === 'undefined' ? null : localStorage.getItem(RESTORE_GENERATION_KEY);
let pageGeneration;
try { pageGeneration = readGeneration(); } catch { /* 書き込み時に改めて失敗を通知する。 */ }

async function withStore(storeName, mode, operation, additionalStores = []) {
  if (mode !== 'readwrite') return transact(storeName, mode, operation, additionalStores);
  const expected = pageGeneration;
  const assertGeneration = () => {
    if (readGeneration() !== expected) throw new Error('別の画面でデータが復元されました。画面を読み直してください。');
  };
  const run = () => {
    assertGeneration();
    return transact(storeName, mode, operation, additionalStores, assertGeneration);
  };
  return globalThis.navigator?.locks ? navigator.locks.request(WRITE_LOCK, { mode: 'shared' }, run) : run();
}

async function transact(storeName, mode, operation, additionalStores = [], assertGeneration) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction([storeName, ...additionalStores], mode);
      let result;
      let operationError;
      transaction.oncomplete = () => {
        resolve(result);
        if (mode === 'readwrite' && (result?.state === 'applied' || (storeName !== REVIEW_STORE &&
            (storeName === GOAL_STORE || additionalStores.includes(GOAL_STORE))))) {
          goalChanges.dispatchEvent(new Event('change'));
          goalChannel?.postMessage(null);
        }
        if (mode === 'readwrite' &&
            (storeName !== REVIEW_STORE || result?.status || ['created', 'applied', 'expired'].includes(result?.state))) {
          correctionChanges.dispatchEvent(new CustomEvent('change', { detail: { store: storeName, remote: false } }));
          correctionChannel?.postMessage(storeName);
        }
      };
      transaction.onabort = () => reject(operationError ?? transaction.error ?? new Error('記録の操作が中断されました。'));

      function handleSuccess(request, readResult) {
        request.onsuccess = () => {
          try {
            assertGeneration?.();
            result = readResult(request.result);
          } catch (error) {
            operationError = error;
            transaction.abort();
          }
        };
      }

      operation(transaction.objectStore(storeName), handleSuccess, transaction);
    });
  } finally {
    database.close();
  }
}

export async function readExportSnapshot({ csv = false } = {}) {
  const database = await openDatabase();
  try {
    const stores = csv ? [WEIGHT_STORE, CALORIE_STORE] : BACKUP_STORES;
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(stores, 'readonly');
      transaction.onabort = () => reject(transaction.error ?? new Error('読み取りが中断されました。'));
      transaction.onerror = () => reject(transaction.error ?? new Error('記録を読み取れません。'));
      const requests = stores.map(name => [name, transaction.objectStore(name).getAll()]);
      transaction.oncomplete = () => resolve({
        dbVersion: database.version,
        data: Object.fromEntries(requests.map(([name, request]) => [name, request.result])),
      });
    });
  } finally {
    database.close();
  }
}

export function hasDailyRecords() {
  return withStore(WEIGHT_STORE, 'readonly', (weights, read, transaction) => {
    const weightCount = weights.count();
    read(transaction.objectStore(CALORIE_STORE).count(), calorieCount => weightCount.result > 0 || calorieCount > 0);
  }, [CALORIE_STORE]);
}

export const RESTORE_EVENT_KEY = 'DELTA:restoreCompleted';
const restoreChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('DELTA-restore') : null;

export function onRestoreComplete(listener) {
  if (restoreChannel) restoreChannel.addEventListener('message', listener);
  else window.addEventListener('storage', event => {
    if (event.key === RESTORE_EVENT_KEY) listener();
  });
}

export async function restoreBackupFile(buffer, expectedSnapshot) {
  const { parseRestoreBackup } = await import('./restore.js');
  const { snapshotSignature } = await import('./backup.js');
  const { data } = parseRestoreBackup(buffer);
  const replace = () => transact(WEIGHT_STORE, 'readwrite', (_store, handleSuccess, transaction) => {
    const requests = BACKUP_STORES.map(name => [name, transaction.objectStore(name).getAll()]);
    handleSuccess(requests.at(-1)[1], () => {
      const current = Object.fromEntries(requests.map(([name, request]) => [name, request.result]));
      if (snapshotSignature({ dbVersion: transaction.db.version, data: current }) !== expectedSnapshot) {
        throw new Error('現在のデータが変更されました。選択とバックアップからやり直してください。');
      }
      for (const name of BACKUP_STORES) {
        const store = transaction.objectStore(name);
        store.clear();
        for (const record of data[name]) store.add(record);
      }
      return true;
    });
  }, BACKUP_STORES.slice(1));
  const run = async () => {
    const previous = readGeneration();
    if (previous !== expectedGeneration) throw new Error('別のタブで復元されました。ファイルを選び直してください。');
    const generation = crypto.randomUUID();
    localStorage.setItem(RESTORE_GENERATION_KEY, generation);
    try {
      await replace();
    } catch (error) {
      if (readGeneration() === generation) {
        if (previous === null) localStorage.removeItem(RESTORE_GENERATION_KEY);
        else localStorage.setItem(RESTORE_GENERATION_KEY, previous);
      }
      throw error;
    }
    pageGeneration = generation;
    const completedAt = new Date().toISOString();
    try { localStorage.setItem(RESTORE_EVENT_KEY, completedAt); } catch { /* 復元は確定済み。 */ }
    restoreChannel?.postMessage(completedAt);
    return completedAt;
  };
  const expectedGeneration = pageGeneration;
  return globalThis.navigator?.locks ? navigator.locks.request(WRITE_LOCK, run) : run();
}

function withWeightStore(mode, operation) {
  return withStore(WEIGHT_STORE, mode, operation, mode === 'readwrite' ? [GOAL_STORE] : []);
}

function checkExpectedRecord(existing, expected) {
  if (expected === undefined || (!existing && expected === null)) return;
  if (existing && expected && existing.createdAt === expected.createdAt &&
      existing.updatedAt === expected.updatedAt && existing.weight === expected.weight) return;
  throw new Error('記録が別の画面で変更されました。閉じてから開き直してください。');
}

export async function saveWeightRecord(date, weight, expected) {
  validateDate(date);
  if (date > localDate()) {
    throw new RangeError('未来の日付には体重を登録できません。');
  }
  if (!Number.isFinite(weight) || weight <= 0 || Number(weight.toFixed(1)) !== weight) {
    throw new RangeError('体重は0より大きい0.1 kg単位の数値で指定してください。');
  }

  return withWeightStore('readwrite', (store, handleSuccess, transaction) => {
    // 既存記録の取得と保存を同じトランザクションで行う。
    handleSuccess(store.get(date), (existing) => {
      checkExpectedRecord(existing, expected);
      const now = nextTimestamp(existing);
      const record = { date, weight, createdAt: existing?.createdAt ?? now, updatedAt: now };
      store.put(record);
      requireGoalReview(transaction, (goal) => goal.baselineWeightDate === date);
      return record;
    });
  });
}

export async function getWeightRecord(date) {
  validateDate(date);
  return withWeightStore('readonly', (store, handleSuccess) => {
    handleSuccess(store.get(date), (record) => record ?? null);
  });
}

export async function getAllWeightRecords() {
  return withWeightStore('readonly', (store, handleSuccess) => {
    handleSuccess(store.getAll(), (records) => records);
  });
}

export async function getLatestWeightRecord() {
  return withWeightStore('readonly', (store, handleSuccess) => {
    handleSuccess(store.openCursor(null, 'prev'), (cursor) => cursor?.value ?? null);
  });
}

export async function deleteWeightRecord(date, expected) {
  validateDate(date);
  return withWeightStore('readwrite', (store, handleSuccess, transaction) => {
    handleSuccess(store.get(date), (existing) => {
      checkExpectedRecord(existing, expected);
      store.delete(date);
      if (existing) requireGoalReview(transaction, (goal) => goal.baselineWeightDate === date);
    });
  });
}

export async function getWeightRecordsByRange(startDate, endDate) {
  validateDate(startDate);
  validateDate(endDate);
  if (startDate > endDate) {
    throw new RangeError('開始日は終了日以前にしてください。');
  }

  return withWeightStore('readonly', (store, handleSuccess) => {
    const range = IDBKeyRange.bound(startDate, endDate);
    handleSuccess(store.getAll(range), (records) => records);
  });
}

const ADDITION = 'addition';
const DIRECT = 'direct';

function validateCalories(calories, type) {
  if (!Number.isSafeInteger(calories) || calories < 0 || (type === ADDITION && calories === 0)) {
    throw new RangeError('摂取カロリーは加算では1以上、合計入力では0以上の安全な整数で指定してください。');
  }
}

/** 未記録は null、明示的な 0 kcal は 0 を返す。 */
export function calculateTotalCalories(record) {
  if (!record?.entries.length) return null;
  let total = 0;
  for (const entry of record.entries) {
    validateCalories(entry.calories, entry.type);
    total += entry.calories;
    if (!Number.isSafeInteger(total)) {
      throw new RangeError('1日の摂取カロリーが安全な整数の範囲を超えています。');
    }
  }
  return total;
}

export async function getCalorieRecord(date) {
  validateDate(date);
  return withStore(CALORIE_STORE, 'readonly', (store, handleSuccess) => {
    handleSuccess(store.get(date), (record) => record ?? null);
  });
}

export async function getAllCalorieRecords() {
  return withStore(CALORIE_STORE, 'readonly', (store, handleSuccess) => {
    handleSuccess(store.getAll(), (records) => records);
  });
}

export async function getCalorieRecordsByRange(startDate, endDate) {
  validateDate(startDate);
  validateDate(endDate);
  if (startDate > endDate) throw new RangeError('開始日は終了日以前にしてください。');

  return withStore(CALORIE_STORE, 'readonly', (store, handleSuccess) => {
    handleSuccess(store.getAll(IDBKeyRange.bound(startDate, endDate)), (records) => records);
  });
}

function checkCalorieSnapshot(current, expected) {
  if (!current && expected === null) return;
  if (current && expected?.date === current.date && expected.updatedAt === current.updatedAt &&
      expected.finalized === current.finalized && expected.entries?.length === current.entries.length &&
      current.entries.every((entry, index) => {
        const previous = expected.entries[index];
        return entry.id === previous?.id && entry.updatedAt === previous.updatedAt &&
          entry.calories === previous.calories && entry.memo === previous.memo && entry.type === previous.type;
      })) return;
  throw new Error('カロリー記録が変更されました。最新の記録を読み込んでください。');
}

function changeCalorieRecord(date, change) {
  validateDate(date);
  if (date > localDate()) throw new RangeError('未来の日付には摂取カロリーを登録できません。');
  return withStore(CALORIE_STORE, 'readwrite', (store, handleSuccess) => {
    handleSuccess(store.get(date), (current) => {
      // 同じミリ秒に更新しても照合用の時刻を進める。
      const lastUpdate = current ? Date.parse(current.updatedAt) : 0;
      const now = new Date(Math.max(Date.now(), lastUpdate + 1)).toISOString();
      const next = change(current ?? null, now);
      if (next === current) return current;
      if (!next?.entries.length) {
        store.delete(date);
        return null;
      }
      calculateTotalCalories(next);
      const record = { date, entries: next.entries, finalized: next.finalized,
        createdAt: current?.createdAt ?? now, updatedAt: now };
      store.put(record);
      return record;
    });
  });
}

function validateMemo(memo) {
  if (typeof memo !== 'string') throw new TypeError('メモは文字列で指定してください。');
}

function checkCalorieEdit(current, expected, allowUnfinalize, requireSnapshot = true) {
  if (requireSnapshot || expected !== undefined || current?.finalized) {
    checkCalorieSnapshot(current, expected);
  }
  if (current?.finalized && allowUnfinalize !== true) {
    throw new Error('確定済みの記録を変更するには、確定解除の確認が必要です。');
  }
}

// expected は表示時の取得結果、allowUnfinalize は画面で確認した場合のみ true。
// 連続送信・再試行には、同じ操作で生成した entryId を再利用できる。
export async function addCalories(date, calories, { memo = '', entryId = crypto.randomUUID(),
  expected, allowUnfinalize = false } = {}) {
  validateCalories(calories, ADDITION);
  validateMemo(memo);
  if (typeof entryId !== 'string' || !entryId.trim()) throw new TypeError('入力IDが無効です。');
  return changeCalorieRecord(date, (current, now) => {
    const existing = current?.entries.find((entry) => entry.id === entryId);
    if (existing) {
      if (existing.type === ADDITION && existing.calories === calories && existing.memo === memo) return current;
      throw new Error('同じ入力IDが別の内容で使用されています。');
    }
    checkCalorieEdit(current, expected, allowUnfinalize, false);
    const entry = { id: entryId, type: ADDITION, calories, memo, createdAt: now, updatedAt: now };
    return { entries: [...(current?.entries ?? []), entry], finalized: false };
  });
}

// 直接入力・修正・削除・確定操作では、確認した日の記録（未記録なら null）を必須にする。
export async function setCalorieTotal(date, calories, { memo = '', expected, allowUnfinalize = false } = {}) {
  validateCalories(calories, DIRECT);
  validateMemo(memo);
  return changeCalorieRecord(date, (current, now) => {
    checkCalorieEdit(current, expected, allowUnfinalize);
    const entry = { id: crypto.randomUUID(), type: DIRECT, calories, memo, createdAt: now, updatedAt: now };
    return { entries: [entry], finalized: false };
  });
}

export async function updateCalorieEntry(date, id, calories, { memo, expected, allowUnfinalize = false } = {}) {
  if (memo !== undefined) validateMemo(memo);
  return changeCalorieRecord(date, (current, now) => {
    checkCalorieEdit(current, expected, allowUnfinalize);
    const entry = current?.entries.find((item) => item.id === id);
    if (!entry) throw new Error('修正する入力が見つかりません。');
    validateCalories(calories, entry.type);
    const updated = { ...entry, calories, memo: memo ?? entry.memo, updatedAt: now };
    return { entries: current.entries.map((item) => item.id === id ? updated : item), finalized: false };
  });
}

export async function deleteCalorieEntry(date, id, { expected, allowUnfinalize = false } = {}) {
  return changeCalorieRecord(date, (current) => {
    checkCalorieEdit(current, expected, allowUnfinalize);
    if (!current?.entries.some((entry) => entry.id === id)) throw new Error('削除する入力が見つかりません。');
    return { entries: current.entries.filter((entry) => entry.id !== id), finalized: false };
  });
}

export async function deleteCalorieRecord(date, { expected, allowUnfinalize = false } = {}) {
  return changeCalorieRecord(date, (current) => {
    checkCalorieEdit(current, expected, allowUnfinalize);
    return null;
  });
}

export async function setCalorieFinalized(date, finalized, { expected } = {}) {
  if (typeof finalized !== 'boolean') throw new TypeError('確定状態は真偽値で指定してください。');
  return changeCalorieRecord(date, (current) => {
    checkCalorieSnapshot(current, expected);
    if (!current) throw new Error('摂取カロリーの記録がありません。');
    return current.finalized === finalized ? current : { entries: current.entries, finalized };
  });
}

function getWeightBounds(records, today) {
  const valid = records.filter(({ date, weight }) => {
    try {
      validateDate(date);
      return date <= today && positiveTenth(weight);
    } catch {
      return false;
    }
  });
  // 体重一覧は日付の降順で渡される。
  return { latest: valid[0] ?? null, first: valid.at(-1) ?? null };
}

function updateSettings(storeName, getRequest, expected, buildRecord, afterPut, additionalStores) {
  return withStore(storeName, 'readwrite', (store, handleSuccess, transaction) => {
    handleSuccess(getRequest(store), (current) => {
      if ((current?.id ?? null) !== (expected?.id ?? null) ||
          (current?.updatedAt ?? null) !== (expected?.updatedAt ?? null)) {
        throw new Error('別の画面で変更されました。入力内容を控えてからページを読み直してください。');
      }
      const now = nextTimestamp(current);
      const record = { ...buildRecord(current),
        createdAt: current?.createdAt ?? now, updatedAt: now };
      store.put(record);
      afterPut?.(transaction, current, record);
      return record;
    });
  }, additionalStores);
}

function nextTimestamp(record) {
  return new Date(Math.max(Date.now(), (Date.parse(record?.updatedAt) || 0) + 1)).toISOString();
}

function requireGoalReview(transaction, predicate) {
  const store = transaction.objectStore(GOAL_STORE);
  const request = store.index('status').get('active');
  request.onsuccess = () => {
    const goal = request.result;
    if (goal && !goal.reviewRequired && predicate(goal)) {
      store.put({ ...goal, reviewRequired: true, updatedAt: nextTimestamp(goal) });
    }
  };
}

const profileFields = ['birthDate', 'sex', 'height', 'activityLevel'];
const profileRequest = (store) => store.get(PROFILE_ID);
const draftRequest = (store) => store.index('status').get('draft');

export function getProfile() {
  return withStore(PROFILE_STORE, 'readonly', (store, handleSuccess) => {
    handleSuccess(profileRequest(store), (record) => record ?? null);
  });
}

export async function saveProfile({ birthDate, sex, height, activityLevel }, expected) {
  if (birthDate !== null) calculateAge(birthDate);
  if (![null, 'male', 'female'].includes(sex)) throw new RangeError('性別区分が無効です。');
  if (height !== null && !positiveTenth(height)) {
    throw new RangeError('身長は0より大きい0.1 cm単位の数値で指定してください。');
  }
  if (![null, 1, 2, 3, 4, 5].includes(activityLevel)) throw new RangeError('活動量区分が無効です。');
  return updateSettings(PROFILE_STORE, profileRequest, expected, () => ({
    id: PROFILE_ID, birthDate, sex, height, activityLevel,
  }), (transaction, current, record) => {
    if (profileFields.some((key) => current?.[key] !== record[key])) {
      requireGoalReview(transaction, () => true);
    }
  }, [GOAL_STORE]);
}

export function getEndedGoals() {
  return withStore(GOAL_STORE, 'readonly', (store, read) => {
    read(store.index('status').getAll('ended'), (entries) =>
      entries.sort((a, b) => b.startDate.localeCompare(a.startDate)));
  });
}

export function getDraftGoal() {
  return withStore(GOAL_STORE, 'readonly', (store, handleSuccess) => {
    handleSuccess(draftRequest(store), (record) => record ?? null);
  });
}

export async function saveDraftGoal({ targetWeight, durationMonths }, expected) {
  if (!positiveTenth(targetWeight)) {
    throw new RangeError('目標体重は0より大きい0.1 kg単位の数値で指定してください。');
  }
  return updateSettings(GOAL_STORE, draftRequest, expected, (current) => {
    const startDate = current?.startDate ?? localDate();
    return {
      id: current?.id ?? crypto.randomUUID(), targetWeight, durationMonths, startDate,
      targetDate: addCalendarMonths(startDate, durationMonths),
      baselineWeight: null, baselineWeightDate: null, profileSnapshot: null,
      estimatedBmr: null, estimatedTdee: null, targetCalories: null,
      calculationVersion: null, calculatedAt: null, status: 'draft',
    };
  });
}

function withGoalInputs(mode, operation) {
  return withStore(GOAL_STORE, mode, (store, handleSuccess, transaction) => {
    const profile = profileRequest(transaction.objectStore(PROFILE_STORE));
    const weights = transaction.objectStore(WEIGHT_STORE).getAll();
    const active = store.index('status').getAll('active');
    const draft = draftRequest(store);
    // 同じトランザクションで読み、最後にキューへ入れたリクエストで結果をまとめる。
    handleSuccess(draft, (record) => operation(store, {
      profile: profile.result ?? null,
      weights: weights.result.reverse(),
      active: active.result,
      draft: record ?? null,
      today: localDate(),
    }));
  }, [PROFILE_STORE, WEIGHT_STORE]);
}

function calculationInputs({ profile, weights, draft, active, today }, eligibility) {
  const { latest } = getWeightBounds(weights, today);
  // 未来日を含む最新レコードは、古い記録への切り替えで計算を続けない。
  const weight = weights[0]?.date > today ? weights[0] : latest;
  return { profile, weight, draft, today, eligibility, active: active[0] ?? null };
}

export function previewGoal(eligibility) {
  return withGoalInputs('readonly', (_store, inputs) => {
    const source = calculationInputs(inputs, eligibility);
    return { source, result: calculateGoal(source), calculatedAt: new Date().toISOString() };
  });
}

function calculateMaintenanceTransition(inputs, source) {
  if (deriveGoalDisplay(inputs).state !== 'reached' || isMaintenanceGoal(source.active)) {
    return { state: 'held', reasons: ['maintenance-transition'] };
  }
  const result = calculateGoalAtDeadline({ ...source, targetWeight: source.weight?.weight,
    targetDate: null, maintenance: true });
  const range = maintenanceWeightRange(result.baselineWeight);
  const age = source.profile ? calculateAge(source.profile.birthDate, source.today) : null;
  return { ...result, maintenanceRange: displayableMaintenanceRange(range, source.profile?.height, age) };
}

export function previewMaintenance(eligibility) {
  return withGoalInputs('readonly', (_store, inputs) => {
    const source = calculationInputs(inputs, eligibility);
    return { source, transitionToMaintenance: true, result: calculateMaintenanceTransition(inputs, source) };
  });
}

export function activateGoal(preview, { eligibility, approved } = {}) {
  if (eligibility !== true || approved !== true || preview?.result?.state !== 'ready') {
    return Promise.reject(new Error('対象条件と計算結果を確認してください。'));
  }
  return withGoalInputs('readwrite', (store, inputs) => {
    const source = calculationInputs(inputs, eligibility);
    const { profile, weight, draft, today } = source;
    const previous = preview.source;
    if (!previous || today !== previous.today ||
        profile?.updatedAt !== previous.profile?.updatedAt ||
        weight?.date !== previous.weight?.date || weight?.weight !== previous.weight?.weight ||
        weight?.updatedAt !== previous.weight?.updatedAt ||
        draft?.id !== previous.draft?.id || draft?.updatedAt !== previous.draft?.updatedAt ||
        source.active?.id !== previous.active?.id || source.active?.updatedAt !== previous.active?.updatedAt) {
      throw new Error('計算に使った記録が変わりました。再計算してください。');
    }
    const transition = preview.transitionToMaintenance === true;
    const result = transition ? calculateMaintenanceTransition(inputs, source) : calculateGoal(source);
    if (result.state !== 'ready' || result.targetCalories !== preview.result.targetCalories ||
        result.targetWeight !== preview.result.targetWeight || result.targetDate !== preview.result.targetDate) {
      throw new Error('現在の条件では目標を有効化できません。再計算してください。');
    }

    for (const active of inputs.active) {
      store.put({ ...active, status: 'ended', updatedAt: nextTimestamp(active) });
    }
    const now = new Date().toISOString();
    const maintenance = result.targetDate === null;
    const goal = {
      ...(transition ? { id: crypto.randomUUID(), createdAt: now } : draft),
      ...(maintenance ? { mode: 'maintenance', sourceGoalId: transition ? source.active.id : null,
        durationMonths: null, maintenanceRangeRate: MAINTENANCE_RANGE_RATE, eligibilityConfirmedAt: now } : {}),
      targetWeight: result.targetWeight, startDate: result.startDate, targetDate: result.targetDate,
      baselineWeight: weight.weight, baselineWeightDate: weight.date,
      baselineWeightUpdatedAt: weight.updatedAt,
      profileSnapshot: profile, estimatedBmr: result.estimatedBmr, estimatedTdee: result.estimatedTdee,
      targetCalories: result.targetCalories, calculationVersion: result.calculationVersion,
      calculatedAt: new Date().toISOString(), status: 'active', updatedAt: nextTimestamp(draft),
    };
    store.put(goal);
    return goal;
  });
}

function deriveGoalDisplay({ profile, weights, active, draft, today }) {
    const goal = active[0] ?? null;
    const { latest, first } = getWeightBounds(weights, today);
    if (!goal) return { goal, draft, latest, first, state: draft ? 'draft' : 'unset' };
    const height = goal.profileSnapshot?.height;
    const display = (state) => ({
      goal, draft, latest, first, state,
      currentBmi: latest && height ? calculateBmi(latest.weight, height) : null,
      targetBmi: height ? calculateBmi(goal.targetWeight, height) : null,
    });
    const baseline = weights.find(({ date }) => date === goal.baselineWeightDate);
    if (goal.reviewRequired || profileFields.some((key) => profile?.[key] !== goal.profileSnapshot?.[key]) ||
        baseline?.weight !== goal.baselineWeight || baseline?.updatedAt !== goal.baselineWeightUpdatedAt) {
      return display('review');
    }
    if (!latest || weights[0]?.date > today || goal.startDate > today) return display('review');
    if (!profile) return display('review');
    let age;
    try { age = calculateAge(profile.birthDate, today); } catch { return display('held'); }
    if (age < 19 || age >= 79 || bmiBelow(latest.weight, height, bmiMinimum(age)) ||
        bmiBelow(goal.targetWeight, height, bmiMinimum(age))) return display('held');
    const openMaintenance = isOpenMaintenanceGoal(goal);
    const maintenance = isMaintenanceGoal(goal);
    if (!openMaintenance && today > goal.targetDate) return display('expired');
    const originalEnergy = calculateEnergyExpenditure(goal.profileSnapshot, baseline, goal.startDate);
    if (!isSafeSavedIntake(profile, latest, today, goal.targetCalories,
      goal.approvedExpenditure ?? originalEnergy?.tdee, !maintenance && latest.weight > goal.targetWeight)) return display('held');
    if (!maintenance && goal.baselineWeight > goal.targetWeight && latest.weight <= goal.targetWeight) {
      // 到達時点ではこれ以上の減量を計算せず、補正済み摂取目標の安全性を先に確認する。
      if (goal.approvedExpenditure != null && calculateGoalAtDeadline({
        profile, weight: latest, targetWeight: goal.targetWeight, today, eligibility: true,
        targetDate: null, expenditure: goal.approvedExpenditure, intakeOverride: goal.targetCalories,
        maintenance: true,
      }).state !== 'ready') return display('held');
      return display('reached');
    }
    if (!maintenance && goal.baselineWeight > goal.targetWeight && bmiBelow(latest.weight, height, 25)) return display('held');
    if ((openMaintenance || goal.approvedExpenditure != null) && calculateGoalAtDeadline({
      profile, weight: latest, targetWeight: goal.targetWeight, today,
      eligibility: !openMaintenance || Boolean(goal.eligibilityConfirmedAt),
      targetDate: goal.targetDate, expenditure: goal.approvedExpenditure ?? goal.estimatedTdee, intakeOverride: goal.targetCalories,
      maintenance,
    }).state !== 'ready') return display('held');
    const state = display('active');
    if (maintenance) {
      const range = maintenanceWeightRange(goal.baselineWeight, goal.maintenanceRangeRate);
      state.maintenanceRange = displayableMaintenanceRange(range, height, age);
    }
    return state;
}

export function getGoalDisplay() {
  return withGoalInputs('readonly', (_store, inputs) => {
    const display = deriveGoalDisplay(inputs);
    if (isMaintenanceGoal(display.goal)) {
      const earliest = Date.parse(inputs.today) - 6 * 86400000;
      display.maintenanceWeights = inputs.weights.filter(({ date }) => date <= inputs.today && Date.parse(date) >= earliest);
      display.today = inputs.today;
    }
    return display;
  });
}

function withCorrectionContext(mode, today, period, operation, reviewId) {
  return withStore(REVIEW_STORE, mode, (store, handleSuccess, transaction) => {
    const profile = profileRequest(transaction.objectStore(PROFILE_STORE));
    const weights = transaction.objectStore(WEIGHT_STORE).getAll();
    const goals = transaction.objectStore(GOAL_STORE);
    const active = goals.index('status').getAll('active');
    const calories = transaction.objectStore(CALORIE_STORE).getAll(
      IDBKeyRange.bound(period.calorieRange.startDate, period.calorieRange.endDate));
    const review = reviewId === undefined ? null : store.get(reviewId);
    const newest = store.index('weekKey').openCursor(null, 'prev');
    handleSuccess(newest, (cursor) => {
      const data = { profile: profile.result ?? null, weights: weights.result.reverse(), active: active.result, today };
      const goalDisplay = deriveGoalDisplay(data);
      return operation(store, cursor?.value ?? null, {
        today, profile: data.profile, goalDisplay,
        latestWeight: goalDisplay.latest, weights: data.weights, calories: calories.result,
      }, review?.result ?? null, goals);
    });
  }, [PROFILE_STORE, WEIGHT_STORE, CALORIE_STORE, GOAL_STORE]);
}

async function hashCorrectionSnapshot(snapshot) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function getCorrectionReview(id) {
  return withStore(REVIEW_STORE, 'readonly', (store, read) => {
    read(store.get(id), (record) => record ?? null);
  });
}

export function getCorrectionReviewByWeek(weekKey) {
  validateDate(weekKey);
  return withStore(REVIEW_STORE, 'readonly', (store, read) => {
    read(store.index('weekKey').get(weekKey), (record) => record ?? null);
  });
}

export function getCorrectionReviews(goalId) {
  return withStore(REVIEW_STORE, 'readonly', (store, read) => {
    const request = goalId === undefined ? store.index('weekKey').getAll()
      : store.index('goalId').getAll(IDBKeyRange.bound([goalId, ''], [goalId, '\uffff']));
    read(request, (records) => records.reverse());
  });
}

function getPendingReviews() {
  return withStore(REVIEW_STORE, 'readonly', (store, read) => {
    read(store.index('status').getAll('pending'), (records) => records);
  });
}

export async function getCorrectionReviewExpiry(id) {
  const review = await getCorrectionReview(id);
  if (review?.status !== 'pending') return null;
  const correction = await import('./correction.js');
  const today = localDate();
  const preliminary = correction.correctionReviewExpiry(review, today, review.fingerprint);
  if (preliminary) return preliminary;
  const period = correction.getCorrectionPeriod(review.period.targetDays, today);
  const snapshot = await withCorrectionContext('readonly', today, period, (_store, _newest, inputs) =>
    correction.correctionInputSnapshot(inputs, period));
  const fingerprint = await hashCorrectionSnapshot(snapshot);
  return correction.correctionReviewExpiry(review, localDate(), fingerprint);
}

export function getRecentCorrectionReviews(limit = 12, offset = 0) {
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0) {
    return Promise.reject(new RangeError('履歴の範囲が無効です。'));
  }
  return withStore(REVIEW_STORE, 'readonly', (store, read) => {
    const records = [];
    read(store.index('weekKey').openCursor(null, 'prev'), (cursor) => {
      if (cursor) {
        if (offset) {
          cursor.advance(offset);
          offset = 0;
          return records;
        }
        records.push(cursor.value);
        if (records.length < limit) cursor.continue();
      }
      return records;
    });
  });
}

export async function getPendingCorrectionReview() {
  const correction = await import('./correction.js');
  const today = localDate();
  const review = await getCorrectionReviewByWeek(correction.getCorrectionWeekKey(today));
  if (review?.status !== 'pending' || await getCorrectionReviewExpiry(review.id)) return null;
  const current = await getCorrectionReview(review.id);
  return current?.status === 'pending' && current.reviewDate === localDate() ? current : null;
}

function finishCorrectionReview(id, status, reason) {
  if (typeof reason !== 'string' || !reason.trim()) return Promise.reject(new TypeError('操作理由を指定してください。'));
  return withStore(REVIEW_STORE, 'readwrite', (store, read) => {
    read(store.get(id), (current) => {
      if (current?.status !== 'pending') return null;
      const now = nextTimestamp(current);
      const details = status === 'dismissed' ? { dismissedAt: now, dismissalReason: reason }
        : { expiredAt: now, expiryReason: reason };
      const record = { ...current, ...details, status, updatedAt: now };
      store.put(record);
      return record;
    });
  });
}

export function dismissCorrectionReview(id, reason) {
  return finishCorrectionReview(id, 'dismissed', reason);
}

export function expireCorrectionReview(id, reason) {
  return finishCorrectionReview(id, 'expired', reason);
}

export async function expireStaleCorrectionReviews() {
  const expired = [];
  for (const review of await getPendingReviews()) {
    const reason = await getCorrectionReviewExpiry(review.id);
    if (!reason) continue;
    const record = await expireCorrectionReview(review.id, reason);
    if (record) expired.push(record);
  }
  return expired;
}

export async function runWeeklyCorrectionReview({ eligibility } = {}) {
  const correction = await import('./correction.js');
  await expireStaleCorrectionReviews();
  const today = localDate();
  const weekKey = correction.getCorrectionWeekKey(today);
  const widest = correction.getCorrectionPeriod(correction.CORRECTION_PERIODS.at(-1), today);
  const checkWeek = (newest) => correction.correctionWeekDecision(
    weekKey, newest?.weekKey === weekKey ? newest : null, newest?.weekKey);

  const read = await withCorrectionContext('readonly', today, widest, (_store, newest, inputs) => ({
    inputs, decision: checkWeek(newest), newest,
  }));
  if (read.decision !== 'create') {
    return { state: read.decision, review: read.decision === 'existing' ? read.newest : null };
  }

  const { inputs } = read;
  const { quality, currentIntakeSafety, state, ...result } = correction.calculateCorrection({
    ...inputs, eligibility, approvedExpenditure: inputs.goalDisplay.goal?.approvedExpenditure,
  });
  const pending = state === 'eligible';
  const period = pending ? result.period : widest;
  const snapshot = correction.correctionInputSnapshot(inputs, period);
  const fingerprint = pending ? await hashCorrectionSnapshot(snapshot) : null;
  return withCorrectionContext('readwrite', today, widest, (store, newest, fresh) => {
    const decision = checkWeek(newest);
    if (decision !== 'create') return { state: decision, review: decision === 'existing' ? newest : null };
    if (localDate() !== today || correction.correctionInputSnapshot(fresh, period) !== snapshot) {
      return { state: 'retry', review: null };
    }
    const now = new Date().toISOString();
    const review = {
      ...result, id: crypto.randomUUID(), weekKey, reviewDate: today, fingerprint,
      status: pending ? 'pending' : 'blocked', goalId: result.goalId,
      targetWeight: inputs.goalDisplay.goal?.targetWeight ?? null,
      qualityReasons: quality.reasons, safetyReasons: currentIntakeSafety?.reasons ?? [],
      createdAt: now, updatedAt: now, approvedAt: null, dismissedAt: null, expiredAt: null,
      dismissalReason: null, expiryReason: null,
    };
    store.add(review);
    return { state: 'created', review };
  });
}

export async function approveCorrectionReview(id, { confirmed, eligibility, expenditure, intake, fingerprint } = {}) {
  if (confirmed !== true || eligibility !== true || !Number.isSafeInteger(expenditure) ||
      !Number.isSafeInteger(intake) || typeof fingerprint !== 'string') {
    return { state: 'confirmation-required' };
  }
  const correction = await import('./correction.js');
  const today = localDate();
  const weekKey = correction.getCorrectionWeekKey(today);
  const widest = correction.getCorrectionPeriod(correction.CORRECTION_PERIODS.at(-1), today);
  const initial = await getCorrectionReview(id);
  if (initial?.status !== 'pending') return { state: 'unavailable' };
  if (initial.fingerprint !== fingerprint || initial.proposedExpenditure !== expenditure || initial.proposedIntake !== intake) {
    return { state: 'candidate-changed' };
  }

  // SHA-256はトランザクション外で実行する。書き込み側で全入力を同じロック内で照合する。
  const period = correction.getCorrectionPeriod(initial.period.targetDays, today);
  const snapshot = await withCorrectionContext('readonly', today, widest, (_store, _newest, inputs) =>
    correction.correctionInputSnapshot(inputs, period));
  const digest = await hashCorrectionSnapshot(snapshot);
  return withCorrectionContext('readwrite', today, widest, (store, newest, inputs, current, goals) => {
    if (current?.status !== 'pending') return { state: 'unavailable' };
    if (current.fingerprint !== fingerprint || current.proposedExpenditure !== expenditure || current.proposedIntake !== intake) {
      return { state: 'candidate-changed' };
    }
    function expire(reason) {
      const now = nextTimestamp(current);
      store.put({ ...current, status: 'expired', expiryReason: reason, expiredAt: now, updatedAt: now });
      return { state: 'expired', reason };
    }

    const expiryReason = correction.correctionReviewExpiry(current, localDate(), digest);
    if (expiryReason) return expire(expiryReason);
    if (current.weekKey !== weekKey || newest?.id !== id) return expire('review-week-changed');
    if (correction.correctionInputSnapshot(inputs, period) !== snapshot) return expire('inputs-changed');
    const { goal, state } = inputs.goalDisplay;
    if (state !== 'active' || goal?.id !== current.goalId) return expire('inputs-changed');

    const recomputed = correction.calculateCorrection({ ...inputs, eligibility,
      approvedExpenditure: goal.approvedExpenditure });
    if (recomputed.state !== 'eligible') return expire(recomputed.reasons[0] ?? 'safety-changed');
    if (recomputed.period.targetDays !== current.period.targetDays ||
        recomputed.proposedExpenditure !== expenditure || recomputed.proposedIntake !== intake) {
      return expire('candidate-changed');
    }
    if (intake < goal.targetCalories) return expire('intake-decrease');
    if (localDate() !== today) return expire(localDate() < today ? 'clock-rollback' : 'review-date-changed');
    const now = nextTimestamp(current);
    goals.put({
      ...goal, approvedExpenditure: expenditure, targetCalories: intake,
      lastCorrectionReviewId: id, correctionAppliedAt: now, correctionCalculationVersion: correction.CORRECTION_VERSION,
      updatedAt: nextTimestamp(goal),
    });
    const review = { ...current, status: 'applied', appliedExpenditure: expenditure, appliedIntake: intake,
      approvedAt: now, updatedAt: now };
    store.put(review);
    return { state: 'applied', review };
  }, id);
}
