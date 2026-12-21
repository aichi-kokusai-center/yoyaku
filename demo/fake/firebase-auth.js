// デモ版用：ログインのまね（本番のアカウントには一切接続しません）
// ID「aichiken」「kikou」「jetro」（団体ごとの利用者）または「admin」（管理者）なら、パスワードは何でもログインできます。
const KEY = "demo.auth";
const OK = ["jetro@yoyaku.invalid", "aichiken@yoyaku.invalid", "kikou@yoyaku.invalid", "admin@yoyaku.invalid"];
const userOf = (email) => (email ? { email, uid: "demo-" + email.split("@")[0] } : null);

export const browserLocalPersistence = { type: "LOCAL" };
export const browserSessionPersistence = { type: "SESSION" };
export const inMemoryPersistence = { type: "NONE" };

function makeAuth(saved) {
  const auth = { saved, listeners: [], currentUser: null };
  if (saved) {
    const s = sessionStorage.getItem(KEY);
    // 初めて開いたときは、利用者のID（jetro）でログインした状態にします
    auth.currentUser = userOf(s === null ? OK[0] : s);
  }
  return auth;
}
function notify(auth) {
  if (auth.saved) sessionStorage.setItem(KEY, auth.currentUser ? auth.currentUser.email : "");
  auth.listeners.forEach((cb) => cb(auth.currentUser));
}

let mainAuth = null;
export function getAuth() { return (mainAuth ||= makeAuth(true)); }
export function initializeAuth() { return makeAuth(false); }
export async function setPersistence() {}
export function onAuthStateChanged(auth, cb) {
  auth.listeners.push(cb);
  setTimeout(() => cb(auth.currentUser), 0);
  return () => { auth.listeners = auth.listeners.filter((x) => x !== cb); };
}
export async function signInWithEmailAndPassword(auth, email) {
  email = String(email || "").trim();
  if (!OK.includes(email)) throw Object.assign(new Error("invalid"), { code: "auth/invalid-credential" });
  auth.currentUser = userOf(email);
  notify(auth);
  return { user: auth.currentUser };
}
export async function signOut(auth) { auth.currentUser = null; notify(auth); }
// パスワード変更はデモでは何もしません
export async function updatePassword() {}
export async function reauthenticateWithCredential() {}
export const EmailAuthProvider = { credential: () => ({}) };
