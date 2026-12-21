// =============================================================
//  予約表（利用者用の画面）
// =============================================================
import {
  firebaseConfig, initializeApp, getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
  setPersistence, browserLocalPersistence, browserSessionPersistence,
  getFirestore, collection, doc, getDocs, onSnapshot, query, where, runTransaction, serverTimestamp, writeBatch,
  esc, ymd, parseYmd, addDays, jpDate, shortDate, weekday, holidayName, parseTime, hm, pad2, idToEmail, errMsg,
  normalizeSettings, textColorFor, ADMIN_ID, ID_DOMAIN, TYPE_LABEL, TYPES, typeRank, ORG_RENAME, loginIdOf, canEditRes, USER_ACCOUNTS,
} from "./common.js?v=20261221m";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const $ = (id) => document.getElementById(id);
let hourW = 64;      // 日表示の1時間の横幅（画面の広さに合わせて変わります）

const state = {
  type: localStorage.getItem("yoyaku.tab") || "all",
  mode: localStorage.getItem("yoyaku.mode") || "day",
  view: localStorage.getItem("yoyaku.view") || "list",   // 一覧／アイテム別／カレンダー
  viewItem: localStorage.getItem("yoyaku.viewItem") || "", // アイテム別・カレンダーで表示するアイテム
  date: ymd(new Date()),
  settings: normalizeSettings(null),
  items: [],
  reservations: [],
  rangeKey: "",
  unsubs: [],
  unsubRes: null,
  sideMonth: null,     // 左のカレンダーに表示している月
  sidePicker: 0,       // 月を選ぶ画面を出しているときの年（0＝出していない）
  needScroll: true,    // 日表示で、最初の時間帯までスクロールするか
  printing: false,
  isAdmin: false,      // 管理者のIDでログインしているか
  me: "",              // ログインしているID（aichiken / kikou / jetro / admin）
};

// ---------------------------------------------------------------
//  ログイン
// ---------------------------------------------------------------
onAuthStateChanged(auth, (user) => {
  $("loading").classList.add("hidden");
  if (!user) {
    stopListeners();
    $("loginView").classList.remove("hidden");
    $("mainView").classList.add("hidden");
    ["who", "logoutBtn", "adminLink"].forEach((id) => $(id).classList.add("hidden"));
    const savedId = localStorage.getItem("yoyaku.loginId");
    if (savedId && !$("loginId").value) $("loginId").value = savedId;
    $("loginKeep").checked = localStorage.getItem("yoyaku.keep") !== "0";
    ($("loginId").value ? $("loginPw") : $("loginId")).focus();
    return;
  }
  $("loginView").classList.add("hidden");
  $("mainView").classList.remove("hidden");
  const isAdmin = user.email === ADMIN_ID + ID_DOMAIN;
  state.isAdmin = isAdmin;
  state.me = loginIdOf(user.email);
  showWho();
  ["who", "logoutBtn", "adminLink"].forEach((id) => $(id).classList.remove("hidden"));
  startListeners();
  purgeOldReservations();
});

// 画面上の「（〇〇でログイン中）」
function showWho() {
  if (!state.me) return;
  if (state.isAdmin) { $("who").textContent = "（管理者でログイン中）"; return; }
  const org = myOrg();
  $("who").textContent = `（${org ? org.name : state.me}のID「${state.me}」でログイン中）`;
}
// ログインしているIDの団体（設定の「色（団体）」でIDを結び付けた団体）
function myOrg() {
  return state.settings.orgs.find((o) => o.account && o.account === state.me) || null;
}
// 団体名 → 結び付いているID（予約の orgKey に入れる）
function accountOfOrg(name) {
  const o = state.settings.orgs.find((x) => x.name === name);
  if (o) return o.account || "";
  return USER_ACCOUNTS.find((a) => a.org === name)?.id || "";
}
// この予約を、いまのIDで変更・削除できるか
const canEdit = (r) => canEditRes(r, state.me, state.isAdmin);

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginErr").textContent = "";
  try {
    // チェックあり：ログインしたまま／なし：ブラウザを閉じるとログアウト
    const keep = $("loginKeep").checked;
    await setPersistence(auth, keep ? browserLocalPersistence : browserSessionPersistence);
    await signInWithEmailAndPassword(auth, idToEmail($("loginId").value), $("loginPw").value);
    localStorage.setItem("yoyaku.keep", keep ? "1" : "0");
    if (keep) localStorage.setItem("yoyaku.loginId", $("loginId").value.trim());
    else localStorage.removeItem("yoyaku.loginId");
    $("loginPw").value = "";
  } catch (err) {
    $("loginErr").textContent = errMsg(err);
  }
});

$("logoutBtn").addEventListener("click", async () => {
  if (!confirm("ログアウトしますか？\n次回は、IDとパスワードの入力が必要です。")) return;
  await signOut(auth);
});

// ---------------------------------------------------------------
//  1年（365日）を過ぎた予約の自動削除
//  情報管理のため、利用日から365日を過ぎた予約と、二重予約チェック用の
//  データ（locks）を削除します。予約表を開いたときに、各パソコンで
//  1日1回だけ実行します（Firebase の無料プランで動くしくみ）。
// ---------------------------------------------------------------
const KEEP_DAYS = 365;

async function purgeOldReservations() {
  const today = ymd(new Date());
  // 「管理者のみ」のアイテムの予約は、管理者でログインしたときだけ削除します
  const doneKey = state.isAdmin ? "yoyaku.purgedAdmin" : "yoyaku.purged";
  if (localStorage.getItem(doneKey) === today) return;
  const cutoff = ymd(addDays(new Date(), -KEEP_DAYS));   // この日付より前の予約を削除
  try {
    const snap = await getDocs(query(collection(db, "reservations"), where("date", "<", cutoff)));
    const adminOnly = new Set();
    if (!state.isAdmin) (await getDocs(collection(db, "items"))).docs.forEach((d) => { if (d.data().adminOnly) adminOnly.add(d.id); });
    const refs = [];
    const lockIds = new Set();
    let count = 0;
    snap.docs.forEach((d) => {
      const r = d.data();
      if (adminOnly.has(r.itemId)) return;
      // ほかの団体の予約は、その団体のIDか管理者でログインしたときに削除します
      if (!canEdit(r)) return;
      count++;
      refs.push(d.ref);
      if (r.itemId && r.date) lockIds.add(r.itemId + "_" + r.date);
    });
    lockIds.forEach((id) => refs.push(doc(db, "locks", id)));
    for (let i = 0; i < refs.length; i += 400) {
      const batch = writeBatch(db);
      refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }
    localStorage.setItem(doneKey, today);
    if (count) console.info(`1年を過ぎた予約を ${count} 件削除しました（${cutoff} より前）。`);
  } catch (err) {
    console.warn("古い予約の自動削除に失敗しました（次回また試します）", err);
  }
}

// ---------------------------------------------------------------
//  データの読み込み（リアルタイムで更新）
// ---------------------------------------------------------------
function startListeners() {
  stopListeners();
  state.unsubs.push(
    onSnapshot(doc(db, "settings", "main"), (snap) => {
      state.settings = normalizeSettings(snap.exists() ? snap.data() : null);
      $("title").textContent = state.settings.title;
      showWho();
      document.title = state.settings.title;
      render();
    }, showLoadError),
    onSnapshot(collection(db, "items"), (snap) => {
      state.items = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(String(b.name), "ja"));
      render();
    }, showLoadError),
  );
  subscribeReservations();
}

function stopListeners() {
  state.unsubs.forEach((f) => f());
  state.unsubs = [];
  if (state.unsubRes) state.unsubRes();
  state.unsubRes = null;
  state.rangeKey = "";
}

function showLoadError(err) {
  console.error(err);
  $("chartWrap").innerHTML = `<div class="empty-msg error">データを読み込めませんでした：${esc(errMsg(err))}</div>`;
}

// 表示している期間（日表示なら1日、週表示なら7日、アイテム別は選んだ日から14日、カレンダーは1か月）
const ITEM_DAYS = 14;
function viewRange() {
  if (state.view === "item") {
    const d0 = parseYmd(state.date);
    const days = [...Array(ITEM_DAYS)].map((_, i) => ymd(addDays(d0, i)));
    return { from: days[0], to: days[days.length - 1], days };
  }
  if (state.view === "cal") {
    const d0 = parseYmd(state.date);
    const last = new Date(d0.getFullYear(), d0.getMonth() + 1, 0).getDate();
    const days = [...Array(last)].map((_, i) => ymd(new Date(d0.getFullYear(), d0.getMonth(), i + 1)));
    return { from: days[0], to: days[days.length - 1], days };
  }
  if (state.mode === "day") return { from: state.date, to: state.date, days: [state.date] };
  const d = parseYmd(state.date);
  const monday = addDays(d, -((d.getDay() + 6) % 7));
  const days = [...Array(7)].map((_, i) => ymd(addDays(monday, i)));
  return { from: days[0], to: days[6], days };
}

function subscribeReservations() {
  const { from, to } = viewRange();
  const key = from + "~" + to;
  if (key === state.rangeKey) return;
  state.rangeKey = key;
  if (state.unsubRes) state.unsubRes();
  state.reservations = [];
  const q = query(collection(db, "reservations"), where("date", ">=", from), where("date", "<=", to));
  state.unsubRes = onSnapshot(q, (snap) => {
    state.reservations = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, showLoadError);
}

// ---------------------------------------------------------------
//  操作バー
// ---------------------------------------------------------------
$("viewTabs").addEventListener("click", (e) => {
  const v = e.target.closest("button")?.dataset.view;
  if (!v || v === state.view) return;
  state.view = v;
  state.needScroll = true;
  localStorage.setItem("yoyaku.view", v);
  changed();
});
$("itemSel").addEventListener("change", (e) => {
  state.viewItem = e.target.value;
  localStorage.setItem("yoyaku.viewItem", state.viewItem);
  render();
});
$("calFont").addEventListener("change", (e) => {
  localStorage.setItem("yoyaku.calFont", e.target.value);
  render();
});
$("typeTabs").addEventListener("click", (e) => {
  const t = e.target.closest("button")?.dataset.type;
  if (!t) return;
  state.type = t;
  localStorage.setItem("yoyaku.tab", t);
  render();
});
$("modeTabs").addEventListener("click", (e) => {
  const m = e.target.closest("button")?.dataset.mode;
  if (!m) return;
  state.mode = m;
  state.needScroll = true;
  localStorage.setItem("yoyaku.mode", m);
  changed();
});
$("prevBtn").addEventListener("click", () => move(-1));
$("nextBtn").addEventListener("click", () => move(1));
$("todayBtn").addEventListener("click", () => { state.date = ymd(new Date()); changed(); });
// キーボード：← → で前・次、T で今日（入力中や、画面を開いているときは働きません）
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if ($("mainView").classList.contains("hidden") || document.querySelector(".modal-bg:not(.hidden)")) return;
  if (e.target.closest?.("input, select, textarea, [contenteditable]")) return;
  if (e.key === "ArrowLeft") move(-1);
  else if (e.key === "ArrowRight") move(1);
  else if (e.key === "t" || e.key === "T") $("todayBtn").click();
  else return;
  e.preventDefault();
});
$("newBtn").addEventListener("click", () => {
  const it = state.view !== "list" ? currentItem() : null;
  openForm({ dates: [state.date], itemIds: it && !locked(it.id) ? [it.id] : [] });
});

function move(dir) {
  if (state.view === "cal") {
    const d = parseYmd(state.date);
    state.date = ymd(new Date(d.getFullYear(), d.getMonth() + dir, 1));
  } else {
    const step = state.view === "item" ? ITEM_DAYS : state.mode === "day" ? 1 : 7;
    state.date = ymd(addDays(parseYmd(state.date), dir * step));
  }
  changed();
}
// ---------------------------------------------------------------
//  操作のお知らせ（画面の下に数秒だけ出る「予約しました」など）
// ---------------------------------------------------------------
let toastTimer = 0;
function toast(msg) {
  let el = $("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast";
    el.setAttribute("role", "status");
    document.body.appendChild(el);
  }
  el.textContent = "✓ " + msg;
  el.classList.remove("show");
  void el.offsetWidth; // 続けて出したときも、もう一度ふわっと出す
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}
// 保存した予約を、表の中で少しのあいだ光らせる（どこに入ったか分かるように）
const flash = { ids: new Set(), until: 0 };
function flashIds(ids) {
  flash.ids = new Set(ids);
  flash.until = Date.now() + 2500;
}
const flashCls = (r) => (Date.now() < flash.until && (flash.ids.has(r.id) || (r.spanId && flash.ids.has(r.spanId))) ? " flash" : "");

function changed() {
  state.sideMonth = null; // 左のカレンダーを選んだ日の月に合わせる
  state.sidePicker = 0;
  subscribeReservations();
  render();
}

// ---------------------------------------------------------------
//  表示
// ---------------------------------------------------------------
const itemById = (id) => state.items.find((i) => i.id === id);
// 「管理者のみ」のアイテムで、いまのログインでは予約・変更・削除ができないか
const locked = (itemId) => !state.isAdmin && !!itemById(itemId)?.adminOnly;
const LOCK_TITLE = "管理者のみ予約できます（管理者のIDでログインすると予約・変更・削除できます）";
const lockMark = (it) => (it.adminOnly ? `<span class="lock-mark" title="${LOCK_TITLE}">🔒</span>` : "");
function lockedAlert(itemId) {
  alert(`「${itemById(itemId)?.name || ""}」は、管理者のみ予約できます。\n予約・変更・削除をするときは、管理者のIDでログインしてください。`);
}
// アイテム別・カレンダーで表示しているアイテム（選んでいなければ先頭）
function currentItem() {
  return itemById(state.viewItem) || sortedItems()[0] || null;
}
function sortedItems() {
  return [...state.items].sort((a, b) => typeRank(a.type) - typeRank(b.type));
}
function renderItemSel() {
  const cur = currentItem();
  $("itemSel").innerHTML = TYPES.map((t) => {
    const label = TYPE_LABEL[t];
    const list = state.items.filter((i) => (i.type || "room") === t);
    return list.length ? `<optgroup label="${esc(label)}">` + list.map((i) =>
      `<option value="${esc(i.id)}"${cur && cur.id === i.id ? " selected" : ""}>${i.adminOnly ? "🔒" : ""}${esc(i.name)}</option>`).join("") + `</optgroup>` : "";
  }).join("");
}
function visibleItems() {
  if (state.type === "all") return sortedItems();
  return state.items.filter((i) => (i.type || "room") === state.type);
}
// 予約の団体名（以前の名前で登録した予約は、新しい名前にして返す）
function orgOf(r) {
  const n = r?.org || "";
  return ORG_RENAME[n] && !state.settings.orgs.some((o) => o.name === n) ? ORG_RENAME[n] : n;
}
function colorOf(r) {
  const org = state.settings.orgs.find((o) => o.name === orgOf(r));
  return org ? org.color : r.color || "";
}
function styleOf(r) {
  const c = colorOf(r);
  return c ? `background:${esc(c)};color:${textColorFor(c)}` : "";
}
// ---------------------------------------------------------------
//  日付をまたぐ予約
//  保存するときは1日ずつに分け（例：12/16 18:00〜24:00 と 12/17 0:00〜10:00）、
//  同じ spanId と、全体の期間 span {sd:開始日, s:開始時刻, ed:終了日, e:終了時刻} を持たせます。
//  表示・二重予約チェック・出力・1年自動削除は、今までどおり1日分ずつ扱えます。
// ---------------------------------------------------------------
const DAY_MIN = 24 * 60;
const MAX_SPAN_DAYS = 62;
const mdDate = (s) => { const d = parseYmd(s); return `${d.getMonth() + 1}/${d.getDate()}`; };
// 期間を1日ずつに分ける
function splitSpan(sd, s, ed, e) {
  const out = [];
  for (let d = parseYmd(sd); ymd(d) <= ed; d = addDays(d, 1)) {
    const date = ymd(d);
    const start = date === sd ? s : 0;
    const end = date === ed ? e : DAY_MIN;
    if (start < end) out.push({ date, start, end });
  }
  return out;
}
// 期間全体の文字（例：12月16日(水) 18:00 〜 12月17日(木) 10:00）
function periodText(r, short = false) {
  const f = short ? shortDate : jpDate;
  if (!r.span) return `${f(r.date)} ${hm(r.start)}〜${hm(r.end)}`;
  return `${f(r.span.sd)} ${hm(r.span.s)} 〜 ${f(r.span.ed)} ${hm(r.span.e)}`;
}
// 表の帯に出す時刻（日をまたぐときは続き先・続き元の日付も出す）
function barTime(r) {
  const sp = r.span;
  if (!sp) return `${hm(r.start)}-${hm(r.end)}`;
  if (r.date === sp.sd) return `${hm(r.start)}→${mdDate(sp.ed)} ${hm(sp.e)}`;
  if (r.date === sp.ed) return `${mdDate(sp.sd)} ${hm(sp.s)}→${hm(r.end)}`;
  return `終日(${mdDate(sp.sd)}→${mdDate(sp.ed)})`;
}
// カレンダー（1か月）用の短い時刻
function calTime(r) {
  const sp = r.span;
  if (!sp) return hm(r.start);
  if (r.date === sp.sd) return `${hm(r.start)}→`;
  if (r.date === sp.ed) return `→${hm(r.end)}`;
  return "終日";
}
// 同じ予約（日をまたぐ予約なら全部の日の分）を取り出す
async function spanPieces(r) {
  if (!r.spanId) return [r];
  const snap = await getDocs(query(collection(db, "reservations"), where("spanId", "==", r.spanId)));
  const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return list.length ? list : [r];
}
// 同時に登録したほかの予約（同じ予約の別の日の分は除く）と、その件数
function groupOthersOf(r, docs) {
  const others = docs.filter((d) => d.id !== r.id).map((d) => ({ id: d.id, ...d.data() }))
    .filter((x) => !locked(x.itemId) && canEdit(x) && !(r.spanId && x.spanId === r.spanId));
  return { others, count: new Set(others.map((x) => x.spanId || x.id)).size };
}

function tooltip(r) {
  const it = itemById(r.itemId);
  return [
    periodText(r, true),
    `アイテム：${it ? it.name : "（削除されたアイテム）"}`,
    r.text && `テキスト：${r.text}`,
    `予約者：${r.name}`,
    r.org && `団体：${orgOf(r)}`,
    r.purpose && `利用目的：${r.purpose}`,
    r.industry && `業種：${r.industry}`,
    r.topic && `相談事項：${r.topic}`,
    r.country && `対象国：${r.country}`,
    r.note && `備考：${r.note}`,
  ].filter(Boolean).join("\n");
}

function render() {
  if ($("mainView").classList.contains("hidden")) return;
  document.querySelectorAll("#typeTabs .btn").forEach((b) => b.classList.toggle("on", b.dataset.type === state.type));
  document.querySelectorAll("#modeTabs .btn").forEach((b) => b.classList.toggle("on", b.dataset.mode === state.mode));
  document.querySelectorAll("#viewTabs button").forEach((b) => b.classList.toggle("on", b.dataset.view === state.view));
  const view = state.view;
  const isList = view === "list";
  ["typeTabs", "modeTabs"].forEach((id) => $(id).classList.toggle("hidden", !isList));
  $("itemSel").classList.toggle("hidden", isList);
  $("sizeCtl").classList.toggle("hidden", view === "cal");
  $("fontCtl").classList.toggle("hidden", view !== "cal");
  const { days } = viewRange();
  const dayLike = isList && state.mode === "day";
  const cm = parseYmd(state.date);
  $("dateLabel").textContent = view === "cal" ? `${cm.getFullYear()}年${cm.getMonth() + 1}月`
    : dayLike ? jpDate(state.date) : `${shortDate(days[0])} 〜 ${shortDate(days[days.length - 1])}`;
  const nav = view === "cal" ? ["◀ 前月", "今月", "次月 ▶"] : view === "item" ? ["◀ 前頁", "今日", "次頁 ▶"]
    : dayLike ? ["◀ 前日", "今日", "翌日 ▶"] : ["◀ 前週", "今週", "翌週 ▶"];
  [$("prevBtn").textContent, $("todayBtn").textContent, $("nextBtn").textContent] = nav;
  renderSideCal();
  if (!isList) renderItemSel();

  $("legend").innerHTML = state.settings.orgs
    .map((o) => `<span><i class="swatch" style="background:${esc(o.color)}"></i>${esc(o.name)}</span>`).join("")
    + `<span style="color:#666">${matchMedia("(pointer: coarse)").matches
      ? "※空いている所をタップすると、予約を登録できます。予約をタップすると、詳細の確認・変更・削除ができます。"
      : view === "cal"
      ? "※日付を押すと、その日の一覧を表示します。空いている所をクリックすると予約を登録できます。予約をクリックすると、詳細の確認・変更・削除ができます。"
      : dayLike || view === "item"
      ? "※空いている時間帯をドラッグ（またはクリック）すると、予約を登録できます。予約をクリックすると、詳細の確認・変更・削除ができます。"
      : "※空いている欄をクリックすると、予約を登録できます。予約をクリックすると、詳細の確認・変更・削除ができます。"}</span>`;

  const items = isList ? visibleItems() : state.items;
  if (!items.length) {
    $("chartWrap").innerHTML = `<div class="empty-msg">${state.items.length
      ? "この種類のアイテムは、まだ登録されていません。"
      : "アイテムがまだ登録されていません。<br>右上の「管理画面」から追加してください。"}</div>`;
    return;
  }
  // 行の並び：一覧の日表示＝アイテムごと、アイテム別＝日付ごと
  const it = currentItem();
  const rows = view === "item"
    ? days.map((d) => ({ it, date: d }))
    : items.map((x) => ({ it: x, date: state.date }));
  const head = view === "item" ? `${lockMark(it)}${esc(it.name)}` : "アイテム";
  const timeChart = dayLike || view === "item";
  if (state.printing) {
    // 印刷：設定の時間帯だけを、A4横に収まる幅で
    const { startHour, endHour } = state.settings;
    const W = Math.floor((PRINT_W - itemW()) / Math.max(1, endHour - startHour));
    $("chartWrap").innerHTML = view === "cal" ? renderMonth(it, days) : timeChart ? renderDay(rows, head, startHour, endHour, W) : renderWeek(items, days);
    return;
  }
  const wrap = $("chartWrap");
  const prevW = hourW;
  const keepLeft = wrap.scrollLeft;
  wrap.style.setProperty("--row-h", rowH() + "px");
  wrap.style.setProperty("--cal-font", calFont() + "px");
  wrap.classList.toggle("compact", rowH() < 34);
  wrap.innerHTML = view === "cal" ? renderMonth(it, days) : timeChart ? renderDay(rows, head) : renderWeek(items, days);
  $("rowHRange").value = rowH();
  $("hourWRange").value = hourW;
  $("hourWRange").disabled = !timeChart;
  $("calFont").value = String(calFont());
  if (timeChart) {
    // 最初は、よく使う時間帯（管理画面で設定、初期値 8時〜20時）が見えるように
    wrap.scrollLeft = state.needScroll ? Math.max(0, state.settings.startHour * hourW - 14) : keepLeft * (hourW / prevW);
    state.needScroll = false;
  } else if (view === "cal") {
    wrap.scrollLeft = 0;
  }
}

// ---------------------------------------------------------------
//  左のカレンダー（日付をクリックするとその日へ）
// ---------------------------------------------------------------
function renderSideCal() {
  if (!state.sideMonth) { state.sideMonth = parseYmd(state.date); state.sideMonth.setDate(1); }
  const m = state.sideMonth;
  const first = new Date(m.getFullYear(), m.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  const today = ymd(new Date());
  const shown = new Set(viewRange().days);
  if (state.sidePicker) {
    // 年・月をまとめて選ぶ画面
    const y = state.sidePicker;
    const cur = parseYmd(state.date);
    let p = `<div class="cal-head">
      <button type="button" class="btn small" data-year="-1" title="前の年">◀</button>
      <b>${y}年</b>
      <button type="button" class="btn small" data-year="1" title="次の年">▶</button></div><div class="month-grid">`;
    for (let i = 0; i < 12; i++) {
      const cls = [y === cur.getFullYear() && i === cur.getMonth() ? "sel" : "",
        y === new Date().getFullYear() && i === new Date().getMonth() ? "today" : ""].join(" ");
      p += `<button type="button" class="${cls}" data-month="${i}">${i + 1}月</button>`;
    }
    $("sideCal").innerHTML = p + `</div><div class="note" style="text-align:center">月を選んでください</div>`;
    return;
  }
  let h = `<div class="cal-head">
      <button type="button" class="btn small" data-side="-1" title="前の月">◀</button>
      <button type="button" class="month-title" data-picker="1" title="押すと月を選べます">${m.getFullYear()}年${m.getMonth() + 1}月 ▾</button>
      <button type="button" class="btn small" data-side="1" title="次の月">▶</button></div>
    <table><tr>` + ["日", "月", "火", "水", "木", "金", "土"].map((w, i) => `<th class="${i === 0 ? "sun" : i === 6 ? "sat" : ""}">${w}</th>`).join("") + `</tr>`;
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    if (i % 7 === 0) {
      if (d.getMonth() !== m.getMonth() && i > 0) break;
      h += "<tr>";
    }
    const s = ymd(d);
    const cls = ["day", d.getMonth() !== m.getMonth() ? "other" : "", shown.has(s) ? "sel" : "", s === today ? "today" : "",
      d.getDay() === 0 || holidayName(d) ? "sun" : d.getDay() === 6 ? "sat" : ""].join(" ");
    const hol = holidayName(d);
    h += `<td class="${cls}" data-date="${s}"${hol ? ` title="${hol}"` : ""}>${d.getDate()}</td>`;
    if (i % 7 === 6) h += "</tr>";
  }
  h += `</table>`;
  $("sideCal").innerHTML = h;
}
$("sideCal").addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (t?.dataset.picker) { state.sidePicker = state.sideMonth.getFullYear(); renderSideCal(); return; }
  if (t?.dataset.year) { state.sidePicker += Number(t.dataset.year); renderSideCal(); return; }
  if (t?.dataset.month) {
    state.sideMonth = new Date(state.sidePicker, Number(t.dataset.month), 1);
    state.sidePicker = 0;
    renderSideCal();
    return;
  }
  const nav = e.target.closest("[data-side]");
  if (nav) {
    state.sideMonth = new Date(state.sideMonth.getFullYear(), state.sideMonth.getMonth() + Number(nav.dataset.side), 1);
    renderSideCal();
    return;
  }
  const td = e.target.closest("td.day");
  if (!td) return;
  state.date = td.dataset.date;
  changed();
});

// ---------------------------------------------------------------
//  表示の大きさ（縦＝行の高さ、横＝1時間の幅）。このパソコンに保存
// ---------------------------------------------------------------
const ROW_H_DEFAULT = 30;
function rowH() {
  return Number(localStorage.getItem("yoyaku.rowH")) || ROW_H_DEFAULT;
}
$("rowHRange").addEventListener("input", (e) => {
  localStorage.setItem("yoyaku.rowH", e.target.value);
  render();
});
$("hourWRange").addEventListener("input", (e) => {
  localStorage.setItem("yoyaku.hourW", e.target.value);
  render();
});
$("sizeReset").addEventListener("click", () => {
  localStorage.removeItem("yoyaku.rowH");
  localStorage.removeItem("yoyaku.hourW");
  state.needScroll = true;
  render();
});

// --- カレンダーと予約表の境目：ドラッグで幅を変える（このパソコンに保存） ---
const SIDE_W_DEFAULT = 240;
function applySideW(w) {
  document.querySelector(".side").style.width = Math.max(170, Math.min(520, w)) + "px";
}
applySideW(Number(localStorage.getItem("yoyaku.sideW")) || SIDE_W_DEFAULT);
$("splitter").addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const sp = $("splitter");
  sp.setPointerCapture(e.pointerId);
  sp.classList.add("active");
  const side = document.querySelector(".side");
  const startX = e.clientX, startW = side.getBoundingClientRect().width;
  const move = (ev) => applySideW(startW + ev.clientX - startX);
  const up = () => {
    sp.classList.remove("active");
    sp.removeEventListener("pointermove", move);
    sp.removeEventListener("pointerup", up);
    sp.removeEventListener("pointercancel", up);
    localStorage.setItem("yoyaku.sideW", Math.round(side.getBoundingClientRect().width));
    render();
  };
  sp.addEventListener("pointermove", move);
  sp.addEventListener("pointerup", up);
  sp.addEventListener("pointercancel", up);
});
$("splitter").addEventListener("dblclick", () => {
  localStorage.removeItem("yoyaku.sideW");
  applySideW(SIDE_W_DEFAULT);
  render();
});

// 画面の大きさが変わったら描き直す
let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { state.needScroll = true; render(); }, 200);
});

// ---------------------------------------------------------------
//  印刷（A4横に収まるように）
// ---------------------------------------------------------------
const PRINT_W = 1040; // A4横の印刷範囲のおよその幅（ピクセル）
window.addEventListener("beforeprint", () => {
  state.printing = true;
  const it = state.view !== "list" ? currentItem() : null;
  $("printHead").textContent = `${state.settings.title}　${it ? it.name + "　" : ""}${$("dateLabel").textContent}`;
  render();
});
window.addEventListener("afterprint", () => {
  state.printing = false;
  state.needScroll = true;
  render();
});
$("printBtn").addEventListener("click", () => window.print());

// ---------------------------------------------------------------
//  出力（期間・形式・対象を選んで、予約の一覧を Excel または CSV でダウンロード）
// ---------------------------------------------------------------
function outRange(kind) {
  const t = new Date();
  const y = t.getFullYear(), m = t.getMonth();
  const fy = m >= 3 ? y : y - 1; // 年度は4月はじまり
  const range = {
    thisMonth: [new Date(y, m, 1), new Date(y, m + 1, 0)],
    lastMonth: [new Date(y, m - 1, 1), new Date(y, m, 0)],
    thisYear: [new Date(fy, 3, 1), new Date(fy + 1, 2, 31)],
    lastYear: [new Date(fy - 1, 3, 1), new Date(fy, 2, 31)],
  }[kind];
  $("outFrom").value = ymd(range[0]);
  $("outTo").value = ymd(range[1]);
}
function openOut() {
  if (!$("outFrom").value) outRange("lastMonth");
  const t = document.querySelector(`input[name=outType][value="${state.type}"]`);
  if (t) t.checked = true;
  const f = document.querySelector(`input[name=outFormat][value="${localStorage.getItem("yoyaku.outFormat") || "xlsx"}"]`);
  if (f) f.checked = true;
  $("outErr").textContent = "";
  $("outMsg").textContent = "";
  $("outModal").classList.remove("hidden");
  openLayer("out");
}
function closeOut(keepHistory = false) {
  if ($("outModal").classList.contains("hidden")) return;
  $("outModal").classList.add("hidden");
  if (!keepHistory) closeLayer();
}
$("outBtn").addEventListener("click", openOut);
$("outCloseBtn").addEventListener("click", () => closeOut());
$("outModal").addEventListener("mousedown", (e) => { if (e.target === $("outModal")) closeOut(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("outModal").classList.contains("hidden")) closeOut(); });
document.querySelectorAll("[data-out-range]").forEach((b) => b.addEventListener("click", () => outRange(b.dataset.outRange)));

const WEEK = "日月火水木金土";
const OUT_COLS = [
  // [見出し, Excelでの列の幅]
  ["日付", 12], ["曜日", 6], ["開始", 7], ["終了", 7], ["利用時間（分）", 9], ["種類", 9], ["アイテム", 44],
  ["テキスト", 30], ["予約者", 12], ["団体", 12], ["利用目的", 14], ["業種", 12], ["相談事項", 20], ["対象国", 14], ["備考", 30],
];
function outRows(list) {
  return list.map((r) => {
    const it = itemById(r.itemId);
    return [
      r.date.replace(/-/g, "/"), WEEK[weekday(r.date)], tm(r.start), tm(r.end), r.end - r.start,
      it ? TYPE_LABEL[it.type || "room"] : "", it ? it.name : "（削除されたアイテム）",
      r.text || "", r.name || "", orgOf(r), r.purpose || "", r.industry || "", r.topic || "", r.country || "", r.note || "",
    ];
  });
}
function saveBlob(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// --- CSV ---
const csvCell = (v) => {
  const s = String(v ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function makeCsv(rows) {
  const lines = [OUT_COLS.map((c) => c[0]), ...rows].map((cols) => cols.map(csvCell).join(","));
  // 先頭のBOMで、Excelで開いても文字化けしないようにする
  return new Blob(["﻿" + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
}

// --- Excel（必要になったときだけ ExcelJS を読み込む） ---
let excelJsLoading = null;
function loadExcelJs() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
  excelJsLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = new URL("lib/exceljs.min.js", import.meta.url).href; // app.js と同じ場所の lib から読む
    s.onload = () => resolve(window.ExcelJS);
    s.onerror = () => { excelJsLoading = null; reject(new Error("Excelを作る部品を読み込めませんでした。通信状態を確認してください。")); };
    document.head.appendChild(s);
  });
  return excelJsLoading;
}
async function makeXlsx(rows, list, { from, to, typeLabel }) {
  const ExcelJS = await loadExcelJs();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("予約一覧", {
    views: [{ state: "frozen", ySplit: 4 }],
    pageSetup: {
      paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      horizontalCentered: true, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
      printTitlesRow: "4:4",
    },
    headerFooter: { oddFooter: "&C&P / &N ページ" },
  });
  const N = OUT_COLS.length;
  ws.columns = OUT_COLS.map(([, width]) => ({ width }));
  const font = { name: "游ゴシック", size: 10 };

  // 1〜2行目：表題と条件
  ws.mergeCells(1, 1, 1, N);
  ws.getCell(1, 1).value = state.settings.title;
  ws.getCell(1, 1).font = { ...font, size: 14, bold: true };
  ws.getRow(1).height = 24;
  ws.mergeCells(2, 1, 2, N);
  ws.getCell(2, 1).value = `予約一覧　　期間：${jpDate(from)} 〜 ${jpDate(to)}　　対象：${typeLabel}　　件数：${rows.length}件　　（${jpDate(ymd(new Date()))} 出力）`;
  ws.getCell(2, 1).font = font;

  // 4行目：見出し
  const head = ws.getRow(4);
  head.values = OUT_COLS.map((c) => c[0]);
  head.height = 30;
  const thin = { style: "thin", color: { argb: "FF999999" } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  head.eachCell((c) => {
    c.font = { ...font, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF5B4A8B" } };
    c.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    c.border = border;
  });

  // 5行目から：予約。日付が変わるごとに背景を白／薄い灰色で交互にして、日の区切りを見やすくする
  const argb = (hex) => "FF" + String(hex).replace("#", "").toUpperCase();
  let shade = true, prevDate = "";
  rows.forEach((vals, i) => {
    const r = list[i];
    if (r.date !== prevDate) { shade = !shade; prevDate = r.date; }
    const row = ws.getRow(5 + i);
    row.values = vals;
    row.eachCell({ includeEmpty: true }, (c, col) => {
      if (col > N) return;
      c.font = font;
      c.border = border;
      c.alignment = { vertical: "top", wrapText: col >= 7, horizontal: col === 5 ? "right" : col <= 6 ? "center" : "left" };
      if (shade) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF2F0F7" } };
    });
    const dow = weekday(r.date);
    if (dow === 0 || holidayName(r.date)) row.getCell(2).font = { ...font, color: { argb: "FFC62828" } };
    else if (dow === 6) row.getCell(2).font = { ...font, color: { argb: "FF1565C0" } };
    // 団体の欄は、予約表と同じ色で塗る
    const color = colorOf(r);
    if (/^#[0-9a-f]{6}$/i.test(color)) {
      const cell = row.getCell(10);
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(color) } };
      cell.font = { ...font, color: { argb: argb(textColorFor(color) === "#fff" ? "#ffffff" : "#222222") } };
      cell.alignment = { vertical: "top", horizontal: "center" };
    }
  });
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + rows.length, column: N } };

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

$("outRunBtn").addEventListener("click", async () => {
  $("outErr").textContent = "";
  $("outMsg").textContent = "";
  const from = $("outFrom").value, to = $("outTo").value;
  const type = document.querySelector("input[name=outType]:checked")?.value || "all";
  const format = document.querySelector("input[name=outFormat]:checked")?.value || "xlsx";
  if (!from || !to) { $("outErr").textContent = "期間を選んでください。"; return; }
  if (from > to) { $("outErr").textContent = "期間の始めと終わりが逆になっています。"; return; }
  localStorage.setItem("yoyaku.outFormat", format);
  $("outRunBtn").disabled = true;
  $("outMsg").textContent = "作成中です…";
  try {
    const snap = await getDocs(query(collection(db, "reservations"), where("date", ">=", from), where("date", "<=", to)));
    const itemRank = (id) => {
      const it = itemById(id);
      return it ? typeRank(it.type) * 100000 + (it.order ?? 0) : 999999;
    };
    const list = snap.docs.map((d) => d.data())
      .filter((r) => type === "all" || (itemById(r.itemId)?.type || "room") === type)
      .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start || itemRank(a.itemId) - itemRank(b.itemId));
    if (!list.length) { $("outMsg").textContent = ""; $("outErr").textContent = "この期間には予約がありません。"; return; }
    const rows = outRows(list);
    const typeLabel = type === "all" ? "すべて" : TYPE_LABEL[type];
    const base = `予約一覧_${from}〜${to}${type === "all" ? "" : "_" + typeLabel}`;
    if (format === "csv") saveBlob(makeCsv(rows), base + ".csv");
    else saveBlob(await makeXlsx(rows, list, { from, to, typeLabel }), base + ".xlsx");
    $("outMsg").textContent = `出力：${list.length}件`;
  } catch (err) {
    console.error(err);
    $("outMsg").textContent = "";
    $("outErr").textContent = "ダウンロードできませんでした：" + errMsg(err);
  } finally {
    $("outRunBtn").disabled = false;
  }
});

// 日表示の1時間の幅：最初に見せたい時間帯（管理画面の設定）が画面に収まるように決める
function itemW() {
  return window.innerWidth < 700 ? 110 : 220;
}
function calcHourW() {
  const saved = Number(localStorage.getItem("yoyaku.hourW"));
  if (saved) return saved; // 自分で調整した幅（このパソコンに保存）
  const { startHour, endHour } = state.settings;
  const avail = $("chartWrap").clientWidth - 20 - itemW();
  return Math.max(44, Math.min(110, Math.floor(avail / Math.max(1, endHour - startHour))));
}

// 横型タイムチャート。rows は [{ it: アイテム, date: 日付 }]。
// 一覧（日表示）はアイテムごとの行、アイテム別は日付ごとの行になります。
// fromH〜toH 時を表示（ふだんは0〜24時。印刷のときは設定の時間帯だけ）
function renderDay(rows, headLabel, fromH = 0, toH = 24, W = calcHourW()) {
  hourW = W;
  const IW = itemW();
  const base = fromH * 60, width = (toH - fromH) * W;
  const today = ymd(new Date());
  const byDate = state.view === "item";

  // 時刻の目盛り（数字が線の真上に来るように）
  let axis = "";
  for (let h = fromH; h <= toH; h++) {
    const cls = h === fromH ? "first" : h === toH ? "last" : "";
    axis += `<span class="tick-label ${cls}" style="left:${(h - fromH) * W}px">${h}</span>`;
  }
  let html = `<table class="chart day-chart"><thead><tr><th class="item-head" style="width:${IW}px;min-width:${IW}px;max-width:${IW}px">${headLabel}</th>`
    + `<th class="axis-head"><div class="axis" style="width:${width}px;background-size:${W}px 6px">${axis}</div></th></tr></thead><tbody>`;
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();

  for (const { it, date } of rows) {
    const isToday = date === today;
    // アイテム別：土曜は青、日曜・祝日は赤の背景
    const wd = weekday(date);
    const hol = byDate ? holidayName(parseYmd(date)) : "";
    const dayCls = !byDate ? "" : wd === 0 || hol ? "sun-row" : wd === 6 ? "sat-row" : "";
    const bgColor = isToday ? "#fffbe6" : dayCls === "sun-row" ? "#fde4e4" : dayCls === "sat-row" ? "#e3e8fb" : "";
    const laneBg = `background-image:linear-gradient(90deg, #a99fc8 1px, transparent 1px), linear-gradient(90deg, #e6e1f1 1px, transparent 1px);`
      + `background-size:${W}px 100%, ${W / 2}px 100%;${bgColor ? `background-color:${bgColor};` : ""}`;
    const nowLine = isToday && nowMin >= base && nowMin <= toH * 60
      ? `<div class="now-line" style="left:${((nowMin - base) / 60) * W}px" title="現在時刻"></div>` : "";
    const list = state.reservations.filter((r) => r.itemId === it.id && r.date === date).sort((a, b) => a.start - b.start);
    const label = byDate
      ? `<span class="day-link" data-day="${date}" title="${hol ? hol + "　" : ""}この日の一覧へ">${shortDate(date)}</span>${hol ? `<span class="hol-name">${esc(hol)}</span>` : ""}`
      : lockMark(it) + esc(it.name);
    html += `<tr class="${dayCls}"><th class="item-head" style="width:${IW}px;min-width:${IW}px;max-width:${IW}px">${label}</th><td class="lane-cell" style="${laneBg}">`;
    html += `<div class="lane${locked(it.id) ? " locked" : ""}" data-item="${esc(it.id)}" data-date="${date}" style="width:${width}px;${laneBg}">${nowLine}`;
    for (const r of list) {
      const s = Math.min(Math.max(r.start, base), toH * 60);
      const e = Math.min(Math.max(r.end, base), toH * 60);
      if (e <= s && !(r.start >= base && r.start < toH * 60)) continue; // 表示範囲の外
      const left = ((s - base) / 60) * W;
      const w = Math.max(((e - s) / 60) * W, 6);
      const st = styleOf(r);
      html += `<div class="bar${st ? "" : " nocolor"}${flashCls(r)}" data-id="${esc(r.id)}" title="${esc(tooltip(r))}" `
        + `style="left:${Math.min(left, width - 6)}px;width:${w}px;${st}">`
        + `<span class="bar-time">${barTime(r)}</span> ${esc(r.name)}${r.text ? "｜" + esc(r.text) : ""}</div>`;
    }
    html += `</div></td></tr>`;
  }
  return html + `</tbody></table>`;
}

function renderWeek(items, days) {
  const today = ymd(new Date());
  let html = `<table class="chart"><thead><tr><th class="item-head">アイテム</th>`;
  for (const d of days) {
    const wd = weekday(d);
    const hol = holidayName(d);
    const cls = [wd === 6 && !hol ? "sat" : "", wd === 0 || hol ? "sun" : "", d === today ? "today-col" : ""].join(" ");
    html += `<th class="${cls}"><span class="day-link" data-day="${d}" title="${hol ? hol + "　" : ""}この日の詳しい表示へ">${shortDate(d)}</span></th>`;
  }
  html += `</tr></thead><tbody>`;
  for (const it of items) {
    const label = lockMark(it);
    html += `<tr><th class="item-head">${label}${esc(it.name)}</th>`;
    for (const d of days) {
      const list = state.reservations.filter((r) => r.itemId === it.id && r.date === d).sort((a, b) => a.start - b.start);
      html += `<td class="week-cell${d === today ? " today-col" : ""}${locked(it.id) ? " locked" : ""}" data-item="${esc(it.id)}" data-day="${d}">`;
      for (const r of list) {
        const st = styleOf(r);
        html += `<span class="chip${st ? "" : " nocolor"}${flashCls(r)}" data-id="${esc(r.id)}" title="${esc(tooltip(r))}" style="${st}">`
          + `${barTime(r)} ${esc(r.name)}${r.text ? " " + esc(r.text) : ""}</span>`;
      }
      html += `</td>`;
    }
    html += `</tr>`;
  }
  return html + `</tbody></table>`;
}

// カレンダー（1か月）。各日に「時刻 予約者｜テキスト」を並べます
const CAL_FONT_DEFAULT = 13;
function calFont() {
  return Number(localStorage.getItem("yoyaku.calFont")) || CAL_FONT_DEFAULT;
}
function renderMonth(it, days) {
  const today = ymd(new Date());
  const first = parseYmd(days[0]);
  const lock = locked(it.id);
  let html = `<table class="month-cal"><thead><tr>`
    + ["日", "月", "火", "水", "木", "金", "土"].map((w, i) => `<th class="${i === 0 ? "sun" : i === 6 ? "sat" : ""}">${w}</th>`).join("")
    + `</tr></thead><tbody><tr>`;
  for (let i = 0; i < first.getDay(); i++) html += `<td class="blank"></td>`;
  days.forEach((d, i) => {
    const wd = (first.getDay() + i) % 7;
    if (wd === 0 && i > 0) html += `</tr><tr>`;
    const hol = holidayName(parseYmd(d));
    const cls = ["mday", wd === 0 || hol ? "sun" : wd === 6 ? "sat" : "", d === today ? "today" : "", lock ? "locked" : ""].join(" ");
    const list = state.reservations.filter((r) => r.itemId === it.id && r.date === d).sort((a, b) => a.start - b.start);
    html += `<td class="${cls}" data-item="${esc(it.id)}" data-day="${d}">`
      + `<div class="mday-head"><span class="day-link" data-day="${d}" title="${hol ? hol + "　" : ""}この日の一覧へ">${parseYmd(d).getDate()}</span>`
      + `${hol ? `<span class="hol-name">${esc(hol)}</span>` : ""}</div>`;
    for (const r of list) {
      const c = colorOf(r);
      html += `<div class="cal-entry${flashCls(r)}" data-id="${esc(r.id)}" title="${esc(tooltip(r))}">`
        + `<i class="swatch${c ? "" : " none"}" style="${c ? `background:${esc(c)}` : ""}"></i>`
        + `<span class="cal-time">${calTime(r)}</span> ${esc(r.name)}<span class="cal-text">${r.name && r.text ? "｜" : ""}${esc(r.text || "")}</span></div>`;
    }
    html += `</td>`;
  });
  const tail = (7 - ((first.getDay() + days.length) % 7)) % 7;
  for (let i = 0; i < tail; i++) html += `<td class="blank"></td>`;
  return html + `</tr></tbody></table>`;
}

// 表をクリックしたとき
$("chartWrap").addEventListener("click", (e) => {
  const bar = e.target.closest(".bar, .chip, .cal-entry");
  if (bar) {
    const r = state.reservations.find((x) => x.id === bar.dataset.id);
    if (r) openDetail(r);
    return;
  }
  const dayLink = e.target.closest(".day-link");
  if (dayLink) {
    state.date = dayLink.dataset.day;
    state.mode = "day";
    state.view = "list";
    state.needScroll = true;
    localStorage.setItem("yoyaku.mode", "day");
    localStorage.setItem("yoyaku.view", "list");
    changed();
    return;
  }
  const lane = e.target.closest(".lane");
  if (lane) {
    if (Date.now() - laneDrag.doneAt < 600) return; // ドラッグで開いた直後のクリックは無視
    if (locked(lane.dataset.item)) return lockedAlert(lane.dataset.item);
    const m = slotAt(lane, e.clientX);
    openForm({ dates: [lane.dataset.date], itemIds: [lane.dataset.item], start: m, end: Math.min(m + 60, 24 * 60) });
    return;
  }
  const cell = e.target.closest(".week-cell, .mday");
  if (cell) {
    if (locked(cell.dataset.item)) return lockedAlert(cell.dataset.item);
    openForm({ dates: [cell.dataset.day], itemIds: [cell.dataset.item] });
  }
});

// --- 日表示：時間帯をドラッグして選ぶ（りざぶ郎と同じ操作） ---
const laneDrag = { lane: null, from: 0, box: null, moved: false, doneAt: 0 };

// 画面上の位置 → 30分単位の時刻（分）
function slotAt(lane, clientX) {
  const x = clientX - lane.getBoundingClientRect().left;
  const m = Math.floor((x / hourW) * 2) * 30;
  return Math.min(Math.max(m, 0), 24 * 60 - 30);
}
function dragRange(clientX) {
  const m = slotAt(laneDrag.lane, clientX);
  return { start: Math.min(laneDrag.from, m), end: Math.max(laneDrag.from, m) + 30 };
}
function drawDragBox(r) {
  const left = (r.start / 60) * hourW;
  laneDrag.box.style.left = left + "px";
  laneDrag.box.style.width = ((r.end - r.start) / 60) * hourW + "px";
  laneDrag.box.textContent = `${hm(r.start)}〜${hm(r.end)}`;
}

$("chartWrap").addEventListener("pointerdown", (e) => {
  // タッチ操作は画面のスクロールを優先（タップで予約フォームを開く）
  if (e.pointerType === "touch" || e.button !== 0) return;
  const lane = e.target.closest(".lane");
  if (!lane || e.target.closest(".bar") || locked(lane.dataset.item)) return;
  e.preventDefault();
  lane.setPointerCapture(e.pointerId);
  laneDrag.lane = lane;
  laneDrag.from = slotAt(lane, e.clientX);
  laneDrag.moved = false;
  laneDrag.box = document.createElement("div");
  laneDrag.box.className = "sel-box";
  lane.appendChild(laneDrag.box);
  drawDragBox(dragRange(e.clientX));
});
$("chartWrap").addEventListener("pointermove", (e) => {
  if (!laneDrag.lane) return;
  const r = dragRange(e.clientX);
  if (r.end - r.start > 30) laneDrag.moved = true;
  drawDragBox(r);
});
function finishLaneDrag(e, cancel) {
  if (!laneDrag.lane) return;
  const lane = laneDrag.lane;
  const r = dragRange(e.clientX);
  const moved = laneDrag.moved;
  laneDrag.lane = null;
  if (cancel || !moved || !lane.isConnected) { laneDrag.box.remove(); return; } // 動かさなかったときは、ふつうのクリックとして扱う
  laneDrag.doneAt = Date.now();
  openForm({ dates: [lane.dataset.date], itemIds: [lane.dataset.item], start: r.start, end: r.end });
  // 選んだ範囲の色は、フォームを閉じるまで残す
}
$("chartWrap").addEventListener("pointerup", (e) => finishLaneDrag(e, false));
$("chartWrap").addEventListener("pointercancel", (e) => finishLaneDrag(e, true));

// ---------------------------------------------------------------
//  スマホの「戻る」ボタン
//  予約の詳細・予約フォームを開いたら履歴を1つ積み、
//  戻るボタンではページから出ずに、その画面を閉じます。
//  （予約表そのものの画面で戻ったときは、ふつうどおりブラウザに任せます）
// ---------------------------------------------------------------
let skipPop = 0; // 自分で history.back() したときの popstate は無視する
const layerOpen = () => !!history.state?.yoyakuLayer;
function openLayer(name) {
  if (layerOpen()) history.replaceState({ yoyakuLayer: name }, "");
  else history.pushState({ yoyakuLayer: name }, "");
}
// ボタンなどで閉じたとき：積んだ履歴を取り除く
function closeLayer() {
  if (!layerOpen()) return;
  skipPop++;
  history.back();
}
// 画面を開いたまま再読み込みしたときは、履歴の印を消しておく
if (layerOpen()) history.replaceState(null, "");

window.addEventListener("popstate", () => {
  if (skipPop) { skipPop--; return; }
  if (!$("formModal").classList.contains("hidden")) {
    closeTimePop();
    if (formSnapshot() !== form.snapshot
      && !confirm(`入力した内容は、まだ保存されていません。\n入力内容を破棄して、${form.mode === "edit" ? "変更画面" : "予約フォーム"}を閉じますか？`)) {
      history.pushState({ yoyakuLayer: "form" }, ""); // 閉じずにそのまま
      return;
    }
    closeForm(true);
  } else if (!$("detailModal").classList.contains("hidden")) {
    closeDetail(true);
  } else if (!$("outModal").classList.contains("hidden")) {
    closeOut(true);
  } else if (layerOpen()) {
    history.replaceState(null, ""); // 「進む」で戻ってきたときは何も開かない
  }
});

// ---------------------------------------------------------------
//  予約の詳細（予約を押したときに表示。ここから編集・削除）
// ---------------------------------------------------------------
const detail = { r: null, others: [] };

async function openDetail(r) {
  detail.r = r;
  detail.others = [];
  const it = itemById(r.itemId);
  const c = colorOf(r);
  const row = (label, value) => `<tr><th>${label}</th><td>${value || '<span style="color:#999">－</span>'}</td></tr>`;
  $("detailBody").innerHTML = [
    ...(r.span ? [row("日時", `${periodText(r)}<br><span class="hint">日付をまたぐ予約です（変更・削除は期間全体に対して行います）</span>`)]
      : [row("日付", jpDate(r.date)), row("時刻", `${tm(r.start)} 〜 ${tm(r.end)}`)]),
    row("対象アイテム", esc(it ? it.name : "（削除されたアイテム）")),
    row("テキスト", esc(r.text)),
    row("予約者（登録者）", esc(r.name)),
    row("色（団体）", r.org ? `<i class="swatch" style="background:${esc(c)}"></i> ${esc(orgOf(r))}` : ""),
    // 相談室の予約だけの項目（以前の予約で値が入っているものは表示する）
    ...(r.purpose || (it && (it.type || "room") === "room") ? [row("利用目的", esc(r.purpose))] : []),
    ...(r.industry || r.topic || r.country || state.settings.purposes.find((p) => p.name === r.purpose)?.detail
      ? [row("業種（大分類）", esc(r.industry)), row("相談事項", esc(r.topic)), row("対象国", esc(r.country))] : []),
    row("備考", esc(r.note).replace(/\n/g, "<br>")),
  ].join("");
  $("detailMeta").textContent = `登録：${r.createdAt?.toDate ? r.createdAt.toDate().toLocaleString("ja-JP") : "-"}`
    + (r.owner ? `（ID「${r.owner}」）` : "")
    + (r.updatedAt?.toDate ? `　最終変更：${r.updatedAt.toDate().toLocaleString("ja-JP")}` : "");
  $("detailErr").textContent = "";
  const lockedItem = locked(r.itemId);
  const notMine = !lockedItem && !canEdit(r);
  const lk = lockedItem || notMine;
  $("detailLockNote").classList.toggle("hidden", !lockedItem);
  $("detailOwnNote").classList.toggle("hidden", !notMine);
  $("detailEditBtn").classList.toggle("hidden", lk);
  $("detailDelBtn").classList.toggle("hidden", lk);
  $("detailGroupWrap").classList.add("hidden");
  $("detailGroupDel").checked = false;
  $("detailModal").classList.remove("hidden");
  openLayer("detail");
  $("detailCloseBtn").focus();

  // 同時に登録した予約（複数日・複数アイテム）があるか調べる
  if (r.groupId) {
    try {
      const snap = await getDocs(query(collection(db, "reservations"), where("groupId", "==", r.groupId)));
      if (detail.r !== r || lk) return;
      // 「管理者のみ」のアイテムの予約は、まとめて削除の対象から外す
      const g = groupOthersOf(r, snap.docs);
      detail.others = g.others;
      if (g.count) {
        $("detailGroupLabel").textContent = `同時に登録したほかの予約（${g.count}件）もまとめて削除`;
        $("detailGroupWrap").classList.remove("hidden");
      }
    } catch (err) { console.warn(err); }
  }
}
// 削除の確認文（日をまたぐ予約は1件と数える）
function delMsg(all) {
  const n = new Set(all.map((x) => x.spanId || x.id)).size;
  return n > 1 ? `${n}件の予約を削除します。よろしいですか？` : "この予約を削除します。よろしいですか？";
}
function delDone(all) {
  const n = new Set(all.map((x) => x.spanId || x.id)).size;
  return n > 1 ? `${n}件の予約を削除しました` : "予約を削除しました";
}
// keepHistory：履歴はそのままにする（戻るボタンで閉じたとき・続けて編集画面を開くとき）
function closeDetail(keepHistory = false) {
  if ($("detailModal").classList.contains("hidden")) return;
  $("detailModal").classList.add("hidden");
  detail.r = null;
  if (!keepHistory) closeLayer();
}
$("detailCloseBtn").addEventListener("click", () => closeDetail());
$("detailModal").addEventListener("mousedown", (e) => { if (e.target === $("detailModal")) closeDetail(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("detailModal").classList.contains("hidden")) closeDetail(); });
$("detailEditBtn").addEventListener("click", () => {
  const r = detail.r;
  closeDetail(!!r); // 編集画面に切り替えるときは、戻るで予約表に戻れるよう履歴を1つのまま使う
  if (r) openForm({ edit: r });
});
$("detailDelBtn").addEventListener("click", async () => {
  const r = detail.r;
  if (!r) return;
  const all = $("detailGroupDel").checked ? [r, ...detail.others] : [r];
  if (!confirm(delMsg(all))) return;
  try {
    if (r.spanId) all.splice(0, 1, ...(await spanPieces(r)));
    await saveTx({ deletes: all.map((x) => ({ id: x.id, data: x })) });
    closeDetail();
    toast(delDone(all));
  } catch (ex) {
    console.error(ex);
    $("detailErr").textContent = "削除できませんでした：" + errMsg(ex);
  }
});

// ---------------------------------------------------------------
//  予約フォーム
// ---------------------------------------------------------------
const form = { mode: "new", edit: null, dates: new Set(), itemIds: new Set(), org: "", color: "", purpose: "", calMonth: null, groupOthers: [] };

// --- 時刻の入力（「09:30」の形。1分単位で入力でき、10分刻みの候補も出す） ---
const tm = (min) => `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`; // 570 → "09:30"
const timePop = { input: null, el: null, idx: -1, arrowed: false };

function openTimePop(input) {
  closeTimePop();
  const el = document.createElement("div");
  el.className = "time-pop";
  let h = "";
  for (let m = 0; m <= 24 * 60; m += 10) h += `<div class="opt${m % 60 === 0 ? " hour" : ""}" data-min="${m}">${tm(m)}</div>`;
  el.innerHTML = h;
  input.parentElement.appendChild(el);
  timePop.input = input;
  timePop.el = el;
  timePop.arrowed = false;
  el.addEventListener("mousedown", (e) => e.preventDefault()); // 入力欄からフォーカスを外さない
  el.addEventListener("click", (e) => {
    const opt = e.target.closest(".opt");
    if (!opt) return;
    pickTime(Number(opt.dataset.min));
  });
  syncTimePop(true);
}
function closeTimePop() {
  timePop.el?.remove();
  timePop.el = null;
  timePop.input = null;
  timePop.idx = -1;
}
// 入力中の値に近い候補を目立たせ、そこまでスクロール
function syncTimePop(scroll) {
  if (!timePop.el) return;
  const input = timePop.input;
  let m = parseTime(input.value);
  const v = input.value.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (m == null && /^\d{1,2}:?$/.test(v) && Number(v.replace(":", "")) <= 24) m = Number(v.replace(":", "")) * 60; // 「9」→ 9:00 付近
  if (m == null) {
    // 未入力のとき：終了時刻は開始の1時間後、開始時刻はよく使う時間帯の始まり
    const s = parseTime($("fStart").value);
    m = input.id === "fEnd" && s != null ? Math.min(s + 60, 1440) : state.settings.startHour * 60;
  }
  setTimeIdx(Math.round(m / 10), scroll);
}
function setTimeIdx(i, scroll = true) {
  const opts = timePop.el.children;
  i = Math.max(0, Math.min(opts.length - 1, i));
  opts[timePop.idx]?.classList.remove("cur");
  opts[i].classList.add("cur");
  timePop.idx = i;
  if (scroll) timePop.el.scrollTop = opts[i].offsetTop - timePop.el.clientHeight / 2 + opts[i].offsetHeight / 2;
}
function pickTime(min) {
  const input = timePop.input;
  input.value = tm(min);
  closeTimePop();
  // 開始を選んだら、終了が未入力・開始より前のときは1時間後を入れる
  if (input.id === "fStart") {
    const e = parseTime($("fEnd").value);
    if (e == null || e <= min) $("fEnd").value = tm(Math.min(min + 60, 1440));
  }
}
for (const id of ["fStart", "fEnd"]) {
  const input = $(id);
  input.addEventListener("focus", () => openTimePop(input));
  input.addEventListener("click", () => { if (timePop.input !== input) openTimePop(input); });
  input.addEventListener("input", () => { timePop.arrowed = false; syncTimePop(true); });
  input.addEventListener("blur", () => {
    closeTimePop();
    const m = parseTime(input.value);
    if (m != null) input.value = tm(m); // 「930」「0930」→「09:30」
  });
  input.addEventListener("keydown", (e) => {
    if (!timePop.el) {
      if (e.key === "ArrowDown") { openTimePop(input); e.preventDefault(); }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      timePop.arrowed = true;
      setTimeIdx(timePop.idx + (e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Enter") {
      // 入力した値がそのまま使えるときは、その値を優先
      e.preventDefault();
      const typed = parseTime(input.value);
      const cand = Number(timePop.el.children[timePop.idx].dataset.min);
      pickTime(typed != null && !timePop.arrowed ? typed : cand);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      closeTimePop();
    } else if (e.key === "Tab") {
      closeTimePop();
    }
  });
}

function fillSelect(sel, list, value) {
  const opts = [...list];
  if (value && !opts.includes(value)) opts.push(value);
  sel.innerHTML = `<option value="">▼選択してください</option>` + opts.map((v) => `<option>${esc(v)}</option>`).join("");
  sel.value = value || "";
}

async function openForm({ edit = null, dates = [], itemIds = [], start = null, end = null }) {
  if (edit && locked(edit.itemId)) return lockedAlert(edit.itemId);
  if (edit && !canEdit(edit)) return alert("この予約は、ほかの団体のIDで登録された、ほかの団体の色の予約のため、変更・削除できません。");
  itemIds = itemIds.filter((id) => !locked(id));
  form.mode = edit ? "edit" : "new";
  form.edit = edit;
  form.groupOthers = [];
  const sp = edit?.span || null;
  form.dates = new Set(edit ? [sp ? sp.sd : edit.date] : dates);
  form.itemIds = new Set(edit ? [edit.itemId] : itemIds.filter(Boolean));
  form.org = edit ? orgOf(edit) : "";
  form.color = edit ? edit.color || "" : "";
  form.purpose = edit ? edit.purpose || "" : "";
  if (!edit) {
    // ログインしているIDの団体を最初から選んでおく（管理者などは前回選んだ団体）
    const prev = localStorage.getItem("yoyaku.org");
    const last = myOrg() || state.settings.orgs.find((o) => o.name === prev) || state.settings.orgs.find((o) => o.name === ORG_RENAME[prev]);
    if (last) { form.org = last.name; form.color = last.color; }
  }
  form.calMonth = parseYmd(edit ? edit.date : dates[0] || state.date);
  form.calMonth.setDate(1);

  $("formTitle").textContent = edit ? "予約の変更" : "新規予約";
  $("formMeta").textContent = edit
    ? `登録：${edit.createdAt?.toDate ? edit.createdAt.toDate().toLocaleString("ja-JP") : "-"}`
      + (edit.updatedAt?.toDate ? `　最終変更：${edit.updatedAt.toDate().toLocaleString("ja-JP")}` : "")
    : "";
  $("datePickBtn").textContent = edit ? "日付を変更" : "日付指定（複数可）";
  $("itemPickBtn").textContent = edit ? "アイテムを変更" : "アイテム指定（複数可）";
  $("fStart").value = edit ? tm(sp ? sp.s : edit.start) : start != null ? tm(start) : "";
  $("fEnd").value = edit ? tm(sp ? sp.e : edit.end) : end != null ? tm(end) : "";
  $("fSpan").checked = !!sp;
  $("fEndDate").value = sp ? sp.ed : "";
  applySpanUi();
  $("fText").value = edit ? edit.text || "" : "";
  $("fName").value = edit ? edit.name || "" : localStorage.getItem("yoyaku.name") || "";
  $("fNote").value = edit ? edit.note || "" : "";
  $("fCountry").value = edit ? edit.country || "" : "";
  fillSelect($("fIndustry"), state.settings.industries, edit?.industry);
  fillSelect($("fTopic"), state.settings.topics, edit?.topic);
  $("formErr").textContent = "";
  $("deleteBtn").classList.toggle("hidden", !edit);
  $("groupDelWrap").classList.add("hidden");
  $("groupDel").checked = false;
  $("calPanel").classList.add("hidden");
  $("itemPanel").classList.toggle("hidden", form.itemIds.size > 0);
  $("okBtn").disabled = false;
  renderDateList();
  renderItemPanel();
  renderColorList();
  renderPurposeList();
  $("formModal").classList.remove("hidden");
  openLayer("form");
  form.snapshot = formSnapshot();
  if (form.itemIds.size && !matchMedia("(pointer: coarse)").matches) $("fText").focus();

  // 同時に登録した予約（複数日・複数アイテム）があるか調べる
  if (edit?.groupId) {
    try {
      const snap = await getDocs(query(collection(db, "reservations"), where("groupId", "==", edit.groupId)));
      if (form.edit !== edit) return;
      const g = groupOthersOf(edit, snap.docs);
      form.groupOthers = g.others;
      if (g.count) {
        $("groupDelLabel").textContent = `同時に登録したほかの予約（${g.count}件）もまとめて削除`;
        $("groupDelWrap").classList.remove("hidden");
      }
    } catch (err) { console.warn(err); }
  }
}

function closeForm(keepHistory = false) {
  if ($("formModal").classList.contains("hidden")) return;
  closeTimePop();
  $("formModal").classList.add("hidden");
  form.edit = null;
  laneDrag.box?.remove();
  laneDrag.box = null;
  if (!keepHistory) closeLayer();
}
// 入力内容を文字にまとめたもの（開いたときと比べて、変更があるか調べる）
function formSnapshot() {
  return JSON.stringify([[...form.dates].sort(), [...form.itemIds].sort(), form.org,
    $("fSpan").checked, $("fEndDate").value,
    ...["fStart", "fEnd", "fText", "fName", "fIndustry", "fTopic", "fCountry", "fNote"].map((id) => $(id).value.trim()), form.purpose]);
}
$("cancelBtn").addEventListener("click", () => closeForm());
$("formModal").addEventListener("mousedown", (e) => { if (e.target === $("formModal")) closeForm(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("formModal").classList.contains("hidden")) closeForm(); });

// --- 日付をまたぐ ---
function applySpanUi() {
  const on = $("fSpan").checked;
  $("endDateWrap").classList.toggle("hidden", !on);
  $("spanHint").classList.toggle("hidden", !on);
  if (form.mode !== "edit") $("datePickBtn").textContent = on ? "開始日を指定" : "日付指定（複数可）";
}
$("fSpan").addEventListener("change", () => {
  if ($("fSpan").checked) {
    // 開始日は1日だけ。終了日の初期値は開始日の翌日
    const first = [...form.dates].sort()[0];
    if (first) form.dates = new Set([first]);
    if (!$("fEndDate").value && first) $("fEndDate").value = ymd(addDays(parseYmd(first), 1));
    renderDateList();
    if (!$("calPanel").classList.contains("hidden")) renderCalendar();
  }
  applySpanUi();
});

// --- 日付（カレンダー） ---
function renderDateList() {
  const list = [...form.dates].sort();
  $("dateList").innerHTML = list.length ? list.map((d) => `<span class="tag">${jpDate(d)}</span>`).join("") : `<span class="error">日付を選んでください</span>`;
}
$("datePickBtn").addEventListener("click", () => {
  $("calPanel").classList.toggle("hidden");
  renderCalendar();
});
function renderCalendar() {
  const m = form.calMonth;
  const first = new Date(m.getFullYear(), m.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  const today = ymd(new Date());
  let h = `<div class="cal"><div class="cal-head">
    <button type="button" class="btn small" data-cal="-1">◀</button>
    <b>${m.getFullYear()}年${m.getMonth() + 1}月</b>
    <button type="button" class="btn small" data-cal="1">▶</button></div><table><tr>`
    + ["日", "月", "火", "水", "木", "金", "土"].map((w, i) => `<th class="${i === 0 ? "sun" : i === 6 ? "sat" : ""}">${w}</th>`).join("") + `</tr>`;
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    if (i % 7 === 0) h += "<tr>";
    if (d.getMonth() !== m.getMonth()) h += "<td></td>";
    else {
      const s = ymd(d);
      const hol = holidayName(d);
      const cls = ["day", form.dates.has(s) ? "sel" : "", s === today ? "today" : "", d.getDay() === 0 || hol ? "sun" : d.getDay() === 6 ? "sat" : ""].join(" ");
      h += `<td class="${cls}" data-date="${s}"${hol ? ` title="${hol}"` : ""}>${d.getDate()}</td>`;
    }
    if (i % 7 === 6) h += "</tr>";
  }
  h += `</table></div><div class="note">${form.mode === "edit" || $("fSpan").checked ? "日付をクリックすると変更されます。" : "クリックするたびに選択／解除します。複数の日を選べます。"}</div>`;
  $("calPanel").innerHTML = h;
}
$("calPanel").addEventListener("click", (e) => {
  const nav = e.target.closest("[data-cal]");
  if (nav) {
    form.calMonth = new Date(form.calMonth.getFullYear(), form.calMonth.getMonth() + Number(nav.dataset.cal), 1);
    renderCalendar();
    return;
  }
  const td = e.target.closest("td.day");
  if (!td) return;
  const s = td.dataset.date;
  if (form.mode === "edit" || $("fSpan").checked) form.dates = new Set([s]);
  else form.dates.has(s) ? form.dates.delete(s) : form.dates.add(s);
  renderCalendar();
  renderDateList();
});

// --- 対象アイテム ---
function renderItemList() {
  const names = [...form.itemIds].map((id) => itemById(id)?.name || "（削除されたアイテム）");
  $("itemList").innerHTML = names.length ? names.map((n) => `<span class="tag">${esc(n)}</span>`).join("") : `<span class="error">アイテムを選んでください</span>`;
}
function renderItemPanel() {
  const inputType = form.mode === "edit" ? "radio" : "checkbox";
  let h = "";
  for (const type of TYPES) {
    const list = state.items.filter((i) => (i.type || "room") === type);
    if (!list.length) continue;
    h += `<div style="margin-bottom:6px"><b>${TYPE_LABEL[type]}</b>`;
    for (const it of list) {
      const lk = locked(it.id);
      h += `<label${lk ? ` class="disabled" title="${LOCK_TITLE}"` : ""}><input type="${inputType}" name="pickItem" value="${esc(it.id)}"`
        + `${form.itemIds.has(it.id) ? " checked" : ""}${lk ? " disabled" : ""}> ${lockMark(it)}${esc(it.name)}${lk ? "（管理者のみ）" : ""}</label>`;
    }
    h += `</div>`;
  }
  $("itemPanel").innerHTML = h || "アイテムがまだありません。管理画面で追加してください。";
  renderItemList();
}
$("itemPickBtn").addEventListener("click", () => $("itemPanel").classList.toggle("hidden"));
$("itemPanel").addEventListener("change", () => {
  form.itemIds = new Set([...$("itemPanel").querySelectorAll("input:checked")].map((i) => i.value));
  renderItemList();
  updatePurposeUi();
});

// --- 色（団体） ---
function renderColorList() {
  const orgs = [...state.settings.orgs];
  if (form.org && !orgs.some((o) => o.name === form.org)) orgs.push({ name: form.org, color: form.color });
  $("colorList").innerHTML =
    orgs.map((o, i) => `<label><input type="radio" name="org" value="${i}"${form.org === o.name ? " checked" : ""}>`
      + `<i class="swatch" style="background:${esc(o.color)}"></i>${esc(o.name)}</label>`).join("")
;
  $("colorList").dataset.orgs = JSON.stringify(orgs);
  updateCurColor();
}
function updateCurColor() {
  const sw = $("curSwatch");
  if (form.org) { sw.classList.remove("none"); sw.style.background = form.color; }
  else { sw.classList.add("none"); sw.style.background = ""; }
  $("curOrg").textContent = form.org || "未選択";
}
$("colorList").addEventListener("change", (e) => {
  const orgs = JSON.parse($("colorList").dataset.orgs || "[]");
  const o = e.target.value === "" ? null : orgs[Number(e.target.value)];
  form.org = o ? o.name : "";
  form.color = o ? o.color : "";
  updateCurColor();
});

// --- 利用目的（相談室を選んだときだけ表示・必須） ---
const isRoomItem = (id) => { const it = itemById(id); return !!it && (it.type || "room") === "room"; };
const formHasRoom = () => [...form.itemIds].some(isRoomItem);
// 業種・相談事項・対象国も必須になる利用目的か（管理画面で設定）
function purposeNeedsDetail() {
  return formHasRoom() && !!state.settings.purposes.find((p) => p.name === form.purpose)?.detail;
}
const DETAIL_KEYS = ["industry", "topic", "country"];
function isRequired(k) {
  if (DETAIL_KEYS.includes(k)) return purposeNeedsDetail(); // 表示しているときは必須
  return !!state.settings.required[k];
}
function renderPurposeList() {
  const list = state.settings.purposes.map((p) => p.name);
  if (form.purpose && !list.includes(form.purpose)) list.push(form.purpose);
  $("purposeList").innerHTML = list.map((n) =>
    `<label><input type="radio" name="purpose" value="${esc(n)}"${form.purpose === n ? " checked" : ""}> ${esc(n)}</label>`).join("");
  updatePurposeUi();
}
// 業種・相談事項・対象国は、相談室の予約で「業種などを聞く利用目的」を選んだときだけ表示する（それ以外では聞かない）
const detailShown = () => purposeNeedsDetail();
function updatePurposeUi() {
  $("purposeRow").classList.toggle("hidden", !formHasRoom());
  document.querySelectorAll("#resForm [data-detail]").forEach((el) => el.classList.toggle("hidden", !detailShown()));
  document.querySelectorAll("#resForm [data-req]").forEach((el) => el.classList.toggle("hidden", !isRequired(el.dataset.req)));
  $("purposeHint").classList.toggle("hidden", !purposeNeedsDetail());
}
$("purposeList").addEventListener("change", (e) => {
  form.purpose = e.target.value;
  updatePurposeUi();
});

// --- 保存 ---
$("resForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = (m) => {
    $("formErr").textContent = m;
    if (m) $("formErr").scrollIntoView({ block: "center", behavior: "smooth" });
  };
  const dates = [...form.dates].sort();
  const itemIds = [...form.itemIds];
  const start = parseTime($("fStart").value);
  const end = parseTime($("fEnd").value);
  const name = $("fName").value.trim();
  if (!dates.length) return err("日付を選んでください。");
  if (start == null || end == null) return err("時刻は「09:00」のように、半角数字・24時間表記で入力してください。");
  // 日付をまたぐ予約：1日ずつに分ける（終了が翌日の0:00なら、ふつうの1日の予約になります）
  let pieces = null;
  if ($("fSpan").checked) {
    const endDate = $("fEndDate").value;
    if (dates.length > 1) return err("日付をまたぐ予約では、開始日を1日だけ選んでください。");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return err("終了日を選んでください。");
    if (endDate <= dates[0]) return err("終了日は、開始日より後の日付にしてください。（同じ日の予約は「日付をまたぐ」のチェックを外してください）");
    if (Math.round((parseYmd(endDate) - parseYmd(dates[0])) / 86400000) > MAX_SPAN_DAYS) return err(`日付をまたぐ予約は、${MAX_SPAN_DAYS}日先までにしてください。`);
    pieces = splitSpan(dates[0], start, endDate, end);
    if (pieces.length === 1) pieces = null;
  }
  if (!pieces && $("fSpan").checked) {
    // 例：18:00〜翌0:00 は、その日の 18:00〜24:00 として扱う
    const p = splitSpan(dates[0], start, $("fEndDate").value, end)[0];
    if (!p) return err("終了日時は、開始日時より後にしてください。");
  } else if (!pieces && start >= end) return err("終了時刻は、開始時刻より後にしてください。");
  if (!itemIds.length) return err("対象アイテムを選んでください。");
  const lockedIds = itemIds.filter(locked);
  if (lockedIds.length) return err(`「${itemById(lockedIds[0])?.name}」は、管理者のみ予約できます。`);
  if (!form.org) return err("色（団体）を選んでください。");
  const hasRoom = formHasRoom();
  if (hasRoom && !form.purpose) return err("相談室の予約では、利用目的を選んでください。");
  const showDetail = detailShown();
  const vals = {
    text: $("fText").value.trim(), name, note: $("fNote").value.trim(),
    // 表示していない業種・相談事項・対象国は保存しない
    industry: showDetail ? $("fIndustry").value : "", topic: showDetail ? $("fTopic").value : "", country: showDetail ? $("fCountry").value.trim() : "",
  };
  const LABEL = { text: "テキスト", name: "予約者（登録者）", industry: "業種（大分類）", topic: "相談事項", country: "対象国", note: "備考" };
  for (const k of Object.keys(LABEL)) {
    if (!isRequired(k) || vals[k]) continue;
    const how = k === "industry" || k === "topic" ? "選んで" : "入力して";
    return err(DETAIL_KEYS.includes(k)
      ? `利用目的が「${form.purpose}」のときは、「${LABEL[k]}」を${how}ください。`
      : `「${LABEL[k]}」を${how}ください。`);
  }
  if (name) localStorage.setItem("yoyaku.name", name);
  localStorage.setItem("yoyaku.org", form.org);

  // 変更後も自分のIDで扱える予約か（登録したIDでも、色の団体でもなくなる変更はできない）
  const orgKey = accountOfOrg(form.org);
  const owner = form.mode === "edit" ? form.edit.owner || "" : state.me;
  if (!canEditRes({ owner, orgKey }, state.me, state.isAdmin)) {
    return err(`色を「${form.org}」に変えると、この予約はあなたのID（${state.me}）では変更・削除できない予約になるため、保存できません。\n色を変えたいときは、この予約を登録した団体のIDか、管理者のIDで変更してください。`);
  }
  const base = {
    start, end, name,
    text: $("fText").value.trim(),
    org: form.org, color: form.color, orgKey,
    note: $("fNote").value.trim(),
  };
  // 利用目的・業種・相談事項・対象国は相談室の予約にだけ記録する（備品などを一緒に予約しても、そちらには入れない）
  const withPurpose = (itemId) => isRoomItem(itemId)
    ? { purpose: form.purpose, industry: vals.industry, topic: vals.topic, country: vals.country }
    : { purpose: "", industry: "", topic: "", country: "" };

  $("okBtn").disabled = true;
  $("okBtn").textContent = form.mode === "edit" ? "変更中…" : "登録中…";
  err("");
  const newId = () => doc(collection(db, "reservations")).id;
  const span = pieces ? { sd: dates[0], s: start, ed: $("fEndDate").value, e: end } : null;
  // 「日付をまたぐ」で翌日0:00までのときは、その日の〜24:00 にそろえる
  const single = !pieces && $("fSpan").checked ? splitSpan(dates[0], start, $("fEndDate").value, end)[0] : null;
  if (single) { base.start = single.start; base.end = single.end; }
  try {
    if (form.mode === "edit") {
      const old = form.edit;
      if (!pieces && !old.spanId) {
        await saveTx({ update: { id: old.id, old, data: { ...base, ...withPurpose(itemIds[0]), date: dates[0], itemId: itemIds[0] } } });
        flashIds([old.id]);
      } else {
        // 日をまたぐ予約の変更：前の分（全部の日）を消して、新しく分け直して登録
        const olds = await spanPieces(old);
        const spanId = pieces ? old.spanId || newId() : "";
        const keep = { groupId: old.groupId || "", createdAt: old.createdAt || null, owner: old.owner || "" };
        const creates = (pieces || [{ date: dates[0], start: base.start, end: base.end }]).map((p) => ({
          id: newId(), data: { ...base, ...withPurpose(itemIds[0]), ...keep, ...p, itemId: itemIds[0], spanId, span },
        }));
        await saveTx({ creates, deletes: olds.map((x) => ({ id: x.id, data: x })), mustExist: old.id });
        flashIds(creates.map((c) => c.id));
      }
      toast("予約を変更しました");
    } else {
      const groupId = dates.length * itemIds.length > 1 ? newId() : "";
      const creates = [];
      for (const itemId of itemIds) {
        if (pieces) {
          const spanId = newId();
          for (const p of pieces) creates.push({ id: newId(), data: { ...base, ...withPurpose(itemId), ...p, itemId, groupId, spanId, span, owner } });
        } else {
          for (const date of dates) creates.push({ id: newId(), data: { ...base, ...withPurpose(itemId), date, itemId, groupId, owner } });
        }
      }
      await saveTx({ creates });
      flashIds(creates.map((c) => c.id));
      const n = new Set(creates.map((c) => c.data.spanId || c.id)).size;
      toast(n > 1 ? `${n}件の予約を登録しました` : "予約を登録しました");
    }
    closeForm();
    render();
  } catch (ex) {
    console.error(ex);
    err(ex.conflict ? ex.message : (form.mode === "edit" ? "変更できませんでした：" : "登録できませんでした：") + errMsg(ex));
  } finally {
    $("okBtn").disabled = false;
    $("okBtn").textContent = "OK";
  }
});

$("deleteBtn").addEventListener("click", async () => {
  const r = form.edit;
  if (!r) return;
  const all = $("groupDel").checked ? [r, ...form.groupOthers] : [r];
  if (!confirm(delMsg(all))) return;
  try {
    if (r.spanId) all.splice(0, 1, ...(await spanPieces(r)));
    await saveTx({ deletes: all.map((x) => ({ id: x.id, data: x })) });
    closeForm();
    toast(delDone(all));
  } catch (ex) {
    console.error(ex);
    $("formErr").textContent = "削除できませんでした：" + errMsg(ex);
  }
});

// ---------------------------------------------------------------
//  二重予約を防ぐ保存処理
//  locks/{アイテムID}_{日付} に、その日の予約時間をまとめて記録し、
//  トランザクション（全部成功か全部失敗）の中で重なりを確認します。
// ---------------------------------------------------------------
const lockKey = (r) => `${r.itemId}_${r.date}`;

async function saveTx({ creates = [], update = null, deletes = [], mustExist = "" }) {
  await runTransaction(db, async (tx) => {
    const keys = new Set();
    creates.forEach((c) => keys.add(lockKey(c.data)));
    deletes.forEach((d) => keys.add(lockKey(d.data)));
    if (update) { keys.add(lockKey(update.old)); keys.add(lockKey(update.data)); }

    // 1. 読み込み（トランザクションでは先に全部読みます）
    const locks = {};
    for (const k of keys) {
      const snap = await tx.get(doc(db, "locks", k));
      locks[k] = snap.exists() ? { ...(snap.data().ranges || {}) } : {};
    }
    if (update || mustExist) {
      const cur = await tx.get(doc(db, "reservations", update ? update.id : mustExist));
      if (!cur.exists()) throw Object.assign(new Error("この予約は、すでに他の方が削除しています。"), { conflict: true });
    }

    // 2. 消す分・変更前の分を取り除く
    deletes.forEach((d) => delete locks[lockKey(d.data)][d.id]);
    if (update) delete locks[lockKey(update.old)][update.id];

    // 3. 追加する分の重なりを確認
    const adds = [...creates];
    if (update) adds.push({ id: update.id, data: update.data });
    const conflicts = [];
    for (const a of adds) {
      const ranges = locks[lockKey(a.data)];
      for (const [, [s, e]] of Object.entries(ranges)) {
        if (a.data.start < e && s < a.data.end) {
          conflicts.push(`・${itemById(a.data.itemId)?.name || ""}　${jpDate(a.data.date)} ${hm(s)}〜${hm(e)}`);
        }
      }
      ranges[a.id] = [a.data.start, a.data.end];
    }
    if (conflicts.length) {
      throw Object.assign(new Error("次の予約と時間が重なっているため、登録できません。\n" + [...new Set(conflicts)].join("\n")), { conflict: true });
    }

    // 4. 書き込み
    for (const k of keys) {
      const ref = doc(db, "locks", k);
      if (Object.keys(locks[k]).length) tx.set(ref, { ranges: locks[k] });
      else tx.delete(ref);
    }
    for (const c of creates) {
      // 変更で登録し直すときは、最初の登録日時をそのまま残す
      tx.set(doc(db, "reservations", c.id), { ...c.data, createdAt: c.data.createdAt || serverTimestamp(), updatedAt: serverTimestamp() });
    }
    if (update) tx.update(doc(db, "reservations", update.id), { ...update.data, updatedAt: serverTimestamp() });
    for (const d of deletes) tx.delete(doc(db, "reservations", d.id));
  });
}
