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
  esc, errMsg, normalizeSettings, DEFAULT_SETTINGS, DEFAULT_ITEMS, OPTIONAL_FIELDS, REQUIRED_VERSION, ADMIN_ID, USER_ID, ID_DOMAIN, makeSortable,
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
  if (!(await confirmLeave(dirtySections()))) return;
  leaving = true;
  await waitPending();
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
  if (!b) return;
  const name = b.dataset.sec;
  // 別の項目を選ぶと、保存していない項目が見えなくなるので確認する
  const hidden = dirtySections().filter((x) => name !== "all" && x.nav !== name);
  confirmLeave(hidden).then((ok) => { if (ok) showSection(name); });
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
    await track(updateDoc(doc(db, "items", tr.dataset.id), data));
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
    await track(batch.commit());
  } catch (err) { $("itemErr").textContent = "順番を保存できませんでした：" + errMsg(err); }
});

function nextOrder(type) {
  const list = items.filter((i) => (i.type || "room") === type);
  return list.length ? Math.max(...list.map((i) => i.order ?? 0)) + 10 : 10;
}

// 入力欄のアイテムを追加する。成功なら ""、失敗ならエラー文を返す
async function addItem() {
  const name = $("newItemName").value.trim();
  const type = $("newItemType").value;
  if (!name) return "アイテム名を入力してください。";
  try {
    await track(addDoc(collection(db, "items"), { name, type, order: nextOrder(type) }));
    $("newItemName").value = "";
    if (type !== itemTab) $("itemTabs").querySelector(`[data-type=${type}]`).click();
    return "";
  } catch (err) { return errMsg(err); }
}
$("addItemForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("itemErr").textContent = await addItem();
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
// 設定が保存されるたびに呼ばれる。まだ保存していない項目は、入力中の内容を残す。
let settingsShown = false;
function showSettings() {
  const first = !settingsShown;
  settingsShown = true;
  if (first || !orgsDirty()) resetOrgs();
  if (first || !choicesDirty()) resetChoices();
  if (first || !reqDirty()) resetReq();
  if (first || !viewDirty()) resetView();
}
function resetOrgs() {
  orgsDraft = settings.orgs.map((o) => ({ ...o }));
  renderOrgs();
}
function resetChoices() {
  choiceDraft = { industries: [...settings.industries], topics: [...settings.topics] };
  renderChoices();
}
function resetReq() {
  $("reqBoxes").innerHTML = OPTIONAL_FIELDS.map(([k, label]) =>
    `<label style="min-width:0;margin-right:14px"><input type="checkbox" data-k="${k}"${settings.required[k] ? " checked" : ""}> ${label}</label>`).join("");
}
function resetView() {
  $("sTitle").value = settings.title;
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

// 保存できたら ""、できなかったらエラー文を返す（msgId の欄にも表示する）
async function saveSettings(patch, msgId, okText = "保存しました。") {
  try {
    await track(setDoc(doc(db, "settings", "main"), patch, { merge: true }));
    flash(msgId, okText);
    return "";
  } catch (err) {
    const m = "保存できませんでした：" + errMsg(err);
    flash(msgId, m);
    return m;
  }
}
function fail(msgId, text) { flash(msgId, text); return text; }

const cleanOrgs = (list) => list.map((o) => ({ name: String(o.name).trim(), color: String(o.color).toLowerCase() })).filter((o) => o.name);
function saveOrgs(okText) {
  const orgs = cleanOrgs(orgsDraft);
  if (!orgs.length) return Promise.resolve(fail("orgMsg", "団体を1つ以上登録してください。"));
  if (new Set(orgs.map((o) => o.name)).size !== orgs.length) return Promise.resolve(fail("orgMsg", "同じ団体名が重複しています。"));
  return saveSettings({ orgs }, "orgMsg", okText);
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
const cleanList = (a) => [...new Set(a.map((s) => String(s).trim()).filter(Boolean))];
function saveChoices(okText) {
  return saveSettings({ industries: cleanList(choiceDraft.industries), topics: cleanList(choiceDraft.topics) }, "choicesMsg", okText);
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

const viewInput = () => ({ title: $("sTitle").value.trim() || DEFAULT_SETTINGS.title, startHour: Number($("sStart").value), endHour: Number($("sEnd").value) });
function saveView() {
  const v = viewInput();
  if (v.startHour >= v.endHour) return Promise.resolve(fail("viewMsg", "終了時刻は、開始時刻より後にしてください。"));
  return saveSettings(v, "viewMsg");
}
$("saveViewBtn").addEventListener("click", () => saveView());

const reqInput = () => {
  const required = {};
  $("reqBoxes").querySelectorAll("input[data-k]").forEach((c) => { required[c.dataset.k] = c.checked; });
  return required;
};
const saveReq = () => saveSettings({ required: reqInput(), requiredVersion: REQUIRED_VERSION }, "reqMsg");
$("saveReqBtn").addEventListener("click", () => saveReq());

// ---------------- 保存忘れの確認 ----------------
// 「〜を保存」ボタンを押すまで確定しない項目に、変更が残っていないかを調べる。
// （名前・種別の変更やドラッグでの並べ替えは、その場で保存されるので対象外）
function orgsDirty() { return JSON.stringify(cleanOrgs(orgsDraft)) !== JSON.stringify(cleanOrgs(settings.orgs)); }
function choicesDirty() {
  return JSON.stringify([cleanList(choiceDraft.industries), cleanList(choiceDraft.topics)])
    !== JSON.stringify([cleanList(settings.industries), cleanList(settings.topics)]);
}
function reqDirty() {
  const r = reqInput();
  return Object.keys(r).length > 0 && Object.keys(r).some((k) => r[k] !== !!settings.required[k]);
}
function viewDirty() {
  if (!$("sStart").value) return false;
  const v = viewInput();
  return v.title !== settings.title || v.startHour !== settings.startHour || v.endHour !== settings.endHour;
}
const SECTIONS = [
  { nav: "アイテム", label: "アイテムの追加（入力した名前が、まだ追加されていません）",
    dirty: () => $("newItemName").value.trim() !== "", save: addItem, reset: () => { $("newItemName").value = ""; } },
  { nav: "色（団体）", label: "色（団体）", dirty: orgsDirty, save: () => saveOrgs(), reset: resetOrgs },
  { nav: "業種・相談事項", label: "業種・相談事項の選択肢", dirty: choicesDirty, save: () => saveChoices(), reset: resetChoices },
  { nav: "必須項目", label: "予約フォームの必須項目", dirty: reqDirty, save: saveReq, reset: resetReq },
  { nav: "表示の設定", label: "表示の設定", dirty: viewDirty, save: saveView, reset: resetView },
];
function dirtySections() {
  if ($("mainView").classList.contains("hidden")) return [];
  return SECTIONS.filter((x) => x.dirty());
}

// 書き込み中の保存を覚えておき、ページを離れる前に終わるのを待つ
const pending = new Set();
function track(p) {
  pending.add(p);
  p.finally(() => pending.delete(p)).catch(() => {});
  return p;
}
const waitPending = () => Promise.allSettled([...pending]);

// 未保存の項目があれば確認画面を出す。移動してよければ true を返す
let leaving = false;
function confirmLeave(list) {
  if (!list.length) return Promise.resolve(true);
  $("unsavedList").innerHTML = list.map((x) => `<li>${esc(x.label)}</li>`).join("");
  $("unsavedErr").textContent = "";
  $("unsavedModal").classList.remove("hidden");
  $("unsavedSaveBtn").focus();
  return new Promise((resolve) => {
    const btns = ["unsavedSaveBtn", "unsavedDiscardBtn", "unsavedCancelBtn"].map($);
    const done = (ok) => {
      $("unsavedModal").classList.add("hidden");
      $("unsavedSaveBtn").onclick = $("unsavedDiscardBtn").onclick = $("unsavedCancelBtn").onclick = null;
      btns.forEach((b) => (b.disabled = false));
      resolve(ok);
    };
    $("unsavedSaveBtn").onclick = async () => {
      btns.forEach((b) => (b.disabled = true));
      const errs = [];
      for (const x of list) {
        const e = await x.save();
        if (e) errs.push(`${x.nav}：${e}`);
      }
      btns.forEach((b) => (b.disabled = false));
      if (errs.length) { $("unsavedErr").innerHTML = errs.map(esc).join("<br>"); return; }
      done(true);
    };
    $("unsavedDiscardBtn").onclick = () => { list.forEach((x) => x.reset()); done(true); };
    $("unsavedCancelBtn").onclick = () => done(false);
  });
}

$("backLink").addEventListener("click", async (e) => {
  e.preventDefault();
  if (!(await confirmLeave(dirtySections()))) return;
  leaving = true;
  await waitPending();
  location.href = "index.html";
});

// タブを閉じる・再読み込みするとき（ブラウザの確認画面が出ます）
window.addEventListener("beforeunload", (e) => {
  if (leaving) return;
  if (dirtySections().length || pending.size) { e.preventDefault(); e.returnValue = ""; }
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
