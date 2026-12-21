// デモ版用：Firestore（データベース）の代わり
// データはこのブラウザのタブの中（sessionStorage）だけに置き、本番には一切送りません。
// タブを閉じるか「最初の状態に戻す」を押すと、架空データの状態に戻ります。
import { makeSeed } from "./seed.js";

const KEY = "demo.db.v3"; // データの形を変えたら番号を上げる（古いデモデータを使わないため）
let store = null;           // { コレクション名: { ID: データ } }
const watchers = new Set(); // onSnapshot の登録

const TS = "__demoTs";
const clone = (v) => JSON.parse(JSON.stringify(v));
function revive(v) {
  if (Array.isArray(v)) return v.map(revive);
  if (v && typeof v === "object") {
    if (TS in v) { const ms = v[TS]; return { [TS]: ms, seconds: Math.floor(ms / 1000), toDate: () => new Date(ms), toMillis: () => ms }; }
    const o = {};
    for (const k in v) o[k] = revive(v[k]);
    return o;
  }
  return v;
}
function load() {
  if (store) return store;
  try { store = JSON.parse(sessionStorage.getItem(KEY)); } catch { store = null; }
  if (!store) { store = makeSeed(); save(); }
  return store;
}
function save() { sessionStorage.setItem(KEY, JSON.stringify(store)); }
export function resetDemoData() { sessionStorage.removeItem(KEY); store = null; }

let autoN = 0;
const autoId = () => "demo" + Date.now().toString(36) + (autoN++).toString(36) + Math.random().toString(36).slice(2, 6);

// ---------- 参照 ----------
export function getFirestore() { load(); return { demo: true }; }
export function collection(db, name) { return { kind: "col", col: name }; }
export function doc(a, col, id) {
  if (a && a.kind === "col") return { kind: "doc", col: a.col, id: col || autoId() };
  return { kind: "doc", col, id };
}
export function query(ref, ...cons) { return { kind: "query", col: ref.col, filters: cons.filter((c) => c && c.op) }; }
export function where(field, op, value) { return { field, op, value }; }
export function orderBy() { return null; }
export function serverTimestamp() { return { [TS]: Date.now() }; }

// ---------- 読み取り ----------
function docSnap(col, id) {
  const raw = load()[col]?.[id];
  return { id, ref: { kind: "doc", col, id }, exists: () => raw !== undefined, data: () => (raw === undefined ? undefined : revive(clone(raw))) };
}
const test = (v, op, x) => (op === "==" ? v === x : op === "<" ? v < x : op === "<=" ? v <= x : op === ">" ? v > x : op === ">=" ? v >= x : op === "!=" ? v !== x : false);
function querySnap(q) {
  const data = load()[q.col] || {};
  const docs = Object.keys(data)
    .filter((id) => (q.filters || []).every((f) => test(data[id][f.field], f.op, f.value)))
    .map((id) => docSnap(q.col, id));
  return { docs, size: docs.length, empty: !docs.length, forEach: (fn) => docs.forEach(fn) };
}
const snapOf = (ref) => (ref.kind === "doc" ? docSnap(ref.col, ref.id) : querySnap(ref));
export async function getDoc(ref) { return docSnap(ref.col, ref.id); }
export async function getDocs(ref) { return querySnap(ref); }

export function onSnapshot(ref, cb) {
  const w = { ref, cb };
  watchers.add(w);
  setTimeout(() => watchers.has(w) && cb(snapOf(ref)), 0);
  return () => watchers.delete(w);
}
function changed() {
  save();
  setTimeout(() => watchers.forEach((w) => w.cb(snapOf(w.ref))), 0);
}

// ---------- 書き込み ----------
function applyWrite(op) {
  const s = load();
  const c = (s[op.ref.col] ||= {});
  const data = op.data ? clone(op.data) : null;
  if (op.type === "set") c[op.ref.id] = op.merge && c[op.ref.id] ? { ...c[op.ref.id], ...data } : data;
  else if (op.type === "update") {
    if (!c[op.ref.id]) throw Object.assign(new Error("データが見つかりません。"), { code: "not-found" });
    c[op.ref.id] = { ...c[op.ref.id], ...data };
  } else if (op.type === "delete") delete c[op.ref.id];
}
function commit(ops) {
  const backup = clone(load());
  try { ops.forEach(applyWrite); } catch (e) { store = backup; throw e; }
  changed();
}
export async function setDoc(ref, data, opt) { commit([{ type: "set", ref, data, merge: !!opt?.merge }]); }
export async function updateDoc(ref, data) { commit([{ type: "update", ref, data }]); }
export async function deleteDoc(ref) { commit([{ type: "delete", ref }]); }
export async function addDoc(colRef, data) { const ref = doc(colRef); commit([{ type: "set", ref, data }]); return ref; }

export function writeBatch() {
  const ops = [];
  const b = {
    set: (ref, data, opt) => (ops.push({ type: "set", ref, data, merge: !!opt?.merge }), b),
    update: (ref, data) => (ops.push({ type: "update", ref, data }), b),
    delete: (ref) => (ops.push({ type: "delete", ref }), b),
    commit: async () => commit(ops),
  };
  return b;
}
export async function runTransaction(db, fn) {
  const ops = [];
  const tx = {
    get: async (ref) => docSnap(ref.col, ref.id),
    set: (ref, data, opt) => (ops.push({ type: "set", ref, data, merge: !!opt?.merge }), tx),
    update: (ref, data) => (ops.push({ type: "update", ref, data }), tx),
    delete: (ref) => (ops.push({ type: "delete", ref }), tx),
  };
  const result = await fn(tx);
  commit(ops);
  return result;
}
