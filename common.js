// =============================================================
//  共通設定（Firebase の接続情報・初期値・便利な関数）
// =============================================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
  initializeAuth, inMemoryPersistence, browserLocalPersistence,
  updatePassword, reauthenticateWithCredential, EmailAuthProvider,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  onSnapshot, query, where, orderBy, runTransaction, serverTimestamp, writeBatch,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

// Firebase の接続情報（公開してよい情報です）
export const firebaseConfig = {
  apiKey: "AIzaSyDhy5bJ5lbod4tDt39ySgTtM-Fwx8ugdO0",
  authDomain: "aichi-kokusai-yoyaku.firebaseapp.com",
  projectId: "aichi-kokusai-yoyaku",
  storageBucket: "aichi-kokusai-yoyaku.firebasestorage.app",
  messagingSenderId: "51882601158",
  appId: "1:51882601158:web:bd59140dffdfd2152f85c7",
};

// 予約表ID の後ろに付けるもの（ID「aibsc」→「aibsc@yoyaku.invalid」でログイン）
export const ID_DOMAIN = "@yoyaku.invalid";
export const USER_ID = "aibsc";
export const ADMIN_ID = "admin";

// 設定がまだ無いときに使う初期値
export const DEFAULT_SETTINGS = {
  title: "あいち国際ビジネス支援センター 予約表",
  startHour: 8,
  endHour: 20,
  orgs: [
    { name: "県", color: "#ff0000" },
    { name: "あいち機構", color: "#ffff00" },
    { name: "JETRO", color: "#00ff00" },
  ],
  industries: ["製造業", "卸売業", "小売業", "サービス業", "建設業"],
  topics: ["貿易関連", "海外進出・投資関連", "企業紹介・情報提供他"],
};

export const TYPE_LABEL = { room: "相談室", equip: "備品" };

export {
  initializeApp, getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
  initializeAuth, inMemoryPersistence, browserLocalPersistence,
  updatePassword, reauthenticateWithCredential, EmailAuthProvider,
  getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  onSnapshot, query, where, orderBy, runTransaction, serverTimestamp, writeBatch,
};

// ---------- 便利な関数 ----------
export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
export const pad2 = (n) => String(n).padStart(2, "0");

// Date → "2026-12-15"
export function ymd(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
// "2026-12-15" → Date
export function parseYmd(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
const WD = ["日", "月", "火", "水", "木", "金", "土"];
export function jpDate(s) {
  const d = typeof s === "string" ? parseYmd(s) : s;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日(${WD[d.getDay()]})`;
}
export function shortDate(s) {
  const d = typeof s === "string" ? parseYmd(s) : s;
  return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`;
}
export function weekday(s) {
  return (typeof s === "string" ? parseYmd(s) : s).getDay();
}

// "0930" / "9:30" / "930" / "９３０" → 570（分）。だめなら null
export function parseTime(str) {
  let s = String(str || "").trim().replace(/[０-９：]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  s = s.replace(":", "");
  if (!/^\d{3,4}$/.test(s)) return null;
  s = s.padStart(4, "0");
  const h = Number(s.slice(0, 2)), m = Number(s.slice(2));
  if (m > 59 || h > 24 || (h === 24 && m > 0)) return null;
  return h * 60 + m;
}
// 570 → "0930"
export const hhmm = (min) => pad2(Math.floor(min / 60)) + pad2(min % 60);
// 570 → "9:30"
export const hm = (min) => `${Math.floor(min / 60)}:${pad2(min % 60)}`;

// ログインIDをメールアドレスの形にする
export function idToEmail(id) {
  id = String(id || "").trim();
  return id.includes("@") ? id : id + ID_DOMAIN;
}

// エラーをやさしい日本語にする
export function errMsg(e) {
  const code = e?.code || "";
  if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found") || code.includes("invalid-email"))
    return "IDまたはパスワードが違います。";
  if (code.includes("too-many-requests")) return "失敗が多すぎます。しばらく待ってからやり直してください。";
  if (code.includes("weak-password")) return "パスワードは6文字以上にしてください。";
  if (code.includes("network")) return "インターネットにつながっていないようです。";
  if (code.includes("permission-denied")) return "この操作をする権限がありません。";
  if (code.includes("requires-recent-login")) return "もう一度ログインしてからやり直してください。";
  return e?.message || String(e);
}

// 設定に足りない項目を初期値で補う
export function normalizeSettings(s) {
  const d = DEFAULT_SETTINGS;
  s = s || {};
  return {
    title: s.title || d.title,
    startHour: Number.isInteger(s.startHour) ? s.startHour : d.startHour,
    endHour: Number.isInteger(s.endHour) ? s.endHour : d.endHour,
    orgs: Array.isArray(s.orgs) ? s.orgs : d.orgs,
    industries: Array.isArray(s.industries) ? s.industries : d.industries,
    topics: Array.isArray(s.topics) ? s.topics : d.topics,
  };
}

// 背景色に合わせて文字色（黒/白）を決める
export function textColorFor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return "#222";
  const n = parseInt(m[1], 16);
  const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? "#222" : "#fff";
}
