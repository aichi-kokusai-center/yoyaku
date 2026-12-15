// =============================================================
//  予約表（利用者用の画面）
// =============================================================
import {
  firebaseConfig, initializeApp, getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged,
  getFirestore, collection, doc, getDocs, onSnapshot, query, where, runTransaction, serverTimestamp,
  esc, ymd, parseYmd, addDays, jpDate, shortDate, weekday, parseTime, hhmm, hm, idToEmail, errMsg,
  normalizeSettings, textColorFor, ADMIN_ID, ID_DOMAIN, TYPE_LABEL,
} from "./common.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const $ = (id) => document.getElementById(id);
const HOUR_W = 64; // 1時間の横幅（ピクセル）

const state = {
  type: localStorage.getItem("yoyaku.type") || "room",
  mode: localStorage.getItem("yoyaku.mode") || "day",
  date: ymd(new Date()),
  settings: normalizeSettings(null),
  items: [],
  reservations: [],
  rangeKey: "",
  unsubs: [],
  unsubRes: null,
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
    $("loginId").focus();
    return;
  }
  $("loginView").classList.add("hidden");
  $("mainView").classList.remove("hidden");
  const isAdmin = user.email === ADMIN_ID + ID_DOMAIN;
  $("who").textContent = isAdmin ? "（管理者でログイン中）" : "";
  ["who", "logoutBtn", "adminLink"].forEach((id) => $(id).classList.remove("hidden"));
  startListeners();
});

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginErr").textContent = "";
  try {
    await signInWithEmailAndPassword(auth, idToEmail($("loginId").value), $("loginPw").value);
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
//  データの読み込み（リアルタイムで更新）
// ---------------------------------------------------------------
function startListeners() {
  stopListeners();
  state.unsubs.push(
    onSnapshot(doc(db, "settings", "main"), (snap) => {
      state.settings = normalizeSettings(snap.exists() ? snap.data() : null);
      $("title").textContent = state.settings.title;
      document.title = state.settings.title;
      fillTimeList();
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

// 表示している期間（日表示なら1日、週表示なら7日）
function viewRange() {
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
$("typeTabs").addEventListener("click", (e) => {
  const t = e.target.closest("button")?.dataset.type;
  if (!t) return;
  state.type = t;
  localStorage.setItem("yoyaku.type", t);
  render();
});
$("modeTabs").addEventListener("click", (e) => {
  const m = e.target.closest("button")?.dataset.mode;
  if (!m) return;
  state.mode = m;
  localStorage.setItem("yoyaku.mode", m);
  changed();
});
$("prevBtn").addEventListener("click", () => move(-1));
$("nextBtn").addEventListener("click", () => move(1));
$("todayBtn").addEventListener("click", () => { state.date = ymd(new Date()); changed(); });
$("datePick").addEventListener("change", (e) => { if (e.target.value) { state.date = e.target.value; changed(); } });
$("newBtn").addEventListener("click", () => openForm({ dates: [state.date] }));

function move(dir) {
  state.date = ymd(addDays(parseYmd(state.date), dir * (state.mode === "day" ? 1 : 7)));
  changed();
}
function changed() {
  subscribeReservations();
  render();
}

// ---------------------------------------------------------------
//  表示
// ---------------------------------------------------------------
const itemById = (id) => state.items.find((i) => i.id === id);
function visibleItems() {
  const order = { room: 0, equip: 1 };
  if (state.type === "all") return [...state.items].sort((a, b) => (order[a.type] ?? 2) - (order[b.type] ?? 2));
  return state.items.filter((i) => (i.type || "room") === state.type);
}
function colorOf(r) {
  const org = state.settings.orgs.find((o) => o.name === r.org);
  return org ? org.color : r.color || "";
}
function styleOf(r) {
  const c = colorOf(r);
  return c ? `background:${esc(c)};color:${textColorFor(c)}` : "";
}
function tooltip(r) {
  const it = itemById(r.itemId);
  return [
    `${shortDate(r.date)} ${hm(r.start)}〜${hm(r.end)}`,
    `アイテム：${it ? it.name : "（削除されたアイテム）"}`,
    r.text && `テキスト：${r.text}`,
    `予約者：${r.name}`,
    r.org && `団体：${r.org}`,
    r.industry && `業種：${r.industry}`,
    r.topic && `相談事項：${r.topic}`,
    r.note && `備考：${r.note}`,
  ].filter(Boolean).join("\n");
}

function render() {
  if ($("mainView").classList.contains("hidden")) return;
  document.querySelectorAll("#typeTabs .btn").forEach((b) => b.classList.toggle("on", b.dataset.type === state.type));
  document.querySelectorAll("#modeTabs .btn").forEach((b) => b.classList.toggle("on", b.dataset.mode === state.mode));
  $("datePick").value = state.date;
  const { days } = viewRange();
  $("dateLabel").textContent = state.mode === "day" ? jpDate(state.date) : `${shortDate(days[0])} 〜 ${shortDate(days[6])}`;
  $("prevBtn").textContent = state.mode === "day" ? "◀ 前日" : "◀ 前週";
  $("nextBtn").textContent = state.mode === "day" ? "翌日 ▶" : "翌週 ▶";

  $("legend").innerHTML = state.settings.orgs
    .map((o) => `<span><i class="swatch" style="background:${esc(o.color)}"></i>${esc(o.name)}</span>`).join("")
    + `<span style="color:#666">${state.mode === "day"
      ? "※空いている時間帯をドラッグ（またはクリック）すると、予約を登録できます。予約をクリックすると、変更・削除できます。"
      : "※空いている欄をクリックすると、予約を登録できます。予約をクリックすると、変更・削除できます。"}</span>`;

  const items = visibleItems();
  if (!items.length) {
    $("chartWrap").innerHTML = `<div class="empty-msg">${state.items.length
      ? "この種類のアイテムは、まだ登録されていません。"
      : "アイテム（相談室・備品）がまだ登録されていません。<br>右上の「管理画面」から追加してください。"}</div>`;
    return;
  }
  $("chartWrap").innerHTML = state.mode === "day" ? renderDay(items) : renderWeek(items, days);
}

function renderDay(items) {
  const { startHour, endHour } = state.settings;
  const hours = Math.max(1, endHour - startHour);
  const width = hours * HOUR_W;
  const startMin = startHour * 60, endMin = endHour * 60;
  const isToday = state.date === ymd(new Date());

  let html = `<table class="chart"><thead><tr><th class="item-head">アイテム</th>`;
  for (let h = startHour; h < endHour; h++) html += `<th class="hour-head" style="width:${HOUR_W}px;min-width:${HOUR_W}px">${h}:00</th>`;
  html += `</tr></thead><tbody>`;
  const laneBg = `background-image:linear-gradient(90deg, #c9c2dc 1px, transparent 1px), linear-gradient(90deg, #ece8f5 1px, transparent 1px);`
    + `background-size:${HOUR_W}px 100%, ${HOUR_W / 2}px 100%;${isToday ? "background-color:#fffbe6;" : ""}`;

  for (const it of items) {
    const list = state.reservations.filter((r) => r.itemId === it.id && r.date === state.date).sort((a, b) => a.start - b.start);
    const label = state.type === "all" ? `<small style="color:#777">[${TYPE_LABEL[it.type] || "相談室"}]</small> ` : "";
    html += `<tr><th class="item-head">${label}${esc(it.name)}</th><td colspan="${hours}">`;
    html += `<div class="lane" data-item="${esc(it.id)}" style="width:${width}px;${laneBg}">`;
    for (const r of list) {
      const s = Math.min(Math.max(r.start, startMin), endMin);
      const e = Math.min(Math.max(r.end, startMin), endMin);
      const left = ((s - startMin) / 60) * HOUR_W;
      const w = Math.max(((e - s) / 60) * HOUR_W, 8);
      const st = styleOf(r);
      html += `<div class="bar${st ? "" : " nocolor"}" data-id="${esc(r.id)}" title="${esc(tooltip(r))}" `
        + `style="left:${Math.min(left, width - 8)}px;width:${w}px;${st}">`
        + `${hm(r.start)}-${hm(r.end)} ${esc(r.name)}<br>${esc(r.text || "")}</div>`;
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
    const cls = [wd === 6 ? "sat" : "", wd === 0 ? "sun" : "", d === today ? "today-col" : ""].join(" ");
    html += `<th class="${cls}"><span class="day-link" data-day="${d}" title="この日の詳しい表示へ">${shortDate(d)}</span></th>`;
  }
  html += `</tr></thead><tbody>`;
  for (const it of items) {
    const label = state.type === "all" ? `<small style="color:#777">[${TYPE_LABEL[it.type] || "相談室"}]</small> ` : "";
    html += `<tr><th class="item-head">${label}${esc(it.name)}</th>`;
    for (const d of days) {
      const list = state.reservations.filter((r) => r.itemId === it.id && r.date === d).sort((a, b) => a.start - b.start);
      html += `<td class="week-cell${d === today ? " today-col" : ""}" data-item="${esc(it.id)}" data-day="${d}">`;
      for (const r of list) {
        const st = styleOf(r);
        html += `<span class="chip${st ? "" : " nocolor"}" data-id="${esc(r.id)}" title="${esc(tooltip(r))}" style="${st}">`
          + `${hm(r.start)}-${hm(r.end)} ${esc(r.name)}${r.text ? " " + esc(r.text) : ""}</span>`;
      }
      html += `</td>`;
    }
    html += `</tr>`;
  }
  return html + `</tbody></table>`;
}

// 表をクリックしたとき
$("chartWrap").addEventListener("click", (e) => {
  const bar = e.target.closest(".bar, .chip");
  if (bar) {
    const r = state.reservations.find((x) => x.id === bar.dataset.id);
    if (r) openForm({ edit: r });
    return;
  }
  const dayLink = e.target.closest(".day-link");
  if (dayLink) {
    state.date = dayLink.dataset.day;
    state.mode = "day";
    localStorage.setItem("yoyaku.mode", "day");
    changed();
    return;
  }
  const lane = e.target.closest(".lane");
  if (lane) {
    if (Date.now() - laneDrag.doneAt < 600) return; // ドラッグで開いた直後のクリックは無視
    const m = slotAt(lane, e.clientX);
    openForm({ dates: [state.date], itemIds: [lane.dataset.item], start: m, end: Math.min(m + 60, state.settings.endHour * 60) });
    return;
  }
  const cell = e.target.closest(".week-cell");
  if (cell) openForm({ dates: [cell.dataset.day], itemIds: [cell.dataset.item] });
});

// --- 日表示：時間帯をドラッグして選ぶ（りざぶ郎と同じ操作） ---
const laneDrag = { lane: null, from: 0, box: null, moved: false, doneAt: 0 };

// 画面上の位置 → 30分単位の時刻（分）
function slotAt(lane, clientX) {
  const { startHour, endHour } = state.settings;
  const x = clientX - lane.getBoundingClientRect().left;
  const m = startHour * 60 + Math.floor((x / HOUR_W) * 2) * 30;
  return Math.min(Math.max(m, startHour * 60), endHour * 60 - 30);
}
function dragRange(clientX) {
  const m = slotAt(laneDrag.lane, clientX);
  return { start: Math.min(laneDrag.from, m), end: Math.max(laneDrag.from, m) + 30 };
}
function drawDragBox(r) {
  const left = ((r.start - state.settings.startHour * 60) / 60) * HOUR_W;
  laneDrag.box.style.left = left + "px";
  laneDrag.box.style.width = ((r.end - r.start) / 60) * HOUR_W + "px";
  laneDrag.box.textContent = `${hm(r.start)}〜${hm(r.end)}`;
}

$("chartWrap").addEventListener("pointerdown", (e) => {
  // タッチ操作は画面のスクロールを優先（タップで予約フォームを開く）
  if (e.pointerType === "touch" || e.button !== 0) return;
  const lane = e.target.closest(".lane");
  if (!lane || e.target.closest(".bar")) return;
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
  openForm({ dates: [state.date], itemIds: [lane.dataset.item], start: r.start, end: r.end });
  // 選んだ範囲の色は、フォームを閉じるまで残す
}
$("chartWrap").addEventListener("pointerup", (e) => finishLaneDrag(e, false));
$("chartWrap").addEventListener("pointercancel", (e) => finishLaneDrag(e, true));

// ---------------------------------------------------------------
//  予約フォーム
// ---------------------------------------------------------------
const form = { mode: "new", edit: null, dates: new Set(), itemIds: new Set(), org: "", color: "", calMonth: null, groupOthers: [] };

function fillTimeList() {
  const { startHour, endHour } = state.settings;
  let h = "";
  for (let m = startHour * 60; m <= endHour * 60; m += 30) h += `<option value="${hhmm(m)}">`;
  $("timeList").innerHTML = h;
}

function fillSelect(sel, list, value) {
  const opts = [...list];
  if (value && !opts.includes(value)) opts.push(value);
  sel.innerHTML = `<option value="">▼選択して下さい</option>` + opts.map((v) => `<option>${esc(v)}</option>`).join("");
  sel.value = value || "";
}

async function openForm({ edit = null, dates = [], itemIds = [], start = null, end = null }) {
  form.mode = edit ? "edit" : "new";
  form.edit = edit;
  form.groupOthers = [];
  form.dates = new Set(edit ? [edit.date] : dates);
  form.itemIds = new Set(edit ? [edit.itemId] : itemIds.filter(Boolean));
  form.org = edit ? edit.org || "" : "";
  form.color = edit ? edit.color || "" : "";
  if (!edit) {
    // 前回選んだ団体を最初から選んでおく
    const last = state.settings.orgs.find((o) => o.name === localStorage.getItem("yoyaku.org"));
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
  $("fStart").value = edit ? hhmm(edit.start) : start != null ? hhmm(start) : "";
  $("fEnd").value = edit ? hhmm(edit.end) : end != null ? hhmm(end) : "";
  $("fText").value = edit ? edit.text || "" : "";
  $("fName").value = edit ? edit.name || "" : localStorage.getItem("yoyaku.name") || "";
  $("fNote").value = edit ? edit.note || "" : "";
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
  $("formModal").classList.remove("hidden");
  (form.itemIds.size ? $("fStart") : $("itemPanel")).focus?.();

  // 同時に登録した予約（複数日・複数アイテム）があるか調べる
  if (edit?.groupId) {
    try {
      const snap = await getDocs(query(collection(db, "reservations"), where("groupId", "==", edit.groupId)));
      if (form.edit !== edit) return;
      form.groupOthers = snap.docs.filter((d) => d.id !== edit.id).map((d) => ({ id: d.id, ...d.data() }));
      if (form.groupOthers.length) {
        $("groupDelLabel").textContent = `同時に登録したほかの予約（${form.groupOthers.length}件）もまとめて削除`;
        $("groupDelWrap").classList.remove("hidden");
      }
    } catch (err) { console.warn(err); }
  }
}

function closeForm() {
  $("formModal").classList.add("hidden");
  form.edit = null;
  laneDrag.box?.remove();
  laneDrag.box = null;
}
$("cancelBtn").addEventListener("click", closeForm);
$("formModal").addEventListener("mousedown", (e) => { if (e.target === $("formModal")) closeForm(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("formModal").classList.contains("hidden")) closeForm(); });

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
      const cls = ["day", form.dates.has(s) ? "sel" : "", s === today ? "today" : "", d.getDay() === 0 ? "sun" : d.getDay() === 6 ? "sat" : ""].join(" ");
      h += `<td class="${cls}" data-date="${s}">${d.getDate()}</td>`;
    }
    if (i % 7 === 6) h += "</tr>";
  }
  h += `</table></div><div class="note">${form.mode === "edit" ? "日付をクリックすると変更されます。" : "クリックするたびに選択／解除します。複数の日を選べます。"}</div>`;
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
  if (form.mode === "edit") form.dates = new Set([s]);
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
  for (const type of ["room", "equip"]) {
    const list = state.items.filter((i) => (i.type || "room") === type);
    if (!list.length) continue;
    h += `<div style="margin-bottom:6px"><b>${TYPE_LABEL[type]}</b>`;
    for (const it of list) {
      h += `<label><input type="${inputType}" name="pickItem" value="${esc(it.id)}"${form.itemIds.has(it.id) ? " checked" : ""}> ${esc(it.name)}</label>`;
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
});

// --- 色（団体） ---
function renderColorList() {
  const orgs = [...state.settings.orgs];
  if (form.org && !orgs.some((o) => o.name === form.org)) orgs.push({ name: form.org, color: form.color });
  $("colorList").innerHTML =
    orgs.map((o, i) => `<label><input type="radio" name="org" value="${i}"${form.org === o.name ? " checked" : ""}>`
      + `<i class="swatch" style="background:${esc(o.color)}"></i>${esc(o.name)}</label>`).join("");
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

// --- 保存 ---
$("resForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = (m) => { $("formErr").textContent = m; };
  const dates = [...form.dates].sort();
  const itemIds = [...form.itemIds];
  const start = parseTime($("fStart").value);
  const end = parseTime($("fEnd").value);
  const name = $("fName").value.trim();
  if (!dates.length) return err("日付を選んでください。");
  if (start == null || end == null) return err("時刻は「0900」のように、半角数字4桁で入力してください。");
  if (start >= end) return err("終了時刻は、開始時刻より後にしてください。");
  if (!itemIds.length) return err("対象アイテムを選んでください。");
  if (!name) return err("予約者（登録者）の氏名を入力してください。");
  if (!form.org) return err("色（団体）を選んでください。");
  localStorage.setItem("yoyaku.name", name);
  localStorage.setItem("yoyaku.org", form.org);

  const base = {
    start, end, name,
    text: $("fText").value.trim(),
    org: form.org, color: form.color,
    industry: $("fIndustry").value, topic: $("fTopic").value,
    note: $("fNote").value.trim(),
  };

  $("okBtn").disabled = true;
  err("");
  try {
    if (form.mode === "edit") {
      const old = form.edit;
      await saveTx({ update: { id: old.id, old, data: { ...base, date: dates[0], itemId: itemIds[0] } } });
    } else {
      const groupId = dates.length * itemIds.length > 1 ? doc(collection(db, "reservations")).id : "";
      const creates = [];
      for (const date of dates) for (const itemId of itemIds) {
        creates.push({ id: doc(collection(db, "reservations")).id, data: { ...base, date, itemId, groupId } });
      }
      await saveTx({ creates });
    }
    closeForm();
  } catch (ex) {
    console.error(ex);
    err(ex.conflict ? ex.message : "保存できませんでした：" + errMsg(ex));
    $("okBtn").disabled = false;
  }
});

$("deleteBtn").addEventListener("click", async () => {
  const r = form.edit;
  if (!r) return;
  const all = $("groupDel").checked ? [r, ...form.groupOthers] : [r];
  const msg = all.length > 1 ? `${all.length}件の予約を削除します。よろしいですか？` : "この予約を削除します。よろしいですか？";
  if (!confirm(msg)) return;
  try {
    await saveTx({ deletes: all.map((x) => ({ id: x.id, data: x })) });
    closeForm();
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

async function saveTx({ creates = [], update = null, deletes = [] }) {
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
    if (update) {
      const cur = await tx.get(doc(db, "reservations", update.id));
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
    for (const c of creates) tx.set(doc(db, "reservations", c.id), { ...c.data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    if (update) tx.update(doc(db, "reservations", update.id), { ...update.data, updatedAt: serverTimestamp() });
    for (const d of deletes) tx.delete(doc(db, "reservations", d.id));
  });
}
