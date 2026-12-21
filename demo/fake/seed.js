// デモ版用：最初に入っている架空の予約データを作ります
// 会社名・人名・予定はすべて架空のものです。日付は「開いた日」を基準に、
// 約2か月前〜1か月先の平日に入ります（毎回同じ並びになるよう乱数を固定）。
import { DEFAULT_SETTINGS, DEFAULT_ITEMS, ymd, addDays, holidayName } from "../../common.js?v=20261221k";

const COMPANIES = [
  "架空商事株式会社", "サンプル精機株式会社", "テスト食品株式会社", "ダミー電子株式会社",
  "例示アパレル株式会社", "みほん建設株式会社", "デモ工業株式会社", "見本物産株式会社",
];
const PURPOSES = ["個別相談", "輸出相談", "海外展開の打合せ", "オンライン商談", "契約書の相談", "展示会出展の相談"];
const NAMES = ["見本 太郎", "例田 花子", "仮野 一郎", "試験 次郎", "架空 良子", "サンプル 三郎"];
const NOTES = ["", "", "", "通訳同席", "オンライン併用", "資料印刷あり", "（架空の予約です）"];

function rng(seed) { // 毎回同じ乱数（mulberry32）
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeSeed() {
  const rand = rng(20261216);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const settings = { ...structuredClone(DEFAULT_SETTINGS), title: "【デモ版】" + DEFAULT_SETTINGS.title, itemsSeeded: true, typesV2: true, orgsV2: true, accountsV2: true, industriesV2: true, adminOnlyItems: [] };
  const items = {};
  const ids = { room: [], equip: [], other: [] };
  DEFAULT_ITEMS.forEach((it, i) => {
    const id = "item" + String(i + 1).padStart(2, "0");
    items[id] = { name: it.name, type: it.type, order: i + 1 };
    ids[it.type].push(id);
  });
  const byName = (n) => Object.keys(items).find((id) => items[id].name === n);

  const reservations = {};
  const locks = {};
  let n = 0;
  const now = Date.now();
  const ts = { __demoTs: now };
  function add(date, itemId, start, end, f, groupId = "") {
    const k = itemId + "_" + date;
    const ranges = (locks[k] ||= { ranges: {} }).ranges;
    if (Object.values(ranges).some(([s, e]) => start < e && s < end)) return false; // 重なりは入れない
    const id = "res" + String(++n).padStart(4, "0");
    reservations[id] = { date, itemId, start, end, groupId, createdAt: ts, updatedAt: ts, note: "", industry: "", topic: "", purpose: "", country: "", ...f };
    ranges[id] = [start, end];
    return true;
  }
  const org = () => pick(settings.orgs);
  const COUNTRIES = ["ベトナム", "タイ", "インドネシア", "中国", "米国", "インド", "ドイツ", "フィリピン"];
  const fields = (isRoom) => {
    const o = org();
    // 相談室では利用目的を入れる（来客対応・オンライン面談なら、業種・相談事項・対象国も入れる）
    const pur = isRoom ? pick(settings.purposes) : null;
    const detail = !!pur?.detail; // 業種・相談事項・対象国は相談室の予約だけ
    return {
      // 登録したID：たいていは色と同じ団体のID、ときどき別の団体のID（代わりに登録した例）
      owner: rand() < 0.8 ? o.account : pick(settings.orgs).account, orgKey: o.account,
      text: `${pick(COMPANIES)} ${pick(PURPOSES)}`, name: pick(NAMES), org: o.name, color: o.color, purpose: pur ? pur.name : "",
      industry: detail ? pick(settings.industries) : "", topic: detail ? pick(settings.topics) : "",
      country: detail ? pick(COUNTRIES) : "", note: pick(NOTES),
    };
  };

  const today = new Date();
  for (let off = -75; off <= 35; off++) {
    const d = addDays(today, off);
    const date = ymd(d);
    const holiday = d.getDay() === 0 || d.getDay() === 6 || holidayName(d);
    let count = holiday ? 0 : 4 + Math.floor(rand() * 5);
    if (off === 0) count = Math.max(count, 9); // 開いた日は必ずいくつか入れる
    if (off > 14) count = Math.floor(count / 2);
    for (let i = 0, tries = 0; i < count && tries < 40; tries++) {
      const x = rand();
      const itemId = x < 0.6 ? pick(ids.room) : x < 0.85 ? pick(ids.equip) : pick(ids.other);
      const start = 9 * 60 + Math.floor(rand() * 15) * 30;          // 9:00〜16:00
      const end = Math.min(start + (1 + Math.floor(rand() * 4)) * 30, 18 * 60);
      if (add(date, itemId, start, end, fields(ids.room.includes(itemId)))) i++;
    }
    // 毎週水曜：会議室＋機材をまとめて使う架空のセミナー（まとめて予約の例）
    if (!holiday && d.getDay() === 3) {
      const g = "grp" + date.replace(/-/g, "");
      const jetro = settings.orgs.find((o) => o.name === "JETRO") || settings.orgs[0];
      const f = { owner: jetro.account, orgKey: jetro.account, text: "海外展開セミナー（架空）", name: "例田 花子", org: jetro.name, color: jetro.color, purpose: "来客対応", industry: "製造業", topic: "海外進出・投資関連", country: "ベトナム", note: "準備のため13時から" };
      ["【ジェトロ】会議室", "【ジェトロ】プロジェクター", "【ジェトロ】マイクスピーカー（EMEET）"].forEach((nm) => {
        const id = byName(nm);
        if (id) add(date, id, 13 * 60, 17 * 60, ids.room.includes(id) ? f : { ...f, purpose: "", industry: "", topic: "", country: "" }, g);
      });
    }
  }
  return { settings: { main: settings }, items, reservations, locks };
}
