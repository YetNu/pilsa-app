// 가짜 구글 시트·가짜 저장소 — 실제 회원 데이터와 시트 한도를 건드리지 않고 서버 코드를 그대로 돌려 본다.
const Module = require("module");
const path = require("path");
const bcrypt = require("bcryptjs");
const { REVELATION, MEMO_DEFAULT_START_CHAPTER } = require("../public/js/data");

const FN = path.join(__dirname, "../netlify/functions");
const TAB_WIDTH = 26;
const tabs = new Map(); // 탭 이름 → { id, rows } (rows[0] = 1행)
const calls = { read: 0, write: 0 };

const col = s => s.charCodeAt(0) - 65;
function parse(range){
  const [, title, a1] = /^'(.+)'!(.+)$/.exec(range);
  const tab = tabs.get(title);
  if (!tab) throw new Error(`Unable to parse range: ${range}`);
  const [, c1, r1, c2, r2] = /^([A-Z])(\d+)(?::([A-Z])(\d*))?$/.exec(a1);
  return { tab, c1: col(c1), r1: Number(r1) - 1, c2: c2 ? col(c2) : TAB_WIDTH - 1, r2: r2 ? Number(r2) - 1 : Infinity };
}
const trimEnd = row => { const out = row.slice(); while (out.length && (out.at(-1) ?? "") === "") out.pop(); return out; };
function put(range, values){
  const { tab, r1, c1 } = parse(range);
  values.forEach((row, i) => {
    while (tab.rows.length <= r1 + i) tab.rows.push([]);
    row.forEach((v, j) => { tab.rows[r1 + i][c1 + j] = String(v); });
  });
}
const tick = () => new Promise(r => setTimeout(r, 1)); // 실제 시트처럼 한 박자 늦게
const sheets = { spreadsheets: {
  async get(){ calls.read++; await tick(); return { data: { sheets: [...tabs].map(([title, t]) => ({ properties: { title, sheetId: t.id } })) } }; },
  async batchUpdate({ requestBody }){
    calls.write++; await tick();
    const byId = id => [...tabs.values()].find(t => t.id === id);
    for (const r of requestBody.requests){
      if (r.addSheet) addTab(r.addSheet.properties.title, [[]], r.addSheet.properties.sheetId);
      else if (r.deleteDimension) byId(r.deleteDimension.range.sheetId).rows.splice(r.deleteDimension.range.startIndex, r.deleteDimension.range.endIndex - r.deleteDimension.range.startIndex);
      else if (r.appendCells) r.appendCells.rows.forEach(x => byId(r.appendCells.sheetId).rows.push(x.values.map(c => String(c.userEnteredValue.stringValue ?? c.userEnteredValue.numberValue))));
      else if (r.insertDimension) byId(r.insertDimension.range.sheetId).rows.splice(r.insertDimension.range.startIndex, 0, ...Array.from({ length: r.insertDimension.range.endIndex - r.insertDimension.range.startIndex }, () => []));
      else if (r.updateCells) r.updateCells.rows.forEach((x, i) => { byId(r.updateCells.start.sheetId).rows[r.updateCells.start.rowIndex + i] = x.values.map(c => String(c.userEnteredValue.stringValue ?? c.userEnteredValue.numberValue)); });
      else throw new Error("가짜 시트가 모르는 요청: " + Object.keys(r));
    }
  },
  values: {
    async get({ range }){
      calls.read++; const { tab, r1, r2, c1, c2 } = parse(range); await tick();
      const rows = tab.rows.slice(r1, r2 + 1).map(r => trimEnd(Array.from(r, v => v ?? "").slice(c1, c2 + 1)));
      while (rows.length && !rows.at(-1).length) rows.pop();
      return { data: { values: rows.length ? rows : undefined } };
    },
    async batchGet({ ranges }){
      const before = calls.read, valueRanges = [];
      for (const range of ranges) valueRanges.push((await this.get({ range })).data);
      calls.read = before + 1; // 여러 탭이라도 한 요청은 한 번으로 센다
      return { data: { valueRanges } };
    },
    async update({ range, requestBody }){ calls.write++; await tick(); put(range, requestBody.values); },
    async batchUpdate({ requestBody }){ calls.write++; await tick(); requestBody.data.forEach(d => put(d.range, d.values)); },
    async clear({ range }){ calls.write++; await tick(); const { tab, r1, r2, c1, c2 } = parse(range); tab.rows.forEach((r, i) => { if (i >= r1 && i <= r2) for (let c = c1; c <= c2; c++) r[c] = ""; }); },
  },
} };
let nextId = 1;
function addTab(title, rows = [[]], id = nextId++){ if (tabs.has(title)) throw new Error(`"${title}" 탭이 이미 있어요.`); tabs.set(title, { id, rows }); }

const blobStores = new Map();
function getStore({ name }){
  if (!blobStores.has(name)) blobStores.set(name, new Map());
  const m = blobStores.get(name);
  return {
    async get(k, { type } = {}){ const v = m.get(k); return v === undefined ? null : type === "json" ? JSON.parse(v.data) : v.data; },
    async getWithMetadata(k){ return m.get(k) || null; },
    async set(k, data, { metadata } = {}){ m.set(k, { data, metadata }); },
    async setJSON(k, o){ m.set(k, { data: JSON.stringify(o) }); },
    async delete(k){ m.delete(k); },
  };
}

// 서버 코드가 부르는 두 곳만 바꿔 끼운다 (실제 구글·Netlify로는 아무것도 나가지 않는다)
const realLoad = Module._load;
Module._load = function (request, parent, ...rest){
  if (/[\\/]_sheets$/.test(request)) return { getSheetsClient: async () => sheets, SHEET_ID: "fake" };
  if (request === "@netlify/blobs") return { getStore, connectLambda(){} };
  return realLoad.call(this, request, parent, ...rest);
};

const PASSWORD = "Test1234!"; // 이 가짜 서버에서만 쓰는 시험용 비밀번호
const verseText = (book, ch, v) => `${book} ${ch}장 ${v}절 시험용 본문 이니라`;
function seed(){
  tabs.clear(); blobStores.clear();
  const hash = bcrypt.hashSync(PASSWORD, 4);
  addTab("회원", [["이름"], ["관리자", hash, "", "approved", "admin"], ["가람", hash, "", "approved", "member"], ["나래", hash, "", "approved", "member"], ["대기", hash, "", "pending", "member"], ["쉼", hash, "", "inactive", "member"]]);
  addTab("필사제출", [["이름"]]);
  addTab("설정", [["key", "value"], ["start_date", "2026-07-19"], ["memo_start_date", "2026-10-11"], ["memo_start_chapter", String(MEMO_DEFAULT_START_CHAPTER)], ["memo_strict", "0"]]);
  const verses = [["책", "장", "절", "내용"]];
  const add = (book, ch, n) => { for (let v = 1; v <= n; v++) verses.push([book, String(ch), String(v), verseText(book, ch, v)]); };
  for (let c = 1; c <= 28; c++) add("마태복음", c, 12);
  for (let c = 1; c <= 3; c++) add("창세기", c, 8);
  REVELATION.verses.forEach((n, i) => add(REVELATION.book, i + 1, n));
  addTab("본문", verses);
  for (const t of ["암기체크", "암기시험", "암기테스트", "뽑기종류", "뽑기항목", "뽑기기회", "뽑기기록", "게시글", "댓글", "감정표현"]) addTab(t);
}
seed();

const handlers = {};
async function call(method, url, { body, token } = {}){
  const u = new URL(url, "http://x");
  const name = u.pathname.split("/")[2];
  if (!/^[a-z]+$/.test(name || "")) return { statusCode: 404, body: "" };
  try { handlers[name] = handlers[name] || require(path.join(FN, name)).handler; }
  catch (err) { if (err.code === "MODULE_NOT_FOUND") return { statusCode: 404, body: "" }; throw err; }
  return handlers[name]({
    httpMethod: method, path: u.pathname, queryStringParameters: Object.fromEntries(u.searchParams),
    headers: token ? { authorization: `Bearer ${token}` } : {}, body: typeof body === "object" ? JSON.stringify(body) : body,
  });
}
module.exports = { call, calls, tabs, PASSWORD, verseText };
