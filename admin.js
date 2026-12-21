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
  esc, errMsg, normalizeSettings, ORG_RENAME, DEFAULT_SETTINGS, DEFAULT_ITEMS, OPTIONAL_FIELDS, TYPES, TYPE_LABEL, ADMIN_ID, USER_ACCOUNTS, ID_DOMAIN, makeSortable,
} from "./common.js?v=20261221m";

const adminApp = initializeApp(firebaseConfig, "admin");
const auth = initializeAuth(adminApp, { persistence: inMemoryPersistence });
const db = getFirestore(adminApp);
const ADMIN_EMAIL = ADMIN_ID + ID_DOMAIN;

const $ = (id) => document.getElementById(id);
const flash = (id, text) => { $(id).textContent = text; setTimeout(() => { if ($(id).textContent === text) $(id).textContent = ""; }, 4000); };

let settings = normalizeSettings(null);
let items = [];
let itemTab = "room";
let orgsDraft = [];
let unsubs = [];
let itemsShown = false;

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
  goToTop();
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
  try { await migrateTypesOnce(); } catch (err) { console.warn(err); }
  try { await renameOrgsOnce(); } catch (err) { console.warn(err); }
  try { await linkAccountsOnce(); } catch (err) { console.warn(err); }
  try { await addIndustryOnce(); } catch (err) { console.warn(err); }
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
      if (!itemsShown || !itemsDirty()) resetItems();
      itemsShown = true;
    }),
  );
  startHistory();
}

// ---------------- 左の目次 ----------------
// 「すべて」：全部を縦に並べて表示／それ以外：押した項目だけを表示
const cards = [...document.querySelectorAll(".card[data-nav]")];
const curSection = () => sessionStorage.getItem("yoyaku.adminSec") || "all";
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
  confirmLeave(hidden).then((ok) => {
    if (!ok || name === curSection()) return;
    showSection(name);
    pushSection(name);
  });
});
showSection(curSection());

// ---------------- スマホの「戻る」ボタン ----------------
// 目次で項目を移動するたびに履歴を積み、戻るボタンで前の項目に戻ります。
// 最初の項目で戻ると、予約表へ戻ります（保存していない変更があれば確認画面）。
// 履歴の state：{ adminBase: true, depth: 0 }（管理画面の入口）／{ sec: 項目名, depth: 何個目か }
function pushSection(name) {
  const depth = (history.state?.depth ?? 0) + 1;
  history.pushState({ sec: name, depth }, "");
}
function startHistory() {
  if (history.state?.sec) { history.replaceState({ ...history.state, sec: curSection() }, ""); return; } // 再読み込みしたとき
  history.replaceState({ adminBase: true, depth: 0 }, "");
  pushSection(curSection());
}
// 予約表へ移動する。予約表から来たときは履歴を戻る（予約表で戻ると、管理画面に戻らずアプリを抜けられる）
function goToTop() {
  let fromTop = false;
  try { fromTop = !!document.referrer && new URL(document.referrer).origin === location.origin && !/admin\.html/.test(document.referrer); } catch {}
  const depth = history.state?.depth;
  if (fromTop && depth != null) {
    history.go(-(depth + 1));
    setTimeout(() => location.replace("index.html"), 1500); // 戻れなかったとき
  } else {
    location.href = "index.html";
  }
}
let popBusy = false;
window.addEventListener("popstate", async (e) => {
  if ($("mainView").classList.contains("hidden") || leaving) return;
  const cur = curSection();
  // 確認画面が出ているときに戻った：キャンセル扱い
  if (!$("unsavedModal").classList.contains("hidden")) {
    const busy = popBusy; // 戻るボタンで出た確認画面なら、その処理が元に戻す
    $("unsavedCancelBtn").click();
    if (!busy) pushSection(cur);
    return;
  }
  if (popBusy) return;
  popBusy = true;
  try {
    const st = e.state || {};
    if (st.sec) {
      const hidden = dirtySections().filter((x) => st.sec !== "all" && x.nav !== st.sec);
      if (await confirmLeave(hidden)) showSection(st.sec);
      else pushSection(cur);
    } else {
      // 管理画面の入口まで戻った：予約表へ
      if (await confirmLeave(dirtySections())) {
        leaving = true;
        await waitPending();
        history.back();
        setTimeout(() => { if (location.pathname.endsWith("admin.html")) location.replace("index.html"); }, 1500);
      } else {
        pushSection(cur);
      }
    }
  } finally {
    popBusy = false;
  }
});

// ---------------- アイテム ----------------
$("itemTabs").addEventListener("click", (e) => {
  const t = e.target.closest("button")?.dataset.type;
  if (!t) return;
  itemTab = t;
  document.querySelectorAll("#itemTabs .btn").forEach((b) => b.classList.toggle("on", b.dataset.type === t));
  $("newItemType").value = t;
  renderItems();
});

// アイテムは「下書き」(itemsDraft) を画面で編集し、「アイテムの設定を保存」で確定する
let itemsDraft = [];
let newSeq = 0;
const itemKey = (list) => JSON.stringify(list.map((i) => [i.id, String(i.name).trim(), i.type || "room", !!i.adminOnly]));
function itemsDirty() { return itemKey(itemsDraft) !== itemKey(items); }
function resetItems() {
  itemsDraft = items.map((i) => ({ id: i.id, name: i.name, type: i.type || "room", adminOnly: !!i.adminOnly }));
  renderItems();
}

function tabItems() {
  return itemsDraft.filter((i) => i.type === itemTab);
}

function renderItems() {
  if ($("itemRows").isDragging?.()) return;
  const list = tabItems();
  if (!list.length) {
    $("itemRows").innerHTML = `<tr><td colspan="5" style="text-align:center;color:#777;padding:14px">まだ登録されていません。下の欄から追加してください。</td></tr>`;
    return;
  }
  $("itemRows").innerHTML = list.map((it) => `
    <tr data-id="${esc(it.id)}">
      <td class="drag-cell"><span class="drag-handle" title="つかんで上下にドラッグすると、順番を変更できます">☰</span></td>
      <td><input type="text" data-field="name" value="${esc(it.name)}"></td>
      <td><select data-field="type">
        ${TYPES.map((t) => `<option value="${t}"${it.type === t ? " selected" : ""}>${TYPE_LABEL[t]}</option>`).join("")}
      </select></td>
      <td class="center"><label class="admin-only-check" title="チェックすると、管理者のIDでログインした人だけが予約・変更・削除できます"><input type="checkbox" data-field="adminOnly"${it.adminOnly ? " checked" : ""}> 管理者のみ</label></td>
      <td><button class="btn small danger" data-act="del">削除</button></td>
    </tr>`).join("");
}

const draftItem = (id) => itemsDraft.find((i) => i.id === id);
$("itemRows").addEventListener("input", (e) => {
  const tr = e.target.closest("tr");
  if (tr && e.target.dataset.field === "name") draftItem(tr.dataset.id).name = e.target.value;
});
$("itemRows").addEventListener("change", (e) => {
  const tr = e.target.closest("tr");
  if (tr && e.target.dataset.field === "adminOnly") { draftItem(tr.dataset.id).adminOnly = e.target.checked; return; }
  if (!tr || e.target.dataset.field !== "type") return;
  // 種別を変えたアイテムは、移った先の一覧のいちばん下へ
  const it = draftItem(tr.dataset.id);
  itemsDraft.splice(itemsDraft.indexOf(it), 1);
  it.type = e.target.value;
  itemsDraft.push(it);
  renderItems();
});

$("itemRows").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn || btn.dataset.act !== "del") return;
  const it = draftItem(btn.closest("tr").dataset.id);
  $("itemErr").textContent = "";
  try {
    let count = 0;
    if (!it.id.startsWith("new-")) count = (await getDocs(query(collection(db, "reservations"), where("itemId", "==", it.id)))).size;
    const msg = `「${it.name}」を一覧から外しますか？\n（「アイテムの設定を保存」を押すと確定します）`
      + (count ? `\n\nこのアイテムには予約が ${count} 件あります。削除すると、これらの予約は予約表に表示されなくなります。` : "");
    if (!confirm(msg)) return;
    itemsDraft.splice(itemsDraft.indexOf(it), 1);
    renderItems();
  } catch (err) { $("itemErr").textContent = errMsg(err); }
});

// ドラッグ＆ドロップで並べ替え（「アイテムの設定を保存」で確定）
makeSortable($("itemRows"), (rows) => {
  const moved = rows.map((r) => draftItem(r.dataset.id));
  let k = 0;
  itemsDraft = itemsDraft.map((i) => (i.type === itemTab ? moved[k++] : i));
  renderItems();
});

// 入力欄のアイテムを一覧に加える（保存はまだ）
function addItemToDraft() {
  const name = $("newItemName").value.trim();
  const type = $("newItemType").value;
  if (!name) return "アイテム名を入力してください。";
  itemsDraft.push({ id: "new-" + ++newSeq, name, type });
  $("newItemName").value = "";
  if (type !== itemTab) $("itemTabs").querySelector(`[data-type=${type}]`).click();
  else renderItems();
  return "";
}
$("addItemForm").addEventListener("submit", (e) => {
  e.preventDefault();
  $("itemErr").textContent = addItemToDraft();
});

// アイテムの設定を保存。成功なら ""、失敗ならエラー文を返す
async function saveItems() {
  if ($("newItemName").value.trim()) addItemToDraft();
  if (itemsDraft.some((i) => !String(i.name).trim())) return fail("itemMsg", "アイテム名が空の行があります。名前を入力してください。");
  try {
    const batch = writeBatch(db);
    const keep = new Set(itemsDraft.map((i) => i.id));
    items.forEach((i) => { if (!keep.has(i.id)) batch.delete(doc(db, "items", i.id)); });
    const adminOnlyItems = [];
    itemsDraft.forEach((i, n) => {
      const data = { name: String(i.name).trim(), type: i.type, order: (n + 1) * 10, adminOnly: !!i.adminOnly };
      const ref = i.id.startsWith("new-") ? doc(collection(db, "items")) : doc(db, "items", i.id);
      if (i.adminOnly) adminOnlyItems.push(ref.id);
      if (i.id.startsWith("new-")) batch.set(ref, data);
      else batch.update(ref, data);
    });
    // 「管理者のみ」のアイテムの一覧（Firebase のルールで、利用者IDの予約を止めるのに使います）
    batch.set(doc(db, "settings", "main"), { adminOnlyItems }, { merge: true });
    await track(batch.commit());
    resetItems();
    flash("itemMsg", "保存しました。");
    return "";
  } catch (err) { return fail("itemMsg", "保存できませんでした：" + errMsg(err)); }
}
$("saveItemsBtn").addEventListener("click", () => saveItems());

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

// 分類を「相談室・ジェトロ」から「相談室・備品・その他」に変えたときの、一度だけの振り分け（12/21）。
// 以前「ジェトロ」だったアイテムのうち、初期一覧で相談室・その他にしたものを移す。
// それ以外はそのまま（相談室はそのまま、ジェトロ→備品）。済んだかは settings.typesV2 で判断。
let typesMigrating = false;
async function migrateTypesOnce() {
  if (typesMigrating) return; // ログイン処理が2回続けて走ったときに、2回行わない
  typesMigrating = true;
  const sref = doc(db, "settings", "main");
  const snap = await getDoc(sref);
  if (snap.exists() && snap.data().typesV2) return;
  const want = new Map(DEFAULT_ITEMS.map((d) => [d.name, d.type]));
  const cur = await getDocs(collection(db, "items"));
  const batch = writeBatch(db);
  let moved = 0;
  cur.docs.forEach((d) => {
    const it = d.data();
    const t = want.get(it.name);
    if (it.type === "equip" && t && t !== "equip") { batch.update(d.ref, { type: t }); moved++; }
  });
  batch.set(sref, { typesV2: true }, { merge: true });
  await batch.commit();
  if (moved) $("initMsg").textContent = `アイテムの分類を「相談室・備品・その他」に振り分けました（${moved}件）。違っていれば「アイテム」の種別で直してください。`;
}

// 団体名を「県→愛知県」「あいち機構→あいち産業振興機構」に一度だけ変える（色はそのまま）。済んだかは settings.orgsV2 で判断。
async function renameOrgsOnce() {
  const sref = doc(db, "settings", "main");
  const snap = await getDoc(sref);
  const d = snap.exists() ? snap.data() : {};
  if (d.orgsV2) return;
  const patch = { orgsV2: true };
  if (Array.isArray(d.orgs)) patch.orgs = d.orgs.map((o) => ({ ...o, name: ORG_RENAME[o.name] || o.name }));
  await setDoc(sref, patch, { merge: true });
}

// 団体と予約表のID（aichiken・kikou・jetro）を一度だけ結び付ける（団体名で判断）。済んだかは settings.accountsV2 で判断。
// （最初の案の ken は aichiken に読み替え）
async function linkAccountsOnce() {
  const sref = doc(db, "settings", "main");
  const snap = await getDoc(sref);
  const d = snap.exists() ? snap.data() : {};
  if (d.accountsV2) return;
  const patch = { accountsV2: true };
  if (Array.isArray(d.orgs)) {
    patch.orgs = d.orgs.map((o) => ({ ...o, account: (o.account === "ken" ? "aichiken" : o.account) || USER_ACCOUNTS.find((a) => a.org === o.name)?.id || "" }));
  }
  await setDoc(sref, patch, { merge: true });
}

// 業種（大分類）に「官公庁」を一度だけ足す（12/21）。消した後に戻らないよう、済んだかは settings.industriesV2 で判断。
async function addIndustryOnce() {
  const sref = doc(db, "settings", "main");
  const snap = await getDoc(sref);
  const d = snap.exists() ? snap.data() : {};
  if (d.industriesV2) return;
  const patch = { industriesV2: true };
  if (Array.isArray(d.industries) && !d.industries.includes("官公庁")) patch.industries = [...d.industries, "官公庁"];
  await setDoc(sref, patch, { merge: true });
}

// ---------------- 設定の表示 ----------------
// 設定が保存されるたびに呼ばれる。まだ保存していない項目は、入力中の内容を残す。
let settingsShown = false;
function showSettings() {
  const first = !settingsShown;
  settingsShown = true;
  if (first || !orgsDirty()) resetOrgs();
  fillUserIds();
  if (first || !choicesDirty()) resetChoices();
  if (first || !reqDirty()) resetReq();
  if (first || !viewDirty()) resetView();
}
function resetOrgs() {
  orgsDraft = settings.orgs.map((o) => ({ ...o }));
  renderOrgs();
}
function resetChoices() {
  choiceDraft = { industries: [...settings.industries], topics: [...settings.topics], purposes: settings.purposes.map((p) => ({ ...p })) };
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
      <td><select data-field="account">
        <option value="">（なし）</option>
        ${USER_ACCOUNTS.map((a) => `<option value="${a.id}"${o.account === a.id ? " selected" : ""}>${a.id}</option>`).join("")}
      </select></td>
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
// ドラッグ＆ドロップで並べ替え（「団体の設定を保存」で確定）
makeSortable($("orgRows"), (rows) => {
  orgsDraft = rows.map((r) => orgsDraft[Number(r.dataset.i)]);
  renderOrgs();
});
$("addOrgBtn").addEventListener("click", () => { orgsDraft.push({ name: "", color: "#88aaff", account: "" }); renderOrgs(); });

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

const cleanOrgs = (list) => list.map((o) => ({ name: String(o.name).trim(), color: String(o.color).toLowerCase(), account: String(o.account || "") })).filter((o) => o.name);
function saveOrgs(okText) {
  const orgs = cleanOrgs(orgsDraft);
  if (!orgs.length) return Promise.resolve(fail("orgMsg", "団体を1つ以上登録してください。"));
  if (new Set(orgs.map((o) => o.name)).size !== orgs.length) return Promise.resolve(fail("orgMsg", "同じ団体名が重複しています。"));
  const accs = orgs.map((o) => o.account).filter(Boolean);
  if (new Set(accs).size !== accs.length) return Promise.resolve(fail("orgMsg", "同じ「予約表のID」が2つの団体に設定されています。1つのIDは1つの団体にだけ設定してください。"));
  return saveSettings({ orgs }, "orgMsg", okText);
}
$("saveOrgBtn").addEventListener("click", () => saveOrgs());

// 業種・相談事項（並べ替えはドラッグ＆ドロップ）
// 利用目的は { name, detail }（detail：業種・相談事項・対象国も必須にするか）
let choiceDraft = { industries: [], topics: [], purposes: [] };
const CHOICE_BODY = { industries: "industryRows", topics: "topicRows", purposes: "purposeRows" };
function renderChoices() {
  for (const [key, id] of Object.entries(CHOICE_BODY)) {
    if ($(id).isDragging?.()) continue;
    $(id).innerHTML = choiceDraft[key].map((v, i) => `
      <tr data-i="${i}">
        <td class="drag-cell" style="width:44px"><span class="drag-handle" title="つかんで上下にドラッグすると、順番を変更できます">☰</span></td>
        <td><input type="text" data-field="name" value="${esc(key === "purposes" ? v.name : v)}"></td>
        ${key === "purposes" ? `<td style="width:240px;white-space:nowrap"><label title="チェックすると、この利用目的を選んだときは業種・相談事項・対象国を表示し、必須にします"><input type="checkbox" data-field="detail"${v.detail ? " checked" : ""}> 業種・相談事項・対象国を聞く</label></td>` : ""}
        <td style="width:60px"><button class="btn small danger" type="button" data-del="1">削除</button></td>
      </tr>`).join("");
  }
}
const cleanList = (a) => [...new Set(a.map((s) => String(s).trim()).filter(Boolean))];
const cleanPurposes = (a) => {
  const seen = new Set();
  return a.map((p) => ({ name: String(p.name).trim(), detail: !!p.detail })).filter((p) => p.name && !seen.has(p.name) && seen.add(p.name));
};
function saveChoices(okText) {
  const purposes = cleanPurposes(choiceDraft.purposes);
  if (!purposes.length) return Promise.resolve(fail("choicesMsg", "利用目的を1つ以上登録してください。"));
  return saveSettings({ industries: cleanList(choiceDraft.industries), topics: cleanList(choiceDraft.topics), purposes }, "choicesMsg", okText);
}
for (const [key, id] of Object.entries(CHOICE_BODY)) {
  $(id).addEventListener("input", (e) => {
    const i = Number(e.target.closest("tr").dataset.i);
    if (key !== "purposes") choiceDraft[key][i] = e.target.value;
    else if (e.target.dataset.field === "detail") choiceDraft.purposes[i].detail = e.target.checked;
    else choiceDraft.purposes[i].name = e.target.value;
  });
  $(id).addEventListener("click", (e) => {
    if (!e.target.closest("[data-del]")) return;
    choiceDraft[key].splice(Number(e.target.closest("tr").dataset.i), 1);
    renderChoices();
  });
  makeSortable($(id), (rows) => {
    choiceDraft[key] = rows.map((r) => choiceDraft[key][Number(r.dataset.i)]);
    renderChoices();
  });
}
document.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => {
  choiceDraft[b.dataset.add].push(b.dataset.add === "purposes" ? { name: "", detail: false } : "");
  renderChoices();
  $(CHOICE_BODY[b.dataset.add]).querySelector("tr:last-child input[type=text]")?.focus();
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
const saveReq = () => saveSettings({ required: reqInput() }, "reqMsg");
$("saveReqBtn").addEventListener("click", () => saveReq());

// ---------------- 保存忘れの確認 ----------------
// 「〜を保存」ボタンを押すまで確定しない項目に、変更が残っていないかを調べる。
function orgsDirty() { return JSON.stringify(cleanOrgs(orgsDraft)) !== JSON.stringify(cleanOrgs(settings.orgs)); }
function choicesDirty() {
  return JSON.stringify([cleanList(choiceDraft.industries), cleanList(choiceDraft.topics), cleanPurposes(choiceDraft.purposes)])
    !== JSON.stringify([cleanList(settings.industries), cleanList(settings.topics), cleanPurposes(settings.purposes)]);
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
  { nav: "アイテム", label: "アイテム",
    dirty: () => itemsDirty() || $("newItemName").value.trim() !== "", save: saveItems, reset: () => { $("newItemName").value = ""; resetItems(); } },
  { nav: "色（団体）", label: "色（団体）", dirty: orgsDirty, save: () => saveOrgs(), reset: resetOrgs },
  { nav: "選択肢", label: "業種・相談事項・利用目的の選択肢", dirty: choicesDirty, save: () => saveChoices(), reset: resetChoices },
  { nav: "必須項目", label: "必須項目", dirty: reqDirty, save: saveReq, reset: resetReq },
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
  goToTop();
});

// タブを閉じる・再読み込みするとき（ブラウザの確認画面が出ます）
window.addEventListener("beforeunload", (e) => {
  if (leaving) return;
  if (dirtySections().length || pending.size) { e.preventDefault(); e.returnValue = ""; }
});

// ---------------- パスワード変更 ----------------
// 利用者用：変更するIDの選択肢（団体名も表示）
function fillUserIds() {
  const cur = $("uId").value;
  $("uId").innerHTML = USER_ACCOUNTS.map((a) => {
    const org = settings.orgs.find((o) => o.account === a.id)?.name || a.org;
    return `<option value="${a.id}">${a.id}（${esc(org)}）</option>`;
  }).join("");
  if (cur) $("uId").value = cur;
}
fillUserIds();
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
    const id = $("uId").value;
    const cred = await signInWithEmailAndPassword(tmpAuth, id + ID_DOMAIN, cur);
    await updatePassword(cred.user, n1);
    await signOut(tmpAuth);
    ["uCur", "uNew", "uNew2"].forEach((x) => ($(x).value = ""));
    $("uMsg").textContent = `ID「${id}」のパスワードを変更しました。次回から新しいパスワードでログインしてください（ほかのIDのパスワードは変わっていません）。`;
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
