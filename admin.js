// =============================================================
//  管理画面
//  予約表のログインとは別に、管理者パスワードでログインします。
//  （このページを閉じるとログアウトされます）
// =============================================================
import {
  firebaseConfig, initializeApp, initializeAuth, inMemoryPersistence,
  signInWithEmailAndPassword, signOut, updatePassword, reauthenticateWithCredential, EmailAuthProvider,
  getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  onSnapshot, query, where, writeBatch,
  esc, errMsg, normalizeSettings, DEFAULT_SETTINGS, DEFAULT_ITEMS, OPTIONAL_FIELDS, ALWAYS_REQUIRED, ADMIN_ID, USER_ID, ID_DOMAIN, makeSortable,
} from "./common.js";

const adminApp = initializeApp(firebaseConfig, "admin");
const auth = initializeAuth(adminApp, { persistence: inMemoryPersistence });
const db = getFirestore(adminApp);
const ADMIN_EMAIL = ADMIN_ID + ID_DOMAIN;
const USER_EMAIL = USER_ID + ID_DOMAIN;

const $ = (id) => document.getElementById(id);
const flash = (id, text) => { $(id).textContent = text; setTimeout(() => { if ($(id).textContent === text) $(id).textContent = ""; }, 4000); };

let settings = normalizeSettings(null);
let items = [];
let itemTab = "room";
let orgsDraft = [];
let unsubs = [];

// ---------------- ログイン ----------------
$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginErr").textContent = "";
  try {
    await signInWithEmailAndPassword(auth, ADMIN_EMAIL, $("adminPw").value);
    $("adminPw").value = "";
    await start();
  } catch (err) {
    $("loginErr").textContent = errMsg(err).replace("IDまたは", "");
  }
});

$("logoutBtn").addEventListener("click", async () => {
  unsubs.forEach((f) => f());
  unsubs = [];
  await signOut(auth);
  location.href = "index.html";
});

async function start() {
  $("loginView").classList.add("hidden");
  $("mainView").classList.remove("hidden");
  $("logoutBtn").classList.remove("hidden");

  // 初めて使うとき：設定の初期値を作る
  const sref = doc(db, "settings", "main");
  const snap = await getDoc(sref);
  if (!snap.exists()) {
    await setDoc(sref, DEFAULT_SETTINGS);
    $("initMsg").textContent = "初期設定（団体の色・業種・相談事項）を登録しました。続いて、アイテムを確認してください。";
  }

  try { await seedItemsOnce(); } catch (err) { console.warn(err); }
  // 以前の初期タイトルのままなら、新しい名前に変える
  try {
    const t = (await getDoc(sref)).data()?.title;
    if (!t || t === "あいち国際ビジネス支援センター 予約表" || t === "あいち国際ビジネス支援センター相談室・設備予約表") await setDoc(sref, { title: DEFAULT_SETTINGS.title }, { merge: true });
  } catch (err) { console.warn(err); }

  unsubs.push(
    onSnapshot(sref, (s) => {
      settings = normalizeSettings(s.exists() ? s.data() : null);
      showSettings();
    }),
    onSnapshot(collection(db, "items"), (s) => {
      items = s.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(String(b.name), "ja"));
      renderItems();
    }),
  );
}

// ---------------- 左の目次 ----------------
// 「すべて」：全部を縦に並べて表示／それ以外：押した項目だけを表示
const cards = [...document.querySelectorAll(".card[data-nav]")];
function showSection(name) {
  sessionStorage.setItem("yoyaku.adminSec", name);
  cards.forEach((c) => c.classList.toggle("hidden", name !== "all" && c.dataset.nav !== name));
  $("adminNav").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.sec === name));
  window.scrollTo(0, 0);
}
$("adminNav").innerHTML = `<button type="button" data-sec="all">すべて</button>`
  + cards.map((c) => `<button type="button" data-sec="${esc(c.dataset.nav)}">${esc(c.dataset.nav)}</button>`).join("");
$("adminNav").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-sec]");
  if (b) showSection(b.dataset.sec);
});
showSection(sessionStorage.getItem("yoyaku.adminSec") || "all");

// ---------------- アイテム ----------------
$("itemTabs").addEventListener("click", (e) => {
  const t = e.target.closest("button")?.dataset.type;
  if (!t) return;
  itemTab = t;
  document.querySelectorAll("#itemTabs .btn").forEach((b) => b.classList.toggle("on", b.dataset.type === t));
  $("newItemType").value = t;
  renderItems();
});

function tabItems() {
  return items.filter((i) => (i.type || "room") === itemTab);
}

function renderItems() {
  if ($("itemRows").isDragging?.()) return;
  const list = tabItems();
  if (!list.length) {
    $("itemRows").innerHTML = `<tr><td colspan="4" style="text-align:center;color:#777;padding:14px">まだ登録されていません。下の欄から追加してください。</td></tr>`;
    return;
  }
  $("itemRows").innerHTML = list.map((it, i) => `
    <tr data-id="${esc(it.id)}">
      <td class="drag-cell"><span class="drag-handle" title="つかんで上下にドラッグすると、順番を変更できます">☰</span></td>
      <td><input type="text" data-field="name" value="${esc(it.name)}"></td>
      <td><select data-field="type">
        <option value="room"${(it.type || "room") === "room" ? " selected" : ""}>相談室</option>
        <option value="equip"${it.type === "equip" ? " selected" : ""}>ジェトロ</option>
      </select></td>
      <td><button class="btn small danger" data-act="del">削除</button></td>
    </tr>`).join("");
}

$("itemRows").addEventListener("change", async (e) => {
  const tr = e.target.closest("tr");
  const field = e.target.dataset.field;
  if (!tr || !field) return;
  let value = e.target.value.trim();
  if (field === "name" && !value) { $("itemErr").textContent = "アイテム名を入力してください。"; renderItems(); return; }
  $("itemErr").textContent = "";
  try {
    const data = { [field]: value };
    if (field === "type") data.order = nextOrder(value);
    await updateDoc(doc(db, "items", tr.dataset.id), data);
  } catch (err) { $("itemErr").textContent = errMsg(err); }
});

$("itemRows").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const id = btn.closest("tr").dataset.id;
  const list = tabItems();
  const it = list.find((i) => i.id === id);
  $("itemErr").textContent = "";
  try {
    if (btn.dataset.act === "del") {
      const snap = await getDocs(query(collection(db, "reservations"), where("itemId", "==", id)));
      const msg = `「${it.name}」を削除しますか？` + (snap.size ? `\n\nこのアイテムには予約が ${snap.size} 件あります。削除すると、これらの予約は予約表に表示されなくなります。` : "");
      if (!confirm(msg)) return;
      await deleteDoc(doc(db, "items", id));
    }
  } catch (err) { $("itemErr").textContent = errMsg(err); }
});

// ドラッグ＆ドロップで並べ替え → すぐ保存
makeSortable($("itemRows"), async (rows) => {
  const ids = rows.map((r) => r.dataset.id);
  ids.forEach((id, i) => { const it = items.find((x) => x.id === id); if (it) it.order = (i + 1) * 10; });
  items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  $("itemErr").textContent = "";
  try {
    const batch = writeBatch(db);
    ids.forEach((id, i) => batch.update(doc(db, "items", id), { order: (i + 1) * 10 }));
    await batch.commit();
  } catch (err) { $("itemErr").textContent = "順番を保存できませんでした：" + errMsg(err); }
});

function nextOrder(type) {
  const list = items.filter((i) => (i.type || "room") === type);
  return list.length ? Math.max(...list.map((i) => i.order ?? 0)) + 10 : 10;
}

$("addItemForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("newItemName").value.trim();
  const type = $("newItemType").value;
  if (!name) { $("itemErr").textContent = "アイテム名を入力してください。"; return; }
  $("itemErr").textContent = "";
  try {
    await addDoc(collection(db, "items"), { name, type, order: nextOrder(type) });
    $("newItemName").value = "";
    if (type !== itemTab) $("itemTabs").querySelector(`[data-type=${type}]`).click();
  } catch (err) { $("itemErr").textContent = errMsg(err); }
});

// 初期アイテム（りざぶ郎と同じ一覧）を一度だけ追加する。
// すでに同じ名前のアイテムがあれば追加しない。追加済みかは settings.itemsSeeded で判断。
async function seedItemsOnce() {
  const sref = doc(db, "settings", "main");
  const snap = await getDoc(sref);
  if (snap.exists() && snap.data().itemsSeeded) return;
  const cur = await getDocs(collection(db, "items"));
  const names = new Set(cur.docs.map((d) => d.data().name));
  let order = Math.max(0, ...cur.docs.map((d) => d.data().order ?? 0));
  const batch = writeBatch(db);
  let added = 0;
  for (const d of DEFAULT_ITEMS) {
    if (names.has(d.name)) continue;
    order += 10;
    batch.set(doc(collection(db, "items")), { name: d.name, type: d.type, order });
    added++;
  }
  batch.set(sref, { itemsSeeded: true }, { merge: true });
  await batch.commit();
  if (added) $("initMsg").textContent = `りざぶ郎と同じアイテムを ${added} 件登録しました。`;
}

// ---------------- 設定の表示 ----------------
function showSettings() {
  orgsDraft = settings.orgs.map((o) => ({ ...o }));
  renderOrgs();
  choiceDraft = { industries: [...settings.industries], topics: [...settings.topics] };
  renderChoices();
  $("sTitle").value = settings.title;
  $("reqBoxes").innerHTML = ALWAYS_REQUIRED.map(([, label]) =>
    `<label style="min-width:0;margin-right:14px;color:#777" title="予約に欠かせないため、外せません"><input type="checkbox" checked disabled> ${label}</label>`).join("")
    + OPTIONAL_FIELDS.map(([k, label]) =>
    `<label style="min-width:0;margin-right:14px"><input type="checkbox" data-k="${k}"${settings.required[k] ? " checked" : ""}> ${label}</label>`).join("");
  const opts = (sel) => [...Array(25)].map((_, h) => `<option value="${h}"${h === sel ? " selected" : ""}>${h}</option>`).join("");
  $("sStart").innerHTML = opts(settings.startHour);
  $("sEnd").innerHTML = opts(settings.endHour);
}

function renderOrgs() {
  if ($("orgRows").isDragging?.()) return;
  $("orgRows").innerHTML = orgsDraft.map((o, i) => `
    <tr data-i="${i}">
      <td class="drag-cell"><span class="drag-handle" title="つかんで上下にドラッグすると、順番を変更できます">☰</span></td>
      <td><input type="text" data-field="name" value="${esc(o.name)}"></td>
      <td><input type="color" data-field="color" value="${esc(o.color)}"></td>
      <td><button class="btn small danger" data-act="del">削除</button></td>
    </tr>`).join("");
}
$("orgRows").addEventListener("input", (e) => {
  const i = Number(e.target.closest("tr")?.dataset.i);
  const f = e.target.dataset.field;
  if (f) orgsDraft[i][f] = e.target.value;
});
$("orgRows").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const i = Number(btn.closest("tr").dataset.i);
  if (btn.dataset.act === "del") {
    if (orgsDraft[i].name && !confirm(`「${orgsDraft[i].name}」を一覧から外しますか？\n（「団体の設定を保存」を押すと確定します）`)) return;
    orgsDraft.splice(i, 1);
  }
  renderOrgs();
});
// ドラッグ＆ドロップで並べ替え → すぐ保存
makeSortable($("orgRows"), (rows) => {
  orgsDraft = rows.map((r) => orgsDraft[Number(r.dataset.i)]);
  renderOrgs();
  saveOrgs("順番を保存しました。");
});
$("addOrgBtn").addEventListener("click", () => { orgsDraft.push({ name: "", color: "#88aaff" }); renderOrgs(); });

async function saveSettings(patch, msgId, okText = "保存しました。") {
  try {
    await setDoc(doc(db, "settings", "main"), patch, { merge: true });
    flash(msgId, okText);
  } catch (err) { flash(msgId, "保存できませんでした：" + errMsg(err)); }
}

function saveOrgs(okText) {
  const orgs = orgsDraft.map((o) => ({ name: o.name.trim(), color: o.color })).filter((o) => o.name);
  if (!orgs.length) { flash("orgMsg", "団体を1つ以上登録してください。"); return; }
  if (new Set(orgs.map((o) => o.name)).size !== orgs.length) { flash("orgMsg", "同じ団体名が重複しています。"); return; }
  saveSettings({ orgs }, "orgMsg", okText);
}
$("saveOrgBtn").addEventListener("click", () => saveOrgs());

// 業種・相談事項（並べ替えはドラッグ＆ドロップ）
let choiceDraft = { industries: [], topics: [] };
const CHOICE_BODY = { industries: "industryRows", topics: "topicRows" };
function renderChoices() {
  for (const [key, id] of Object.entries(CHOICE_BODY)) {
    if ($(id).isDragging?.()) continue;
    $(id).innerHTML = choiceDraft[key].map((v, i) => `
      <tr data-i="${i}">
        <td class="drag-cell" style="width:44px"><span class="drag-handle" title="つかんで上下にドラッグすると、順番を変更できます">☰</span></td>
        <td><input type="text" value="${esc(v)}"></td>
        <td style="width:60px"><button class="btn small danger" type="button" data-del="1">削除</button></td>
      </tr>`).join("");
  }
}
function saveChoices(okText) {
  const clean = (a) => [...new Set(a.map((s) => s.trim()).filter(Boolean))];
  saveSettings({ industries: clean(choiceDraft.industries), topics: clean(choiceDraft.topics) }, "choicesMsg", okText);
}
for (const [key, id] of Object.entries(CHOICE_BODY)) {
  $(id).addEventListener("input", (e) => { choiceDraft[key][Number(e.target.closest("tr").dataset.i)] = e.target.value; });
  $(id).addEventListener("click", (e) => {
    if (!e.target.closest("[data-del]")) return;
    choiceDraft[key].splice(Number(e.target.closest("tr").dataset.i), 1);
    renderChoices();
  });
  makeSortable($(id), (rows) => {
    choiceDraft[key] = rows.map((r) => choiceDraft[key][Number(r.dataset.i)]);
    renderChoices();
    saveChoices("順番を保存しました。");
  });
}
document.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => {
  choiceDraft[b.dataset.add].push("");
  renderChoices();
  $(CHOICE_BODY[b.dataset.add]).querySelector("tr:last-child input")?.focus();
}));
$("saveChoicesBtn").addEventListener("click", () => saveChoices());

$("saveViewBtn").addEventListener("click", () => {
  const startHour = Number($("sStart").value), endHour = Number($("sEnd").value);
  if (startHour >= endHour) { flash("viewMsg", "終了時刻は、開始時刻より後にしてください。"); return; }
  saveSettings({ title: $("sTitle").value.trim() || DEFAULT_SETTINGS.title, startHour, endHour }, "viewMsg");
});

$("saveReqBtn").addEventListener("click", () => {
  const required = {};
  $("reqBoxes").querySelectorAll("input[data-k]").forEach((c) => { required[c.dataset.k] = c.checked; });
  saveSettings({ required }, "reqMsg");
});

// ---------------- パスワード変更 ----------------
function checkNewPw(a, b, errId) {
  if (a.length < 6) { $(errId).textContent = "新しいパスワードは6文字以上にしてください。"; return false; }
  if (!/^[\x21-\x7e]+$/.test(a)) { $(errId).textContent = "パスワードは半角の英数字・記号で入力してください。"; return false; }
  if (a !== b) { $(errId).textContent = "確認用のパスワードが一致しません。"; return false; }
  return true;
}

$("userPwBtn").addEventListener("click", async () => {
  $("uErr").textContent = ""; $("uMsg").textContent = "";
  const cur = $("uCur").value, n1 = $("uNew").value, n2 = $("uNew2").value;
  if (!checkNewPw(n1, n2, "uErr")) return;
  // 利用者アカウントで一時的にログインして変更（このページの中だけ）
  const tmpApp = initializeApp(firebaseConfig, "pw-" + Date.now());
  const tmpAuth = initializeAuth(tmpApp, { persistence: inMemoryPersistence });
  try {
    const cred = await signInWithEmailAndPassword(tmpAuth, USER_EMAIL, cur);
    await updatePassword(cred.user, n1);
    await signOut(tmpAuth);
    ["uCur", "uNew", "uNew2"].forEach((id) => ($(id).value = ""));
    $("uMsg").textContent = "利用者用パスワードを変更しました。次回から新しいパスワードでログインしてください。";
  } catch (err) {
    $("uErr").textContent = errMsg(err).replace("IDまたは", "現在の");
  }
});

$("adminPwBtn").addEventListener("click", async () => {
  $("aErr").textContent = ""; $("aMsg").textContent = "";
  const cur = $("aCur").value, n1 = $("aNew").value, n2 = $("aNew2").value;
  if (!checkNewPw(n1, n2, "aErr")) return;
  try {
    await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(ADMIN_EMAIL, cur));
    await updatePassword(auth.currentUser, n1);
    ["aCur", "aNew", "aNew2"].forEach((id) => ($(id).value = ""));
    $("aMsg").textContent = "管理者パスワードを変更しました。";
  } catch (err) {
    $("aErr").textContent = errMsg(err).replace("IDまたは", "現在の");
  }
});

// ---------------- 二重予約チェックの作り直し ----------------
$("rebuildBtn").addEventListener("click", async () => {
  if (!confirm("二重予約チェック用データを作り直します。よろしいですか？\n（予約は削除されません）")) return;
  $("rebuildBtn").disabled = true;
  $("rebuildMsg").textContent = "作り直しています…";
  try {
    const [resSnap, lockSnap] = await Promise.all([getDocs(collection(db, "reservations")), getDocs(collection(db, "locks"))]);
    const locks = {};
    resSnap.forEach((d) => {
      const r = d.data();
      const k = `${r.itemId}_${r.date}`;
      (locks[k] ||= {})[d.id] = [r.start, r.end];
    });
    const ops = [];
    lockSnap.forEach((d) => { if (!locks[d.id]) ops.push((b) => b.delete(d.ref)); });
    Object.entries(locks).forEach(([k, ranges]) => ops.push((b) => b.set(doc(db, "locks", k), { ranges })));
    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      ops.slice(i, i + 400).forEach((op) => op(batch));
      await batch.commit();
    }
    $("rebuildMsg").textContent = `作り直しました（予約 ${resSnap.size} 件）。`;
  } catch (err) {
    $("rebuildMsg").textContent = "作り直せませんでした：" + errMsg(err);
  } finally {
    $("rebuildBtn").disabled = false;
  }
});
