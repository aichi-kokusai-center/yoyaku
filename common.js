// =============================================================
//  共通設定（Firebase の接続情報・初期値・便利な関数）
// =============================================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
  initializeAuth, inMemoryPersistence, browserLocalPersistence, browserSessionPersistence, setPersistence,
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
export const ADMIN_ID = "admin";
// 予約表の利用者ID（団体ごとに1つ）。org は初めに結び付ける団体名。
// 自分のIDで登録した予約と、自分の団体の色の予約は、変更・削除できます。
// ※ID を変えるときは、Firebase のアカウントとルール（firestore.rules）も合わせて変えてください。
export const USER_ACCOUNTS = [
  { id: "aichiken", org: "愛知県" },
  { id: "kikou", org: "あいち産業振興機構" },
  { id: "jetro", org: "JETRO" },
];
// "jetro@yoyaku.invalid" → "jetro"
export const loginIdOf = (email) => String(email || "").split("@")[0];
// その予約を、いまのIDで変更・削除できるか
// （管理者はすべて。利用者は、自分のIDで登録した予約か、自分の団体の色の予約）
export function canEditRes(r, me, isAdmin) {
  if (isAdmin) return true;
  return !!me && (r?.owner === me || r?.orgKey === me);
}

// 設定がまだ無いときに使う初期値
export const DEFAULT_SETTINGS = {
  title: "あいち国際ビジネス支援センター 相談室・設備予約表",
  startHour: 8,
  endHour: 20,
  orgs: [
    { name: "愛知県", color: "#ff0000", account: "aichiken" },
    { name: "あいち産業振興機構", color: "#ffff00", account: "kikou" },
    { name: "JETRO", color: "#00ff00", account: "jetro" },
  ],
  industries: ["製造業", "卸売業", "小売業", "サービス業", "建設業", "官公庁"],
  topics: ["貿易関連", "海外進出・投資関連", "企業紹介・情報提供他"],
  // 利用目的（相談室の予約のときだけ聞く）。detail: true の目的では、業種・相談事項・対象国も必須になる
  purposes: [
    { name: "来客対応", detail: true },
    { name: "オンライン面談", detail: true },
    { name: "内部利用", detail: false },
  ],
  // 必須にするかどうか（テキスト・予約者だけ管理画面でオンオフ。
  // 日付・時刻・対象アイテム・色は常に必須。利用目的・業種・相談事項・対象国は利用目的の設定で決まる。備考は任意）
  required: { text: false, name: false },
};

// 管理画面で必須を切り替えられる項目
export const OPTIONAL_FIELDS = [["text", "テキスト"], ["name", "予約者（登録者）"]];

// アイテムの分類（予約表のタブ・管理画面・出力で使う順番）
export const TYPES = ["room", "equip", "other"];

// 団体名の変更（12/21）：以前の名前で登録した予約も、新しい名前で表示・出力する
export const ORG_RENAME = { "県": "愛知県", "あいち機構": "あいち産業振興機構" };
export const TYPE_LABEL = { room: "相談室", equip: "備品", other: "その他" };
// 分類の並び順（並べ替え用）
export const typeRank = (t) => { const i = TYPES.indexOf(t || "room"); return i < 0 ? TYPES.length : i; };

// 初期アイテム（りざぶ郎で使っていた一覧。管理画面のボタンで登録）
export const DEFAULT_ITEMS = [
  ...[
    "相談室１（大８名）", "相談室２（中７名）", "相談室３（小４名）", "応接室",
    "【県・ジェトロ】ライブラリー（会議スペース）",
    "【ジェトロ】会議ブース（ＩＢＳＣ）", "【ジェトロ】会議室",
  ].map((name) => ({ name, type: "room" })),
  ...[
    "【ジェトロ】YAMAHA黒（会議室用）", "【ジェトロ】ヤマハ白（会議室用）", "【ジェトロ】WEBカメラ（会議室用）",
    "【ジェトロ】Wi-Fi①（オレンジ）", "【ジェトロ】Wi-Fi②（ブラック）", "【ジェトロ】Wi-Fi③（グリーン）", "【ジェトロ】Wi-Fi④（CCG専用）5/18-3/26",
    "【ジェトロ】PCクッションケース（NAG-1）", "【ジェトロ】PCクッションケース（NAG-2）",
    "【ジェトロ】モバイルバッテリー（A）", "【ジェトロ】モバイルバッテリー（B）",
    "【ジェトロ】WEBカメラ（SANWA）", "【ジェトロ】WEBカメラ（Logicool）", "【ジェトロ】マイクスピーカー（EMEET）",
    "【ジェトロ】iPad", "【ジェトロ】プロジェクター",
  ].map((name) => ({ name, type: "equip" })),
  ...[
    "【ジェトロ】ライブラリー（資料閲覧）", "【ジェトロ】個別ブース（ライブラリー）",
    "【ジェトロ】IBSC", "【ジェトロ】IBSC奥",
  ].map((name) => ({ name, type: "other" })),
];

export {
  initializeApp, getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
  initializeAuth, inMemoryPersistence, browserLocalPersistence, browserSessionPersistence, setPersistence,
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

// ---------- 日本の祝日 ----------
// 祝日法にもとづいて計算で出します（毎年の手入力は不要）。
// 振替休日・国民の休日・春分の日・秋分の日も含みます。
// ※ 法律が変わったとき（新しい祝日・特別な移動）は、ここを直してください。
const holidayCache = {};
function nthMonday(y, m, n) { // m は 1〜12
  const first = new Date(y, m - 1, 1).getDay();
  return 1 + ((8 - first) % 7) + (n - 1) * 7;
}
function holidaysOfYear(y) {
  if (holidayCache[y]) return holidayCache[y];
  const h = {};
  const add = (m, d, name) => { h[`${y}-${pad2(m)}-${pad2(d)}`] = name; };
  const base = y - 1980;
  const spring = Math.floor(20.8431 + 0.242194 * base - Math.floor(base / 4));
  const autumn = Math.floor(23.2488 + 0.242194 * base - Math.floor(base / 4));
  add(1, 1, "元日");
  add(1, nthMonday(y, 1, 2), "成人の日");
  add(2, 11, "建国記念の日");
  if (y >= 2020) add(2, 23, "天皇誕生日");
  add(3, spring, "春分の日");
  add(4, 29, y >= 2007 ? "昭和の日" : "みどりの日");
  if (y >= 2007) add(5, 4, "みどりの日");
  add(5, 3, "憲法記念日");
  add(5, 5, "こどもの日");
  if (y === 2020) add(7, 23, "海の日");
  else if (y === 2021) add(7, 22, "海の日");
  else add(7, nthMonday(y, 7, 3), "海の日");
  if (y === 2020) add(8, 10, "山の日");
  else if (y === 2021) add(8, 8, "山の日");
  else if (y >= 2016) add(8, 11, "山の日");
  add(9, nthMonday(y, 9, 3), "敬老の日");
  add(9, autumn, "秋分の日");
  const sports = y >= 2020 ? "スポーツの日" : "体育の日";
  if (y === 2020) add(7, 24, sports);
  else if (y === 2021) add(7, 23, sports);
  else add(10, nthMonday(y, 10, 2), sports);
  add(11, 3, "文化の日");
  add(11, 23, "勤労感謝の日");
  if (y <= 2018) add(12, 23, "天皇誕生日");
  if (y === 2019) { add(5, 1, "天皇の即位の日"); add(10, 22, "即位礼正殿の儀"); }

  // 国民の休日（祝日にはさまれた平日）
  const keys = Object.keys(h).sort();
  for (const k of keys) {
    const next2 = ymd(addDays(parseYmd(k), 2));
    const mid = ymd(addDays(parseYmd(k), 1));
    if (h[next2] && !h[mid] && parseYmd(mid).getDay() !== 0) h[mid] = "国民の休日";
  }
  // 振替休日（祝日が日曜なら、その後の最初の祝日でない日）
  for (const k of Object.keys(h).sort()) {
    if (parseYmd(k).getDay() !== 0) continue;
    let d = addDays(parseYmd(k), 1);
    while (h[ymd(d)]) d = addDays(d, 1);
    h[ymd(d)] = "振替休日";
  }
  return (holidayCache[y] = h);
}
// "2026-01-01" または Date → "元日"。祝日でなければ ""
export function holidayName(s) {
  const d = typeof s === "string" ? parseYmd(s) : s;
  return holidaysOfYear(d.getFullYear())[ymd(d)] || "";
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
  if (code.includes("too-many-requests")) return "ログインの失敗が続いたため、一時的にロックされています。しばらく時間をおいてから、もう一度お試しください。";
  if (code.includes("weak-password")) return "パスワードは6文字以上にしてください。";
  if (code.includes("network")) return "インターネットに接続できません。接続を確認してください。";
  if (code.includes("permission-denied")) return "この操作を行う権限がありません。";
  if (code.includes("requires-recent-login")) return "もう一度ログインしてから、やり直してください。";
  if (code.includes("unavailable") || code.includes("deadline-exceeded")) return "通信がうまくいきませんでした。しばらくしてから、もう一度お試しください。";
  // 想定外のエラー：英語の詳細だけだと分かりにくいので、日本語の案内を先に出す
  const detail = e?.message || String(e || "");
  if (/[ぁ-んァ-ン]/.test(detail)) return detail; // このアプリ自身の日本語のお知らせはそのまま
  return "うまくいきませんでした。もう一度お試しください。続くときは管理者に連絡してください。" + (detail ? `（詳細：${detail}）` : "");
}

// 設定に足りない項目を初期値で補う
export function normalizeSettings(s) {
  const d = DEFAULT_SETTINGS;
  s = s || {};
  return {
    title: s.title || d.title,
    startHour: Number.isInteger(s.startHour) ? s.startHour : d.startHour,
    endHour: Number.isInteger(s.endHour) ? s.endHour : d.endHour,
    orgs: Array.isArray(s.orgs) ? s.orgs.map((o) => ({ ...o, account: String(o?.account || "") })) : d.orgs,
    industries: Array.isArray(s.industries) ? s.industries : d.industries,
    topics: Array.isArray(s.topics) ? s.topics : d.topics,
    purposes: Array.isArray(s.purposes)
      ? s.purposes.map((p) => ({ name: String(p?.name ?? p ?? ""), detail: !!p?.detail })).filter((p) => p.name)
      : d.purposes,
    required: { text: !!s.required?.text, name: !!s.required?.name },
  };
}

// 背景色に合わせて文字色（黒/白）を決める
export function textColorFor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return "#222";
  const n = parseInt(m[1], 16);
  const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return r * 0.299 + g * 0.587 + b * 0.114 > 140 ? "#222" : "#fff";
}

// 表の行をドラッグ＆ドロップで並べ替えられるようにする
// （行の中の .drag-handle をつかんで動かす。マウス・タッチ両対応）
// onDrop には、並べ替えたあとの <tr> の配列が渡されます。
export function makeSortable(tbody, onDrop) {
  let drag = null;
  const clearMarks = () => tbody.querySelectorAll(".drop-before, .drop-after").forEach((r) => r.classList.remove("drop-before", "drop-after"));
  tbody.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest(".drag-handle");
    if (!handle || e.button !== 0) return;
    const row = handle.closest("tr");
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    // つかんだ行のコピーを作って、マウスについてくるように浮かせる
    const rect = row.getBoundingClientRect();
    const ghost = document.createElement("table");
    ghost.className = "drag-ghost " + (row.closest("table")?.className || "");
    ghost.style.width = rect.width + "px";
    ghost.style.left = rect.left + "px";
    ghost.style.top = rect.top + "px";
    const copy = row.cloneNode(true);
    [...row.children].forEach((td, i) => { copy.children[i].style.width = td.getBoundingClientRect().width + "px"; });
    ghost.appendChild(document.createElement("tbody")).appendChild(copy);
    document.body.appendChild(ghost);
    row.classList.add("dragging");
    drag = { row, target: undefined, ghost, offsetY: e.clientY - rect.top };
  });
  // 動かしている間は、入る場所に太線を出すだけ（離したときに並べ替える）
  tbody.addEventListener("pointermove", (e) => {
    if (!drag || !drag.row.isConnected) return;
    drag.ghost.style.top = e.clientY - drag.offsetY + "px";
    const rows = [...tbody.children];
    const before = rows.find((r) => {
      const b = r.getBoundingClientRect();
      return e.clientY < b.top + b.height / 2;
    }) || null; // null＝いちばん下
    drag.target = before;
    clearMarks();
    // 今の位置と同じ所なら線は出さない
    if (before === drag.row || before === drag.row.nextElementSibling) return;
    if (before) before.classList.add("drop-before");
    else rows[rows.length - 1].classList.add("drop-after");
  });
  const end = (cancel) => {
    if (!drag) return;
    const { row, target, ghost } = drag;
    drag = null;
    ghost.remove();
    row.classList.remove("dragging");
    clearMarks();
    if (cancel || !row.isConnected) return;
    if (target === row || target === row.nextElementSibling) return;
    if (target === undefined) return;
    tbody.insertBefore(row, target);
    onDrop([...tbody.children]);
  };
  tbody.addEventListener("pointerup", () => end(false));
  tbody.addEventListener("pointercancel", () => end(true));
  tbody.isDragging = () => !!drag;
}
