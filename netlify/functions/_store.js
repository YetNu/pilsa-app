// 데이터 저장소 — 구글 시트. 탭마다 1행은 머리글, 2행부터 기록이다.
const { getSheetsClient, SHEET_ID } = require("./_sheets");
const { normalizeMemoTitles, MISTAKE, cleanPerms } = require("../../public/js/data");

// [시트 탭 이름, 마지막 열]
const TABS = {
  users:       ["회원", "E"],       // 이름 | 비밀번호해시 | 별명 | 상태(pending·approved·inactive) | 역할
  submissions: ["필사제출", "E"],   // 이름 | (옛 기록만: 배정 순서의 몇 번째 장) | 제출시각 | 책 | 장
  config:      ["설정", "B"],       // key | value — start_date, memo_start_date, memo_start_chapter, memo_strict, memo_review_on, pilsa_overrides, memo_overrides, memo_titles, mistake_hidden, perms
  checks:      ["암기체크", "E"],   // 이름 | 장 | 절 | 완료(1·0) | 시각 — 쌓기만 하고 마지막 줄이 지금 상태
  exam:        ["암기시험", "Z"],   // 이름 | 제출시각 | 장 | 시작절 | 끝절 | 답안(JSON) | - | - | 여러 장 범위(JSON)
  practice:    ["암기테스트", "Z"], // 암기시험과 같은 열
  gachaSets:   ["뽑기종류", "B"],   // 번호 | 이름 (비어 있으면 1번 "기본")
  gachaItems:  ["뽑기항목", "C"],   // 종류 | 항목 | 뽑기번호
  gachaTokens: ["뽑기기회", "C"],   // 이름 | 남은 횟수 | 뽑기번호
  gachaLog:    ["뽑기기록", "F"],   // 이름 | 시각 | 항목 | 종류 | 뽑기 이름 | 사용한 시각
  posts:       ["게시글", "E"],     // 번호 | 이름 | 익명("1") | 내용 | 시각
  comments:    ["댓글", "F"],       // 번호 | 글번호 | 이름 | 익명 | 내용 | 시각
  reactions:   ["감정표현", "E"],   // 글번호 | 이름 | 표현 | 켬(1·0) | 시각 — 쌓기만 하고 마지막 줄이 지금 상태
};
const CHAPTERS = ["본문", "D"];     // 책 | 장 | 절 | 내용 — 성경 전체(약 3만 줄)라 따로 읽는다
// 오답노트 — 다른 탭과 따로 읽는다 (기록이 많이 쌓여도 로그인·필사가 느려지지 않고, 탭이 없어도 멈추지 않게). 탭은 처음 저장할 때 앱이 만든다
const MISTAKES = ["오답기록", "J", ["이름", "연습 일자", "구간", "세부 항목", "실수 유형", "실수 강도", "개선 상태", "부족한 점", "저장 시각", "곡 번호"]]; // 실수 유형·강도는 이제 쓰지 않는 칸 (옛 기록만)
const SONGS = ["오답공연곡", "B", ["번호", "이름"]];
const at = ([title], a1) => `'${title}'!${a1}`;
const all = tab => at(tab, `A2:${tab[1]}`);

/* ---------- 읽기 ----------
   구글 시트는 1분에 60번까지만 읽힌다. 탭을 여러 개 읽어도 한 요청이면 한 번으로 세므로, 본문을 뺀 모든 탭을 한 번에 읽어 잠깐 담아 둔다.
   쓰면 바로 비운다. 한도에 걸려 못 읽으면 담아 둔 것으로 버틴다 */
function cachedRead(ttl, read){
  let saved = null, reading = null;
  const get = () => {
    if (saved && Date.now() - saved.time < ttl) return saved.data;
    if (reading) return reading;
    const mine = reading = read().then(
      data => { if (reading === mine){ saved = { time: Date.now(), data }; reading = null; } return data; },
      err => {
        if (reading === mine) reading = null;
        if (saved && (err.code === 429 || err.status === 429 || /quota exceeded|rate ?limit/i.test(err.message || ""))) return saved.data;
        throw err;
      });
    return mine;
  };
  const clear = () => { if (saved) saved.time = 0; reading = null; };
  // 고치거나 지우기 직전의 읽기 — 줄 번호가 틀리면 남의 기록이 바뀌므로, 못 읽으면 담아 둔 것으로 때우지 않고 멈춘다
  const fresh = async () => {
    const old = saved; saved = null; reading = null;
    try { return await get(); } catch (err){ saved = saved || old; throw err; }
  };
  return { get, clear, fresh };
}
const tables = cachedRead(8 * 1000, async () => {
  const sheets = await getSheetsClient();
  const res = await sheets.spreadsheets.values.batchGet({ spreadsheetId: SHEET_ID, ranges: Object.values(TABS).map(all) });
  return Object.fromEntries(Object.keys(TABS).map((key, i) => [key, res.data.valueRanges[i].values || []]));
});
const chapters = cachedRead(2 * 60 * 1000, async () => {
  const sheets = await getSheetsClient();
  return (await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: all(CHAPTERS) })).data.values || [];
});

const mistakes = cachedRead(8 * 1000, async () => {
  const sheets = await getSheetsClient();
  try {
    const [rows, songs] = (await sheets.spreadsheets.values.batchGet({ spreadsheetId: SHEET_ID, ranges: [MISTAKES, SONGS].map(all) })).data.valueRanges;
    return { rows: rows.values || [], songs: songs.values || [] };
  } catch (err){
    if (/unable to parse range/i.test(err.message || "")) return { rows: [], songs: [], missing: true }; // 아직 탭이 없다
    throw err;
  }
});

/* ---------- 쓰기 ---------- */
async function writing(cache, run){
  const sheets = await getSheetsClient();
  try { return await run(sheets); } finally { cache.clear(); }
}
let sheetIds = null; // 탭 이름 → 시트 번호
async function sheetIdOf(sheets, [title]){
  if (!sheetIds){
    const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID, fields: "sheets.properties(sheetId,title)" });
    sheetIds = new Map(meta.data.sheets.map(s => [s.properties.title, s.properties.sheetId]));
  }
  if (!sheetIds.has(title)){ sheetIds = null; throw new Error(`시트에 "${title}" 탭이 없어요.`); }
  return sheetIds.get(title);
}
const request = (sheets, requests) => sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests } });
const toRows = rows => rows.map(r => ({ values: r.map(v => ({ userEnteredValue: typeof v === "number" ? { numberValue: v } : { stringValue: String(v ?? "") } })) }));
// 늘 마지막 줄 다음 줄의 A열부터 붙는 appendCells를 쓴다 (values.append는 엉뚱한 열에 붙은 적이 있다)
const append = (key, row) => writing(tables, async sheets =>
  request(sheets, [{ appendCells: { sheetId: await sheetIdOf(sheets, TABS[key]), rows: toRows([row]), fields: "userEnteredValue" } }]));
const setCells = (key, a1, row) => writing(tables, sheets => sheets.spreadsheets.values.update({
  spreadsheetId: SHEET_ID, range: at(TABS[key], a1), valueInputOption: "RAW", requestBody: { values: [row] } }));
// 조건에 맞는 첫 줄 — 고치거나 지우기 전에는 늘 새로 읽는다. 없으면 null
async function findRow(key, match){
  const i = (await tables.fresh())[key].findIndex(match);
  return i < 0 ? null : { index: i, line: i + 2 };
}
async function deleteRow(key, match){
  const found = await findRow(key, match);
  if (!found) return false;
  await writing(tables, async sheets => request(sheets, [{ deleteDimension: { range: {
    sheetId: await sheetIdOf(sheets, TABS[key]), dimension: "ROWS", startIndex: found.line - 1, endIndex: found.line } } }]));
  return true;
}
// 탭의 기록을 통째로 바꾼다 — 새 내용을 먼저 덮고 남는 아랫줄만 지운다 (중간에 실패해도 표가 비지 않게)
const replaceAll = (key, rows, oldCount) => writing(tables, async sheets => {
  const width = TABS[key][1].charCodeAt(0) - 64;
  if (rows.length) await sheets.spreadsheets.values.update({ spreadsheetId: SHEET_ID, range: at(TABS[key], "A2"), valueInputOption: "RAW",
    requestBody: { values: rows.map(r => Array.from({ length: width }, (_, i) => r[i] ?? "")) } });
  if (oldCount > rows.length) await sheets.spreadsheets.values.clear({ spreadsheetId: SHEET_ID, range: at(TABS[key], `A${rows.length + 2}:${TABS[key][1]}${oldCount + 1}`) });
});
const now = () => new Date().toISOString();

/* ---------- 회원 ---------- */
async function getUsers(){
  const { perms } = await getConfig();
  return (await tables.get()).users.map(r => ({ name: r[0], passwordHash: r[1], nickname: r[2] || "", status: r[3], role: r[4], perms: Object.hasOwn(perms, r[0]) ? cleanPerms(perms[r[0]]) : [] }));
}
const addUser = u => append("users", [u.name, u.passwordHash, "", "pending", "member"]);
async function updateUser(name, { nickname, status }){
  const found = await findRow("users", r => r[0] === name);
  if (!found) return false;
  const row = (await tables.get()).users[found.index];
  await setCells("users", `C${found.line}:D${found.line}`, [nickname ?? (row[2] || ""), status ?? row[3]]);
  return true;
}
// 전체 관리자인지와 맡긴 권한 — 권한은 설정 탭 perms에 { 이름: [권한] }
async function setUserPerms(name, full, list){
  await tables.fresh();
  const perms = { ...(await getConfig()).perms }, clean = full ? [] : cleanPerms(list);
  if (clean.length) perms[name] = clean; else delete perms[name];
  await setConfig("perms", perms);
  const found = await findRow("users", r => r[0] === name);
  if (!found) return false;
  const role = full ? "admin" : "member";
  if ((await tables.get()).users[found.index][4] !== role) await setCells("users", `E${found.line}`, [role]);
  return true;
}
const removeUser = name => deleteRow("users", r => r[0] === name);
async function reorderUsers(names){
  const rows = (await tables.fresh()).users;
  const rank = new Map(names.map((n, i) => [n, i]));
  const order = r => rank.get(r[0]) ?? names.length;
  await replaceAll("users", rows.slice().sort((a, b) => order(a) - order(b)), rows.length);
}

/* ---------- 설정 ---------- */
async function getConfig(){
  const raw = Object.fromEntries((await tables.get()).config.map(r => [r[0], r[1] || ""]));
  const obj = key => { try { return JSON.parse(raw[key] || "{}") || {}; } catch { return {}; } };
  return {
    startDate: raw.start_date || "",
    memoStartDate: raw.memo_start_date || "",
    memoStartChapter: Number(raw.memo_start_chapter) || 0,
    strict: raw.memo_strict !== "0",
    reviewOn: raw.memo_review_on === "1",
    pilsaOverrides: obj("pilsa_overrides"),
    memoOverrides: obj("memo_overrides"),
    memoTitles: normalizeMemoTitles(obj("memo_titles")),
    perms: obj("perms"), // 전체 관리자가 아닌 회원에게 맡긴 권한
    mistakeHidden: [].concat(obj("mistake_hidden")).filter(n => typeof n === "string"), // 오답노트 전체 표에서 뺀 사람
  };
}
async function setConfig(key, value){
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  const found = await findRow("config", r => r[0] === key);
  await (found ? setCells("config", `A${found.line}:B${found.line}`, [key, text]) : append("config", [key, text]));
}
// 날짜별 배정 개수 — kind: "pilsa" | "memo", count가 null이면 기본대로
async function setScheduleOverride(kind, date, count){
  await tables.fresh();
  const overrides = { ...(await getConfig())[`${kind}Overrides`] };
  if (count === null) delete overrides[date]; else overrides[date] = count;
  await setConfig(`${kind}_overrides`, overrides);
  return overrides;
}
// 오답노트 전체 표에서 빼거나 다시 넣는다 (기록은 그대로)
async function setMistakeHidden(name, hidden){
  await tables.fresh();
  const others = (await getConfig()).mistakeHidden.filter(n => n !== name);
  await setConfig("mistake_hidden", hidden ? [...others, name] : others);
}
// 보낸 장만 바꾼다 (빈 목록이면 지운다)
async function setMemoTitles(titles){
  await tables.fresh();
  const merged = { ...(await getConfig()).memoTitles };
  Object.entries(titles).forEach(([ch, list]) => { if (list.length) merged[ch] = list; else delete merged[ch]; });
  await setConfig("memo_titles", merged);
  return merged;
}

/* ---------- 필사 ---------- */
async function getSubmissions(){
  return (await tables.get()).submissions.map(r => ({ name: r[0], dayIndex: r[1] ? Number(r[1]) : null, book: r[3] || "", chapter: Number(r[4]) || 0 }));
}
const addSubmission = ({ name, book, chapter }) => append("submissions", [name, "", now(), book, chapter]);

const isChapter = (book, chapter) => r => r[0] === book && Number(r[1]) === chapter;
async function getChapterVerses(book, chapter){
  return (await chapters.get()).filter(isChapter(book, chapter))
    .map(r => ({ verse: Number(r[2]), text: r[3] || "" })).sort((a, b) => a.verse - b.verse);
}
async function getChapterCounts(){
  const counts = new Map();
  (await chapters.get()).forEach(r => { if (r[0]){ const k = `${r[0]}|${Number(r[1])}`; counts.set(k, (counts.get(k) || 0) + 1); } });
  return [...counts].map(([k, verses]) => { const [book, chapter] = k.split("|"); return { book, chapter: Number(chapter), verses }; });
}
// 한 장을 통째로 바꾼다 — 그 장의 줄만 빼고 같은 자리에 넣는다. 한 요청이라 다 되거나 하나도 안 되거나 둘 중 하나다
async function setChapterVerses(book, chapter, verses){
  const rows = await chapters.fresh(), same = isChapter(book, chapter), groups = [];
  rows.forEach((r, i) => { if (!same(r)) return; const last = groups.at(-1); if (last && last[1] === i) last[1]++; else groups.push([i, i + 1]); });
  await writing(chapters, async sheets => {
    const sheetId = await sheetIdOf(sheets, CHAPTERS), cells = toRows(verses.map(v => [book, chapter, v.verse, v.content]));
    const range = (startIndex, endIndex) => ({ sheetId, dimension: "ROWS", startIndex, endIndex });
    const requests = groups.slice().reverse().map(([a, b]) => ({ deleteDimension: { range: range(a + 1, b + 1) } }));
    if (cells.length && groups.length){
      const start = groups[0][0] + 1;
      requests.push({ insertDimension: { range: range(start, start + cells.length) } },
        { updateCells: { start: { sheetId, rowIndex: start, columnIndex: 0 }, rows: cells, fields: "userEnteredValue" } });
    } else if (cells.length) requests.push({ appendCells: { sheetId, rows: cells, fields: "userEnteredValue" } });
    if (requests.length) await request(sheets, requests);
  });
}

/* ---------- 계시록 암기 ---------- */
// { 이름: ["장:절", …] } — 지금 체크된 절만
async function getMemoChecks(){
  const sets = {};
  (await tables.get()).checks.forEach(([name, ch, v, done]) => {
    if (!name) return;
    const set = sets[name] = sets[name] || new Set(), key = `${Number(ch)}:${Number(v)}`;
    if (String(done) === "1") set.add(key); else set.delete(key);
  });
  return Object.fromEntries(Object.entries(sets).map(([name, set]) => [name, [...set]]));
}
const setMemoCheck = (name, chapter, verse, done) => append("checks", [name, chapter, verse, done ? 1 : 0, now()]);

// 시험·테스트 기록, 종류마다 최근 것부터
async function getMemoTests(){
  const data = await tables.get();
  return ["exam", "practice"].flatMap(kind => data[kind].map(alignTestRow).filter(r => r[0]).map(r => {
    const parts = parseList(r[8]);
    return { name: r[0], at: r[1], chapter: Number(r[2]), from: Number(r[3]), to: Number(r[4]), answers: parseList(r[5]), kind, ...(parts.length > 1 && { parts }) };
  }).reverse());
}
const parseList = text => { try { const v = JSON.parse(text || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
// 2026-11-25 전에 엉뚱한 열에 붙은 기록 — 이름 다음 칸이 제출시각인 자리부터 한 줄로 본다
function alignTestRow(r){
  if (r[0]) return r;
  const i = r.findIndex((v, k) => v && /^\d{4}-\d{2}-\d{2}T/.test(r[k + 1] || ""));
  return i > 0 ? r.slice(i) : r;
}
const addMemoTest = t => append(t.kind, [t.name, now(), t.chapter, t.from, t.to, JSON.stringify(t.answers), "", "", t.parts ? JSON.stringify(t.parts) : ""]);
const deleteMemoTest = (name, time, kind) => deleteRow(kind, raw => { const r = alignTestRow(raw); return r[0] === name && r[1] === time; });

/* ---------- 뽑기 ---------- */
const TYPE_LABEL = { win: "당첨", pen: "벌칙", love: "사랑", lose: "꽝" };
const typeOf = label => Object.keys(TYPE_LABEL).find(k => TYPE_LABEL[k] === label) || "win";
const setOf = id => String(id || "1"); // 번호가 빈 줄은 종류를 나누기 전의 1번 뽑기

async function getGachaSets(){
  const rows = (await tables.get()).gachaSets.filter(r => r[0]);
  return rows.length ? rows.map(r => ({ id: String(r[0]), name: r[1] || "" })) : [{ id: "1", name: "기본" }];
}
async function saveGachaSets(sets){
  const old = (await tables.fresh()).gachaSets.length;
  await replaceAll("gachaSets", sets.map(s => [s.id, s.name]), old);
}
async function getGachaItems(){
  return (await tables.get()).gachaItems.filter(r => r[1]).map(r => ({ set: setOf(r[2]), type: typeOf(r[0]), text: r[1] }));
}
async function setGachaItems(set, items){
  const old = (await tables.fresh()).gachaItems.length, others = (await getGachaItems()).filter(it => it.set !== set);
  await replaceAll("gachaItems", [...others, ...items.map(it => ({ ...it, set }))].map(it => [TYPE_LABEL[it.type], it.text, it.set]), old);
}
const isToken = (set, name) => r => r[0] === name && setOf(r[2]) === set;
async function getGachaTokens(){
  const out = {};
  (await tables.get()).gachaTokens.forEach(r => {
    const set = out[setOf(r[2])] = out[setOf(r[2])] || {};
    if (r[0] && !(r[0] in set)) set[r[0]] = Math.max(0, parseInt(r[1], 10) || 0);
  });
  return out;
}
async function setGachaTokens(set, name, count){
  const found = await findRow("gachaTokens", isToken(set, name));
  await (found ? setCells("gachaTokens", `B${found.line}`, [count]) : append("gachaTokens", [name, count, set]));
}
async function deleteGachaSet(id){
  const { gachaTokens } = await tables.fresh(), sets = await getGachaSets();
  await setGachaItems(id, []);
  await replaceAll("gachaTokens", gachaTokens.filter(r => r[0] && setOf(r[2]) !== id), gachaTokens.length);
  await saveGachaSets(sets.filter(s => s.id !== id));
}
// 최근 것부터
async function getGachaLog(){
  return (await tables.get()).gachaLog.filter(r => r[0]).reverse()
    .map(r => ({ name: r[0], at: r[1], text: r[2] || "", type: typeOf(r[3]), setName: r[4] || "", used: !!r[5] }));
}
const addGachaLog = e => append("gachaLog", [e.name, now(), e.text, TYPE_LABEL[e.type], e.setName]);
const isLog = (name, time) => r => r[0] === name && r[1] === time;
async function setGachaLogUsed(name, time, used){
  const found = await findRow("gachaLog", isLog(name, time));
  if (found) await setCells("gachaLog", `F${found.line}`, [used ? now() : ""]);
  return !!found;
}
const deleteGachaLog = (name, time) => deleteRow("gachaLog", isLog(name, time));

/* ---------- 오답노트 ----------
   세부 항목 하나가 한 줄. 공연동작은 세부 항목 칸에 곡 이름, 마지막 칸에 곡 번호를 적는다 — 기록은 번호로 잇는다 */
const songList = data => data.songs.filter(r => r[0]).map(r => ({ id: r[0], name: r[1] || "" }));
const mistakeKey = r => `${r[2]}|${r[2] === MISTAKE.SONG ? r[9] : r[3]}`;
const getMistakeSongs = async () => songList(await mistakes.get());
// 한 사람의 기록 [{ date, items: { "구간|세부 항목": { st, memo } } }], 최근 날짜부터.
// 2026-12-28 전의 기록은 "교정 완료"를 통과로, "교정 필요"·"교정 진행 중"을 불통과로 본다
async function getMistakes(name){
  const days = new Map();
  (await mistakes.get()).rows.forEach(r => {
    if (r[0] !== name || !/^\d{4}-\d{2}-\d{2}$/.test(r[1] || "")) return;
    if (!days.has(r[1])) days.set(r[1], {});
    days.get(r[1])[mistakeKey(r)] = {
      st: ["통과", "교정 완료"].includes(r[6]) ? "pass" : "fail", memo: r[7] || "",
    };
  });
  return [...days].map(([date, items]) => ({ date, items })).sort((a, b) => b.date.localeCompare(a.date));
}
// 고치기 직전의 읽기 — 탭이 없으면 머리글까지 한 번에 만든다
async function freshMistakes(){
  const data = await mistakes.fresh();
  if (!data.missing) return data;
  await writing(mistakes, async sheets => {
    const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID, fields: "sheets.properties(sheetId,title)" });
    const have = new Set(meta.data.sheets.map(s => s.properties.title)), ids = new Set(meta.data.sheets.map(s => s.properties.sheetId));
    const requests = [MISTAKES, SONGS].filter(([title]) => !have.has(title)).flatMap(([title, , head]) => {
      let sheetId; do sheetId = 1 + Math.floor(Math.random() * 1e9); while (ids.has(sheetId)); ids.add(sheetId);
      return [{ addSheet: { properties: { sheetId, title, gridProperties: { rowCount: 1000, columnCount: head.length, frozenRowCount: 1 } } } },
        { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: toRows([head]), fields: "userEnteredValue" } }];
    });
    if (requests.length) await request(sheets, requests);
    sheetIds = null;
  });
  return mistakes.fresh();
}
const putRow = (sheetId, index, row) => ({ updateCells: { start: { sheetId, rowIndex: index + 1, columnIndex: 0 }, rows: toRows([row]), fields: "userEnteredValue" } });
// 부르기 직전에 freshMistakes로 새로 읽어 둔다 (곡 확인과 저장이 같은 내용을 보게).
// 그날 이미 적은 항목은 그 줄을 고치고, 없는 항목은 아래에 붙인다 — 한 요청이라 다 되거나 하나도 안 된다. 돌려주는 값 = 그날 기록이 있었는지
async function saveMistakes(name, date, items){
  const data = await mistakes.get(), songs = songList(data), time = now(), added = [], changed = [];
  Object.entries(items).forEach(([key, o]) => {
    const [part, detail] = key.split("|"), song = part === MISTAKE.SONG && songs.find(s => s.id === detail);
    const i = data.rows.findLastIndex(r => r[0] === name && r[1] === date && mistakeKey(r) === key), old = data.rows[i] || [];
    // memo가 없으면(통과·불통만 바꿀 때) 적혀 있던 부족한 점은 그대로 둔다. 옛 실수 유형·강도도
    const row = [name, date, part, song ? song.name : detail, old[4] || "", old[5] || "", MISTAKE.ST.find(([v]) => v === o.st)[1], o.memo ?? (old[7] || ""), time, song ? detail : ""];
    if (i < 0) added.push(row); else changed.push([i, row]);
  });
  await writing(mistakes, async sheets => {
    const sheetId = await sheetIdOf(sheets, MISTAKES), requests = changed.map(([i, row]) => putRow(sheetId, i, row));
    if (added.length) requests.push({ appendCells: { sheetId, rows: toRows(added), fields: "userEnteredValue" } });
    await request(sheets, requests);
  });
  return data.rows.some(r => r[0] === name && r[1] === date);
}
// 그날 기록을 줄째로 지운다. 줄 번호가 밀리지 않게 아래부터
async function deleteMistakes(name, date){
  const rows = (await mistakes.get()).rows.flatMap((r, i) => r[0] === name && r[1] === date ? [i] : []).reverse();
  if (!rows.length) return;
  await writing(mistakes, async sheets => {
    const sheetId = await sheetIdOf(sheets, MISTAKES);
    await request(sheets, rows.map(i => ({ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: i + 1, endIndex: i + 2 } } })));
  });
}
const addMistakeSong = (id, name) => writing(mistakes, async sheets =>
  request(sheets, [{ appendCells: { sheetId: await sheetIdOf(sheets, SONGS), rows: toRows([[id, name]]), fields: "userEnteredValue" } }]));
// 이름을 바꾸면 지난 기록에 적힌 곡 이름도 함께 바꾼다
async function renameMistakeSong(id, name){
  const data = await mistakes.get(), index = data.songs.findIndex(r => r[0] === id);
  if (index < 0) return false;
  await writing(mistakes, async sheets => {
    const songsId = await sheetIdOf(sheets, SONGS), rowsId = await sheetIdOf(sheets, MISTAKES);
    const past = data.rows.flatMap((r, i) => r[2] === MISTAKE.SONG && r[9] === id ? [putRow(rowsId, i, [...r.slice(0, 3), name, ...r.slice(4)])] : []);
    await request(sheets, [putRow(songsId, index, [id, name]), ...past]);
  });
  return true;
}
// 목록에서만 뺀다 — 지난 기록은 시트에 남는다
async function deleteMistakeSong(id){
  const index = (await mistakes.get()).songs.findIndex(r => r[0] === id);
  if (index < 0) return false;
  await writing(mistakes, async sheets => request(sheets, [{ deleteDimension: { range: {
    sheetId: await sheetIdOf(sheets, SONGS), dimension: "ROWS", startIndex: index + 1, endIndex: index + 2 } } }]));
  return true;
}

/* ---------- 나눔 ---------- */
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
async function getBoard(){
  const data = await tables.get(), last = new Map();
  data.reactions.forEach(([postId, name, emoji, on]) => last.set(`${postId}\u0000${name}\u0000${emoji}`, { postId, name, emoji, on: on === "1" }));
  return {
    posts: data.posts.filter(r => r[0]).map(r => ({ id: r[0], name: r[1] || "", anonymous: r[2] === "1", text: r[3] || "", at: r[4] || "" })),
    comments: data.comments.filter(r => r[0]).map(r => ({ id: r[0], postId: r[1], name: r[2] || "", anonymous: r[3] === "1", text: r[4] || "", at: r[5] || "" })),
    reactions: [...last.values()].filter(r => r.on),
  };
}
// 새로 쓴 것을 돌려준다 — 실시간으로 전달하려고
async function addPost({ name, anonymous, text }){
  const item = { id: newId(), name, anonymous, text, at: now() };
  await append("posts", [item.id, name, anonymous ? "1" : "", text, item.at]);
  return item;
}
const deletePost = id => deleteRow("posts", r => r[0] === id);
async function addComment({ postId, name, anonymous, text }){
  const item = { id: newId(), postId, name, anonymous, text, at: now() };
  await append("comments", [item.id, postId, name, anonymous ? "1" : "", text, item.at]);
  return item;
}
const deleteComment = id => deleteRow("comments", r => r[0] === id);
const setReaction = ({ postId, name, emoji, on }) => append("reactions", [postId, name, emoji, on ? "1" : "0", now()]);

module.exports = {
  refresh: tables.fresh,
  getUsers, addUser, updateUser, setUserPerms, removeUser, reorderUsers,
  getConfig, setConfig, setScheduleOverride, setMemoTitles, setMistakeHidden,
  getSubmissions, addSubmission, getChapterVerses, getChapterCounts, setChapterVerses,
  getMemoChecks, setMemoCheck, getMemoTests, addMemoTest, deleteMemoTest,
  getGachaSets, saveGachaSets, deleteGachaSet, getGachaItems, setGachaItems, getGachaTokens, setGachaTokens,
  getGachaLog, addGachaLog, setGachaLogUsed, deleteGachaLog,
  getMistakes, getMistakeSongs, saveMistakes, deleteMistakes, freshMistakes, addMistakeSong, renameMistakeSong, deleteMistakeSong,
  getBoard, addPost, deletePost, addComment, deleteComment, setReaction,
};
