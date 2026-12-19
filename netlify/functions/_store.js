// 데이터 저장소 계층 — Google Sheets 전용
// 필요한 Netlify 환경변수: GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_PRIVATE_KEY, GOOGLE_SHEET_ID
//
// 각 탭 1행은 항상 헤더로 취급하고 2행부터 데이터를 읽고 쓴다 (헤더 그대로 입력).
// ※ 시트의 탭 이름은 한글이다 — 아래 영어 이름과의 짝은 TAB_KO 참고 (Users=회원, Submissions=필사제출 …):
//   Users:       이름 | 비밀번호해시 | 별명 | 상태 | 역할
//   Submissions: 이름 | dayIndex | 제출시각 | 책 | 장   (책·장은 성경 목록에서 아무 장이나 필사하게 된 뒤부터 —
//                예전 기록은 dayIndex로 배정 순서의 몇 번째 장인지 알 수 있다. 배정에 없는 장(창세기 등)은 dayIndex가 빈칸)
//   Quotes:      번호 | 내용 | 출처              (홈 화면에 무작위로 하나씩 뜨는 어록 — 관리자가 등록)
//   Posts:       번호 | 이름 | 익명 | 내용 | 시각  (홈 게시판 글 — 익명이면 "1", 이름은 시트에만 남고 화면에는 "익명")
//   Comments:    번호 | 글번호 | 이름 | 익명 | 내용 | 시각
//   Reactions:   글번호 | 이름 | 표현 | 켬 | 시각  (감정표현 누르기/취소를 기록으로만 쌓는다 — 같은 사람·글·표현은 맨 마지막 기록이 지금 상태)
//   ※ 홈 사진은 시트가 아니라 Netlify Blobs(home 저장소의 photo)에 둔다
//   Config:      key | value   (start_date, open_until, memo_start_date, memo_start_chapter, memo_strict,
//                                memo_review_on, memo_reviewer, pilsa_overrides, memo_overrides, memo_titles)
//                memo_titles: 계시록 장 제목 {"장": [{ from, to, text }]} (제목마다 절 범위. JSON, 관리자 "장 제목" — 그 범위를 모두 테스트할 때 제목도 쓰게 한다)
//                pilsa_overrides / memo_overrides: 날짜별 배정 개수를 바꾼 것 {"YYYY-MM-DD": 개수} (JSON, 관리자 배정 달력)
//   MemoTests:   이름 | 제출시각 | 장 | 시작절 | 끝절 | 답안(JSON) | 보냄 | 확인 | 범위(JSON)  (시험 모드에서 낸 범위 암기 시험 기록 — 없으면 처음 쓸 때 자동 생성.
//                여러 장에 걸친 시험이면 "범위"에 [{장, 시작절, 끝절}…]이 들어가고, 장·시작절·끝절은 첫 범위, 답안마다 장 번호가 붙는다.
//                채점자에게 제출하면 보냄·확인이 비어 있다가, 채점자가 결과를 보내면 "보냄", 본인이 결과를 처음 열어 보면 "확인"에 시각)
//   MemoPractice: MemoTests와 같은 열 — 시험 모드가 꺼졌을 때 채점한 "암기 테스트" 기록 (없으면 처음 쓸 때 자동 생성)
//   Chapters:    책 | 장 | 절 | 내용   (관리자가 직접 입력하는 필사 원문 + 계시록 암기 본문)
//   Memorize:    이름 | 장 | 절 | 완료 | 시각   (계시록 암기 체크 기록 — 없으면 처음 쓸 때 자동 생성)
//   GachaSets:   번호 | 이름                    (뽑기 종류 — 비어 있으면 1번 "기본" 하나가 있는 것으로 본다)
//   GachaItems:  종류(당첨/벌칙/사랑/꽝) | 항목 | 뽑기번호  (뽑기 기계에 넣을 항목 — 뽑기번호가 비어 있으면 1번)
//   GachaTokens: 이름 | 남은 횟수 | 뽑기번호     (관리자가 준 뽑기 기회 — 뽑기번호가 비어 있으면 1번)
//   GachaLog:    이름 | 시각 | 항목 | 종류 | 뽑기 이름 | 사용  (누가 언제 무엇을 뽑았는지 — 관리자가 사용 처리하면 "사용"에 시각)
//   ※ Gacha 탭들도 없으면 처음 쓸 때 자동 생성

const { getSheetsClient, SHEET_ID } = require("./_sheets");
const { normalizeMemoTitles } = require("../../public/js/data");

/* ---------- 탭 이름 ----------
   코드 안에서는 영어 이름(왼쪽)으로 부르고, 시트에는 한글 이름(오른쪽)으로 둔다.
   예전 시트에 영어 이름 탭이 남아 있으면 처음 접속할 때 한글 이름으로 자동으로 바꾼다 (안의 내용은 그대로). */
const TAB_KO = {
  Users: "회원", Submissions: "필사제출", Config: "설정", Chapters: "본문",
  Memorize: "암기체크", MemoTests: "암기시험", MemoPractice: "암기테스트",
  GachaSets: "뽑기종류", GachaItems: "뽑기항목", GachaTokens: "뽑기기회", GachaLog: "뽑기기록",
  Quotes: "어록", Posts: "게시글", Comments: "댓글", Reactions: "감정표현",
};
const tabTitle = key => TAB_KO[key] || key;
// 시트 범위 문자열 — 한글 탭 이름은 작은따옴표로 감싼다 (예: '회원'!A2:E)
const rng = (key, a1) => `'${tabTitle(key)}'!${a1}`;

// 영어 이름 탭을 한글로 — 컨테이너마다 처음 한 번만 확인한다 (한글 탭이 이미 있으면 영어 탭은 건드리지 않는다)
let tabsReady = null;
async function renameEnglishTabs(sheets){
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID, fields: "sheets.properties(sheetId,title)" });
  const byTitle = new Map(meta.data.sheets.map(s => [s.properties.title, s.properties.sheetId]));
  const requests = Object.entries(TAB_KO)
    .filter(([en, ko]) => byTitle.has(en) && !byTitle.has(ko))
    .map(([en, ko]) => ({ updateSheetProperties: { properties: { sheetId: byTitle.get(en), title: ko }, fields: "title" } }));
  if (!requests.length) return;
  try {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests } });
  } catch (err) {
    // 동시에 들어온 다른 요청이 먼저 바꿨으면 그대로 두고 넘어간다
    if (!/already exists/i.test((err && err.message) || "")) throw err;
  }
  sheetIds.clear();
}
async function client(){
  const sheets = await getSheetsClient();
  if (!tabsReady){
    tabsReady = renameEnglishTabs(sheets);
    tabsReady.catch(() => { tabsReady = null; }); // 실패하면 다음 요청에서 다시
  }
  await tabsReady;
  return sheets;
}

/* ---------- 짧은 시간만 유지하는 메모리 캐시 ----------
   시트 값을 읽을 때마다 매번 구글 시트 API를 부르면, 특히 필사 원문(Chapters)처럼
   전체 서신서 분량이 쌓일 표는 회원이 어떤 날짜를 열 때마다 표 전체를 긁어오게 되어
   느려진다. Netlify Functions가 같은 컨테이너를 재사용하는 동안(warm)만 유지되는
   메모리 캐시를 둬서, 짧은 시간 안에 반복되는 읽기는 시트를 다시 부르지 않게 한다.
   쓰기(추가/수정/삭제) 후에는 그 자리에서 바로 캐시를 비워서 다음 읽기부터는
   반영되게 한다 — 다만 여러 컨테이너가 동시에 떠 있으면 캐시가 서로 공유되지 않으므로
   TTL을 안전망으로 짧게 잡아, 최악의 경우에도 그 시간 안에는 최신 값으로 갱신된다. */
const SHORT_TTL_MS = 20 * 1000;   // 회원 목록/제출 기록: 자주 바뀌니 짧게
const CONTENT_TTL_MS = 2 * 60 * 1000; // 필사 원문: 관리자만 가끔 바꾸니 좀 더 길게

const cache = {};    // { [이름]: { at, data } }
const inflight = {}; // { [이름]: 지금 읽는 중인 Promise } — 같은 때 들어온 같은 읽기는 시트를 한 번만 부른다
const gen = {};      // { [이름]: 비운 횟수 } — 읽는 도중 쓰기로 비워졌으면 그 읽기 결과는 담지 않는다

// 구글이 "1분 읽기 한도 넘음"으로 거절했는지
function isQuotaError(err){
  const m = String((err && err.message) || "");
  return (err && (err.code === 429 || err.status === 429)) || /quota exceeded|rate ?limit/i.test(m);
}
// 캐시를 거쳐 읽는다 — ttl 안이면 담아 둔 것, 아니면 fn()으로 새로 읽어 담는다.
// 한도에 걸려 못 읽으면, 예전에 읽어 둔 것이 있으면 (오래됐어도) 그것을 돌려준다 — 화면이 오류로 멈추지 않게
async function cached(key, ttl, fn){
  const c = cache[key];
  if (c && Date.now() - c.at < ttl) return c.data;
  if (inflight[key]) return inflight[key];
  const g = gen[key] || 0;
  const p = (async () => {
    try {
      const data = await fn();
      if ((gen[key] || 0) === g) cache[key] = { at: Date.now(), data };
      return data;
    } catch (err) {
      if (c && isQuotaError(err)){ console.warn(`[store] 시트 읽기 한도 — "${key}"는 담아 둔 값으로`); return c.data; }
      throw err;
    } finally {
      if (inflight[key] === p) delete inflight[key];
    }
  })();
  inflight[key] = p;
  return p;
}
function cacheClear(...keys){
  keys.forEach(key => { cache[key] = null; delete inflight[key]; gen[key] = (gen[key] || 0) + 1; });
}

// 시트는 줄 끝의 빈 칸을 잘라서 돌려준다 — 그대로 다시 쓰면 그 칸은 덮어쓰지 않아 예전 값이 남으므로 칸 수를 맞춘다
function padRow(row, width){
  const out = row.slice(0, width);
  while (out.length < width) out.push("");
  return out;
}

// 표의 데이터 줄을 통째로 바꾼다 (firstRow행부터). 먼저 지우고 쓰면 쓰기가 실패했을 때 표가 빈 채로 남으므로,
// 새 내용을 먼저 덮어쓴 다음 남는 아랫줄만 지운다. oldCount: 지금 있는 데이터 줄 수(모르면 생략 — 아래를 끝까지 지운다)
async function replaceRows(sheets, title, lastCol, firstRow, rows, oldCount){
  const width = lastCol.charCodeAt(0) - 64; // "A" → 1
  if (rows.length){
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID, range: rng(title, `A${firstRow}`), valueInputOption: "RAW",
      requestBody: { values: rows.map(r => padRow(r, width)) },
    });
  }
  if (oldCount === undefined || oldCount > rows.length){
    try {
      await sheets.spreadsheets.values.clear({ spreadsheetId: SHEET_ID, range: rng(title, `A${firstRow + rows.length}:${lastCol}`) });
    } catch (err) {
      // 새 내용이 시트의 마지막 줄까지 찼으면 그 아래는 지울 줄이 없다
      if (!/exceeds grid limits/i.test((err && err.message) || "")) throw err;
    }
  }
}

/* ---------- Users ---------- */

function getUsers(){ return cached("users", SHORT_TTL_MS, readUsers); }
async function readUsers(){
  const sheets = await client();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: rng("Users", "A2:E") });
  const data = (res.data.values || []).map(r => ({
    name: r[0], passwordHash: r[1], nickname: r[2] || "", status: r[3], role: r[4],
  }));
  return data;
}

async function addUser(user){
  const sheets = await client();
  await appendRows(sheets, "Users", [[user.name, user.passwordHash, user.nickname || "", user.status, user.role]]);
  cacheClear("users");
}

async function updateUser(name, patch){
  const sheets = await client();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: rng("Users", "A2:E") });
  const rows = res.data.values || [];
  const idx = rows.findIndex(r => r[0] === name);
  if (idx === -1) return false;
  const row = rows[idx];
  const sheetRow = idx + 2; // 1행은 헤더 → 데이터는 2행부터
  const updated = [
    name,
    row[1],
    patch.nickname !== undefined ? patch.nickname : (row[2] || ""),
    patch.status !== undefined ? patch.status : row[3],
    patch.role !== undefined ? patch.role : row[4],
  ];
  await sheets.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: rng("Users", `A${sheetRow}:E${sheetRow}`),
    valueInputOption: "RAW",
    requestBody: { values: [updated] },
  });
  cacheClear("users");
  return true;
}

async function removeUser(name){
  const sheets = await client();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: rng("Users", "A2:A") });
  const rows = (res.data.values || []).flat();
  const idx = rows.indexOf(name);
  if (idx === -1) return false;
  await deleteDataRow(sheets, "Users", idx);
  cacheClear("users");
  return true;
}

// 관리자가 지정한 순서대로 회원 행을 재배열 (전체 회원/현황 화면 정렬 순서에 그대로 반영됨)
async function reorderUsers(orderedNames){
  const sheets = await client();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: rng("Users", "A2:E") });
  const rows = res.data.values || [];
  const byName = new Map(rows.map(r => [r[0], r]));
  const reordered = orderedNames.map(name => byName.get(name)).filter(Boolean);
  const moved = new Set(reordered.map(r => r[0])); // 같은 이름이 두 번 와도 한 번만
  const remaining = rows.filter(r => !moved.has(r[0]));
  const allRows = [...new Set(reordered), ...remaining];
  await replaceRows(sheets, "Users", "E", 2, allRows, rows.length);
  cacheClear("users");
}

/* ---------- Submissions ---------- */

function getSubmissions(){ return cached("submissions", SHORT_TTL_MS, readSubmissions); }
async function readSubmissions(){
  const sheets = await client();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: rng("Submissions", "A2:E") });
  const data = (res.data.values || []).map(r => ({
    name: r[0], dayIndex: r[1] === "" || r[1] == null ? null : Number(r[1]), at: r[2],
    book: r[3] || "", chapter: r[4] ? Number(r[4]) : 0,
  }));
  return data;
}

let subHeaderDone = false;
async function addSubmission(sub){
  const sheets = await client();
  await appendRows(sheets, "Submissions", [[sub.name, sub.dayIndex == null ? "" : sub.dayIndex, sub.at, sub.book || "", sub.chapter || ""]]);
  // 예전 시트에는 책·장 머리글이 없다 — 컨테이너마다 처음 한 번만 붙여 둔다
  if (!subHeaderDone){
    subHeaderDone = true;
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID, range: rng("Submissions", "D1:E1"), valueInputOption: "RAW", requestBody: { values: [["책", "장"]] },
    }).catch(() => { subHeaderDone = false; });
  }
  cacheClear("submissions");
}

/* ---------- Config ---------- */

// 설정은 거의 모든 요청이 읽는다 — 짧게 캐시 (바꾸면 바로 비운다)
function getConfig(){ return cached("config", SHORT_TTL_MS, readConfig); }
async function readConfig(){
  const sheets = await client();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: rng("Config", "A2:B") });
  const rows = res.data.values || [];
  const find = key => rows.find(r => r[0] === key);
  const startDateRow = find("start_date");
  const openUntilRow = find("open_until");
  const memoStartRow = find("memo_start_date");
  const memoChapterRow = find("memo_start_chapter");
  const memoStrictRow = find("memo_strict");
  const memoReviewOnRow = find("memo_review_on");
  const memoReviewerRow = find("memo_reviewer");
  const parseObj = row => { try { const o = JSON.parse((row && row[1]) || "{}"); return o && typeof o === "object" ? o : {}; } catch { return {}; } };
  return {
    pilsa_overrides: parseObj(find("pilsa_overrides")),
    memo_overrides: parseObj(find("memo_overrides")),
    memo_titles: normalizeMemoTitles(parseObj(find("memo_titles"))),
    start_date: startDateRow ? startDateRow[1] : "",
    // 관리자가 정한, 미리 입력을 허용하는 마지막 날짜. 비어있으면 클라이언트가 기본값(이번 주 토요일까지)을 적용한다
    open_until: openUntilRow ? openUntilRow[1] : "",
    // 계시록 암기 시작일/시작 장 — 이 날부터 시작 장 1절부터 한 절씩 자동 배정된다 (data.js getMemoVerseForDate)
    memo_start_date: memoStartRow ? memoStartRow[1] : "",
    memo_start_chapter: memoChapterRow ? memoChapterRow[1] : "",
    // 범위 암기 테스트 보호(전체화면 필수 등) — "0"이면 끔, 값이 없으면 켬
    memo_strict: memoStrictRow ? String(memoStrictRow[1]) : "",
    // 범위 암기 테스트를 채점자 한 명에게 보내는지 ("1"이면 켬, 기본은 끔)와 그 채점자 이름
    memo_review_on: memoReviewOnRow ? String(memoReviewOnRow[1]) : "",
    memo_reviewer: memoReviewerRow ? (memoReviewerRow[1] || "") : "",
  };
}

async function setConfig(patch){
  const sheets = await client();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: rng("Config", "A2:B") });
  const rows = res.data.values || [];

  const upserts = [];
  if (patch.start_date !== undefined) upserts.push(["start_date", patch.start_date]);
  if (patch.open_until !== undefined) upserts.push(["open_until", patch.open_until || ""]);
  if (patch.memo_start_date !== undefined) upserts.push(["memo_start_date", patch.memo_start_date || ""]);
  if (patch.memo_start_chapter !== undefined) upserts.push(["memo_start_chapter", patch.memo_start_chapter]);
  if (patch.memo_strict !== undefined) upserts.push(["memo_strict", patch.memo_strict ? "1" : "0"]);
  if (patch.memo_review_on !== undefined) upserts.push(["memo_review_on", patch.memo_review_on ? "1" : "0"]);
  if (patch.memo_reviewer !== undefined) upserts.push(["memo_reviewer", patch.memo_reviewer || ""]);
  if (patch.pilsa_overrides !== undefined) upserts.push(["pilsa_overrides", JSON.stringify(patch.pilsa_overrides || {})]);
  if (patch.memo_overrides !== undefined) upserts.push(["memo_overrides", JSON.stringify(patch.memo_overrides || {})]);
  if (patch.memo_titles !== undefined) upserts.push(["memo_titles", JSON.stringify(patch.memo_titles || {})]);

  for (const [key, value] of upserts){
    const idx = rows.findIndex(r => r[0] === key);
    if (idx === -1){
      await appendRows(sheets, "Config", [[key, value]]);
      rows.push([key, value]); // 이번 호출 안에서 다음 upsert가 같은 키를 또 append하지 않도록 로컬 상태도 갱신
    } else {
      const sheetRow = idx + 2; // 1행은 헤더 → 데이터는 2행부터
      await sheets.spreadsheets.values.update({
        spreadsheetId: SHEET_ID, range: rng("Config", `A${sheetRow}:B${sheetRow}`), valueInputOption: "RAW", requestBody: { values: [[key, value]] },
      });
      rows[idx] = [key, value];
    }
  }
  cacheClear("config");
}

// 배정 달력에서 날짜 하나의 개수를 바꾼다 — kind: "pilsa" | "memo", count: 0~5 또는 null(기본대로)
async function setScheduleOverride(kind, date, count){
  cacheClear("config"); // 고치기 전에는 늘 새로 읽는다 (다른 서버에서 바꾼 것을 덮어쓰지 않게)
  const key = kind === "memo" ? "memo_overrides" : "pilsa_overrides";
  const all = { ...(await getConfig())[key] };
  if (count === null) delete all[date]; else all[date] = count;
  await setConfig({ [key]: all });
  return all;
}

// 계시록 장 제목 — 보낸 장만 바꾼다 (빈 목록이면 지운다). titles: { [장]: [{ from, to, text }] }
async function setMemoTitles(titles){
  cacheClear("config"); // 고치기 전에는 늘 새로 읽는다
  const all = { ...(await getConfig()).memo_titles };
  Object.entries(titles).forEach(([ch, list]) => { if (list.length) all[ch] = list; else delete all[ch]; });
  await setConfig({ memo_titles: all });
  return all;
}

/* ---------- Chapters (관리자가 입력하는 필사 원문) ---------- */

// 절 하나하나가 아니라 Chapters 표 전체를 캐시한다 — 회원이 각자 다른 책/장을 열어도
// (관리자가 방금 저장한 게 아닌 이상) 한 번 읽은 원문으로 돌려막을 수 있기 때문
function getChaptersRaw(){
  return cached("chapters", CONTENT_TTL_MS, async () => {
    const sheets = await client();
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: rng("Chapters", "A2:D") });
    return res.data.values || [];
  });
}

async function getChapterVerses(book, chapter){
  const rows = await getChaptersRaw();
  return rows
    .filter(r => r[0] === book && Number(r[1]) === chapter)
    .map(r => ({ verse: Number(r[2]), text: r[3] || "" }))
    .sort((a, b) => a.verse - b.verse);
}

// 책·장마다 저장된 절이 몇 개인지 (관리자 본문 입력 화면에서 아직 안 넣은 장을 찾는 데 씀)
// 반환: [{ book, chapter, verses }]
async function getChapterCounts(){
  const rows = await getChaptersRaw();
  const counts = new Map();
  rows.forEach(r => {
    if (!r[0]) return;
    const key = r[0] + "|" + Number(r[1]);
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return [...counts].map(([key, verses]) => {
    const [book, chapter] = key.split("|");
    return { book, chapter: Number(chapter), verses };
  });
}

// 해당 책/장의 기존 절을 전부 지우고 새로 저장 (부분 수정이 아니라 통째로 교체)
async function setChapterVerses(book, chapter, verses){
  const sheets = await client();
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: rng("Chapters", "A2:D") });
  const rows = res.data.values || [];
  const remaining = rows.filter(r => !(r[0] === book && Number(r[1]) === chapter));
  const newRows = verses.map(v => [book, chapter, v.verse, v.content]);
  const allRows = [...remaining, ...newRows];

  await replaceRows(sheets, "Chapters", "D", 2, allRows, rows.length);
  cacheClear("chapters");
}

/* ---------- 계시록 암기 (Memorize) ---------- */

// 암기 기능을 나중에 추가했기 때문에 기존 스프레드시트에는 이 탭이 없다 —
// 읽을 때 탭이 없으면 빈 것으로 취급하고, 처음 쓸 때 탭과 헤더를 자동으로 만든다.
const MEMO_SHEETS = {
  Memorize: ["이름", "장", "절", "완료", "시각"],
  MemoTests: ["이름", "제출시각", "장", "시작절", "끝절", "답안", "보냄", "확인", "범위"],
  MemoPractice: ["이름", "제출시각", "장", "시작절", "끝절", "답안", "보냄", "확인", "범위"],
  GachaSets: ["번호", "이름"],
  GachaItems: ["종류", "항목", "뽑기번호"],
  GachaTokens: ["이름", "남은 횟수", "뽑기번호"],
  GachaLog: ["이름", "시각", "항목", "종류", "뽑기 이름", "사용"],
  Quotes: ["번호", "내용", "출처"],
  Posts: ["번호", "이름", "익명", "내용", "시각"],
  Comments: ["번호", "글번호", "이름", "익명", "내용", "시각"],
  Reactions: ["글번호", "이름", "표현", "켬", "시각"],
};

function isMissingSheetError(err){
  return /Unable to parse range/i.test((err && err.message) || "");
}

async function ensureSheet(sheets, title){
  try {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: { requests: [{ addSheet: { properties: { title: tabTitle(title) } } }] },
    });
  } catch (err) {
    // 동시에 들어온 다른 요청이 방금 먼저 만들었을 수 있다 — 그 경우만 그냥 넘어간다
    if (!/already exists/i.test((err && err.message) || "")) throw err;
  }
  await sheets.spreadsheets.values.update({
    spreadsheetId: SHEET_ID, range: rng(title, `A1`), valueInputOption: "RAW",
    requestBody: { values: [MEMO_SHEETS[title]] },
  });
}

/* ---------- 새 줄 붙이기 ----------
   예전에는 values.append를 썼는데, 이 기능은 범위 안에서 "표"를 알아서 찾아 그 표의 첫 열부터 이어 쓴다.
   시트에서 어떤 줄의 앞쪽 칸만 지우는 식으로 손대면 표가 G열 같은 데서 시작하는 걸로 잘못 잡혀서,
   새 기록이 A열이 아니라 엉뚱한 열에 붙는다. 그러면 저장은 "성공"인데 이름 칸(A열)이 비어 아무 데서도 안 보였다.
   appendCells는 늘 "데이터가 있는 마지막 줄 다음 줄의 A열"부터 쓰므로 그런 일이 없다. */
const sheetIds = new Map(); // 탭 이름 → sheetId (컨테이너가 살아 있는 동안 기억)
async function sheetIdOf(sheets, key, refresh){
  const title = tabTitle(key);
  if (refresh || !sheetIds.has(title)){
    const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID, fields: "sheets.properties(sheetId,title)" });
    sheetIds.clear();
    meta.data.sheets.forEach(s => sheetIds.set(s.properties.title, s.properties.sheetId));
  }
  return sheetIds.get(title);
}
// 데이터 줄 하나(0번 = 2행)를 지운다
async function deleteDataRow(sheets, key, idx){
  const sheetId = await sheetIdOf(sheets, key, true);
  if (sheetId === undefined) throw new Error(`시트에 "${tabTitle(key)}" 탭이 없어요.`);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: { requests: [{ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: idx + 1, endIndex: idx + 2 } } }] },
  });
}
const toCell = v => typeof v === "number" && Number.isFinite(v)
  ? { userEnteredValue: { numberValue: v } }
  : { userEnteredValue: { stringValue: v == null ? "" : String(v) } }; // 문자열은 그대로 (=로 시작해도 수식이 되지 않음)
async function appendRows(sheets, title, rows){
  let id = await sheetIdOf(sheets, title);
  if (id === undefined) id = await sheetIdOf(sheets, title, true); // 그사이 누가 탭을 만들었을 수 있다
  if (id === undefined){
    if (!MEMO_SHEETS[title]) throw new Error(`시트에 "${tabTitle(title)}" 탭이 없어요.`);
    await ensureSheet(sheets, title);
    id = await sheetIdOf(sheets, title, true);
  }
  const send = sheetId => sheets.spreadsheets.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: { requests: [{ appendCells: { sheetId, rows: rows.map(r => ({ values: r.map(toCell) })), fields: "userEnteredValue" } }] },
  });
  try { await send(id); }
  catch (err) {
    // 탭을 지웠다 다시 만들어서 번호가 바뀐 경우 — 번호를 새로 받아 한 번만 더
    const fresh = await sheetIdOf(sheets, title, true);
    if (fresh === undefined || fresh === id) throw err;
    await send(fresh);
  }
}

async function readMemoRows(sheets, range){
  try {
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range });
    return res.data.values || [];
  } catch (err) {
    if (isMissingSheetError(err)) return [];
    throw err;
  }
}

// 체크/해제를 행 수정·삭제가 아니라 기록 추가(append)로만 남기고, 같은 절은 맨 마지막 기록이
// 현재 상태다 — 여러 사람이 동시에 체크해도 서로의 행 위치를 건드리지 않아 꼬이지 않는다.
// 반환: { [이름]: ["장:절", ...] } (현재 체크되어 있는 절만)
function getMemoChecks(){ return cached("memoChecks", SHORT_TTL_MS, readMemoChecks); }
async function readMemoChecks(){
  const sheets = await client();
  const rows = await readMemoRows(sheets, rng("Memorize", "A2:E"));
  const sets = {};
  rows.forEach(r => {
    const name = r[0];
    if (!name) return;
    const key = `${Number(r[1])}:${Number(r[2])}`;
    sets[name] = sets[name] || new Set();
    if (String(r[3]) === "1") sets[name].add(key); else sets[name].delete(key);
  });
  const data = {};
  Object.keys(sets).forEach(name => { data[name] = [...sets[name]]; });
  return data;
}

async function setMemoCheck(name, chapter, verse, done){
  const sheets = await client();
  await appendRows(sheets, "Memorize", [[name, chapter, verse, done ? 1 : 0, new Date().toISOString()]]);
  cacheClear("memoChecks");
}

/* ---------- 범위 암기 기록 — 암기 시험(MemoTests) / 암기 테스트(MemoPractice) ---------- */
// 시험 모드에서 낸 "암기 시험"은 암기시험 탭, 시험 모드가 꺼졌을 때 채점한 "암기 테스트"는 암기테스트 탭에 따로 쌓는다.
// 두 탭의 열은 똑같다. kind: "exam" | "practice"
const memoTab = kind => kind === "practice" ? "MemoPractice" : "MemoTests";

// 반환: [{ name, at, chapter, from, to, answers: [{ verse, text }], sent, seen, kind }] — 탭마다 최근 것이 먼저
// (sent: 결과를 받은 시각, seen: 본인이 결과를 확인한 시각 — 없으면 "")
function getMemoTests(){
  return cached("memoTests", SHORT_TTL_MS, async () => {
    const sheets = await client();
    const [exam, practice] = await Promise.all([readMemoTestTab(sheets, "exam"), readMemoTestTab(sheets, "practice")]);
    return [...exam, ...practice];
  });
}
async function readMemoTestTab(sheets, kind){
  // 예전 방식(values.append)이 A열이 아닌 엉뚱한 열에 붙여 둔 기록도 찾아낸다 — 이름 다음 칸이 제출시각이면 그 자리부터를 한 줄로 본다
  const isTime = v => /^\d{4}-\d{2}-\d{2}T/.test(String(v || ""));
  const rows = (await readMemoRows(sheets, rng(memoTab(kind), "A2:Z"))).map(r => {
    if (r[0]) return r;
    const c = r.findIndex((v, k) => v && !isTime(v) && isTime(r[k + 1]));
    return c > 0 ? r.slice(c) : r;
  });
  return rows.filter(r => r[0]).map(r => {
    let answers = [], parts = null;
    try { answers = JSON.parse(r[5] || "[]"); } catch { /* 깨진 칸은 빈 답으로 */ }
    try { parts = r[8] ? JSON.parse(r[8]) : null; } catch { /* 깨진 칸은 한 장짜리로 */ }
    const test = { name: r[0], at: r[1], chapter: Number(r[2]), from: Number(r[3]), to: Number(r[4]), answers, sent: r[6] || "", seen: r[7] || "", kind };
    if (Array.isArray(parts) && parts.length > 1) test.parts = parts;
    return test;
  }).reverse();
}

// 채점자가 한 사람의 테스트 결과를 보냄 — 그 줄(이름 + 제출시각으로 찾음)의 "보냄"에 시각 기록. 반환: 찾았는지
async function markMemoTestSent(name, at){
  try {
    const sheets = await client();
    const rows = await readMemoRows(sheets, rng("MemoTests", "A2:B"));
    const idx = rows.findIndex(r => r[0] === name && r[1] === at);
    if (idx === -1) return false;
    const sheetRow = idx + 2;
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID, range: rng("MemoTests", `G${sheetRow}`), valueInputOption: "RAW",
      requestBody: { values: [[new Date().toISOString()]] },
    });
    return true;
  } finally { cacheClear("memoTests"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}

// 본인이 받은 결과 창을 닫으면 "확인"에 시각만 남긴다 (기록은 지우지 않음) — 결과를 받은 본인 줄만, 두 탭 모두
async function markMemoTestsSeen(name, ats){
  try {
    const sheets = await client();
    const now = new Date().toISOString();
    const data = [];
    for (const kind of ["exam", "practice"]){
      const rows = await readMemoRows(sheets, rng(memoTab(kind), "A2:H"));
      rows.forEach((r, i) => {
        if (r[0] !== name || !ats.includes(r[1]) || !r[6] || r[7]) return;
        data.push({ range: rng(memoTab(kind), `H${i + 2}`), values: [[now]] });
      });
    }
    if (data.length){ // 여러 줄이어도 한 번에 쓴다
      await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { valueInputOption: "RAW", data } });
    }
    return data.length;
  } finally { cacheClear("memoTests"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}

// 관리자: 기록 한 줄 지우기 (그 종류의 탭에서 이름 + 제출시각으로 찾음)
async function deleteMemoTest(name, at, kind){
  try {
    const sheets = await client();
    const rows = await readMemoRows(sheets, rng(memoTab(kind), "A2:B"));
    const idx = rows.findIndex(r => r[0] === name && r[1] === at);
    if (idx === -1) return false;
    await deleteDataRow(sheets, memoTab(kind), idx);
    return true;
  } finally { cacheClear("memoTests"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}

async function addMemoTest(test){
  try {
    const sheets = await client();
    const tab = memoTab(test.kind);
    await appendRows(sheets, tab, [[test.name, test.at, test.chapter, test.from, test.to, JSON.stringify(test.answers), test.sent || "", test.seen || "",
      test.parts && test.parts.length > 1 ? JSON.stringify(test.parts) : ""]]);
    // 정말 남았는지 다시 읽어 확인한다 — 남지 않았으면 "저장됨"이라고 거짓으로 알리지 않고 오류를 낸다
    const saved = await readMemoRows(sheets, rng(tab, "A2:B"));
    if (!saved.some(r => r[0] === test.name && r[1] === test.at)){
      throw new Error("기록이 시트에 저장되지 않았어요. 관리자에게 알려 주세요.");
    }
  } finally { cacheClear("memoTests"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}

/* ---------- 뽑기 (Gacha) ---------- */

// 탭이 없어서 실패하면 탭을 만들고 한 번 더 한다
async function withSheet(sheets, title, fn){
  try { return await fn(); }
  catch (err) {
    if (!isMissingSheetError(err)) throw err;
    await ensureSheet(sheets, title);
    return fn();
  }
}

const GACHA_TYPE_LABEL = { win: "당첨", pen: "벌칙", love: "사랑", lose: "꽝" };
const gachaTypeOf = label => label === "벌칙" ? "pen" : label === "사랑" ? "love" : label === "꽝" ? "lose" : "win";
const DEFAULT_GACHA_SET = "1"; // 뽑기 종류를 나누기 전에 만든 항목·기회는 모두 1번

// 표 전체를 머리글부터 다시 쓴다 (줄을 지우거나 끼워 넣을 때)
async function rewriteSheet(sheets, title, lastCol, rows){
  await withSheet(sheets, title, () => replaceRows(sheets, title, lastCol, 1, [MEMO_SHEETS[title], ...rows]));
}

// 반환: [{ id, name }]
async function getGachaSets(){
  const rows = await cached("gachaSets", SHORT_TTL_MS, async () => (await readMemoRows(await client(), rng("GachaSets", "A2:B"))).filter(r => r[0]));
  if (!rows.length) return [{ id: DEFAULT_GACHA_SET, name: "기본" }];
  return rows.map(r => ({ id: String(r[0]), name: String(r[1] || "") }));
}
async function saveGachaSets(sets){
  try {
    const sheets = await client();
    await rewriteSheet(sheets, "GachaSets", "B", sets.map(x => [x.id, x.name]));
  } finally { cacheClear("gachaSets"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}
// 뽑기 하나 추가 — 표에 이미 뽑기가 적혀 있으면 한 줄만 붙인다 (표가 비어 있으면 "기본"까지 함께 적는다)
async function addGachaSet(set){
  try {
    cacheClear("gachaSets"); // 고치기 전엔 새로 읽는다
    const sheets = await client();
    const rows = (await readMemoRows(sheets, rng("GachaSets", "A2:B"))).filter(r => r[0]);
    if (!rows.length){ await saveGachaSets([...(await getGachaSets()), set]); return; }
    await appendRows(sheets, "GachaSets", [[set.id, set.name]]);
  } finally { cacheClear("gachaSets"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}

// 반환: [{ set, type: "win" | "pen", text }]
async function getGachaItems(){
  const rows = await cached("gachaItems", SHORT_TTL_MS, async () => readMemoRows(await client(), rng("GachaItems", "A2:C")));
  return rows.filter(r => r[1]).map(r => ({ set: String(r[2] || DEFAULT_GACHA_SET), type: gachaTypeOf(r[0]), text: String(r[1]) }));
}

// 한 뽑기의 항목 목록을 통째로 바꾼다 (다른 뽑기의 항목은 그대로)
async function setGachaItems(setId, items){
  try {
    cacheClear("gachaItems"); // 고치기 전엔 새로 읽는다
    const sheets = await client();
    const all = await getGachaItems();
    const rows = [];
    // 뽑기 순서대로 묶어서 쓴다 — 바꾸는 뽑기는 원래 자리에, 처음이면 맨 뒤에
    const order = [...new Set([...all.map(it => it.set), setId])];
    for (const id of order){
      const list = id === setId ? items : all.filter(it => it.set === id);
      list.forEach(it => rows.push([GACHA_TYPE_LABEL[it.type], it.text, id]));
    }
    await rewriteSheet(sheets, "GachaItems", "C", rows);
  } finally { cacheClear("gachaItems"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}

// 반환: { [뽑기번호]: { [이름]: 남은 횟수 } }
// fresh: 뽑기처럼 남은 기회를 줄이기 직전에는 캐시 없이 새로 읽는다
async function getGachaTokens({ fresh } = {}){
  if (fresh) cacheClear("gachaTokens");
  const rows = await cached("gachaTokens", SHORT_TTL_MS, async () => readMemoRows(await client(), rng("GachaTokens", "A2:C")));
  const map = {};
  // 같은 이름이 여러 줄이면 첫 줄 기준 (setGachaTokens가 모든 줄을 같은 값으로 맞춘다)
  rows.forEach(r => {
    if (!r[0]) return;
    const set = String(r[2] || DEFAULT_GACHA_SET);
    map[set] = map[set] || {};
    if (!(r[0] in map[set])) map[set][r[0]] = Math.max(0, parseInt(r[1], 10) || 0);
  });
  return map;
}

async function setGachaTokens(setId, name, count){
  try {
    const sheets = await client();
    const rows = await readMemoRows(sheets, rng("GachaTokens", "A2:C"));
    const idxs = rows.map((r, i) => r[0] === name && String(r[2] || DEFAULT_GACHA_SET) === setId ? i : -1).filter(i => i >= 0);
    if (!idxs.length){
      await appendRows(sheets, "GachaTokens", [[name, count, setId]]);
      return;
    }
    // 동시에 들어온 요청 때문에 같은 이름이 두 줄 이상 생겼을 수 있다 — 전부 같은 값으로 맞춘다
    for (const idx of idxs){
      await sheets.spreadsheets.values.update({
        spreadsheetId: SHEET_ID, range: rng("GachaTokens", `B${idx + 2}:C${idx + 2}`), valueInputOption: "RAW", requestBody: { values: [[count, setId]] },
      });
    }
  } finally { cacheClear("gachaTokens"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}

// 뽑기 하나를 없앤다 — 그 뽑기의 항목과 회원별 기회도 함께 (뽑은 기록은 남김)
async function deleteGachaSet(setId){
  try {
    cacheClear("gachaSets", "gachaItems", "gachaTokens"); // 고치기 전엔 새로 읽는다
    const sheets = await client();
    const [sets, items, tokenRows] = await Promise.all([
      getGachaSets(), getGachaItems(), readMemoRows(sheets, rng("GachaTokens", "A2:C")),
    ]);
    // 서로 다른 탭이라 한꺼번에 고쳐도 된다
    await Promise.all([
      saveGachaSets(sets.filter(x => x.id !== setId)),
      rewriteSheet(sheets, "GachaItems", "C",
        items.filter(it => it.set !== setId).map(it => [GACHA_TYPE_LABEL[it.type], it.text, it.set])),
      rewriteSheet(sheets, "GachaTokens", "C",
        tokenRows.filter(r => r[0] && String(r[2] || DEFAULT_GACHA_SET) !== setId).map(r => [r[0], r[1], String(r[2] || DEFAULT_GACHA_SET)])),
    ]);
  } finally { cacheClear("gachaSets", "gachaItems", "gachaTokens"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}

async function addGachaLog(entry){
  try {
    const sheets = await client();
    await appendRows(sheets, "GachaLog", [[entry.name, entry.at, entry.text, GACHA_TYPE_LABEL[entry.type], entry.setName || ""]]);
  } finally { cacheClear("gachaLog"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}

// 반환: [{ name, at, text, type, setName, used }] — 최근 것이 먼저 (used: 사용 처리한 시각, 안 했으면 "")
async function getGachaLog(limit = 50){
  const rows = await cached("gachaLog", SHORT_TTL_MS, async () => readMemoRows(await client(), rng("GachaLog", "A2:F")));
  return rows.filter(r => r[0]).slice(-limit).reverse()
    .map(r => ({ name: r[0], at: r[1], text: r[2] || "", type: gachaTypeOf(r[3]), setName: r[4] || "", used: r[5] || "" }));
}

// 뽑은 기록을 사용함 / 안 함으로 표시 (이름 + 시각으로 찾음)
async function setGachaLogUsed(name, at, used){
  try {
    const sheets = await client();
    const rows = await readMemoRows(sheets, rng("GachaLog", "A2:B"));
    const idx = rows.findIndex(r => r[0] === name && r[1] === at);
    if (idx === -1) return false;
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID, range: rng("GachaLog", `F${idx + 2}`), valueInputOption: "RAW",
      requestBody: { values: [[used ? new Date().toISOString() : ""]] },
    });
    return true;
  } finally { cacheClear("gachaLog"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}

// 뽑은 기록 한 줄 지우기 (이름 + 시각으로 찾음)
async function deleteGachaLog(name, at){
  try {
    const sheets = await client();
    const rows = await readMemoRows(sheets, rng("GachaLog", "A2:B"));
    const idx = rows.findIndex(r => r[0] === name && r[1] === at);
    if (idx === -1) return false;
    await deleteDataRow(sheets, "GachaLog", idx);
    return true;
  } finally { cacheClear("gachaLog"); } // 쓰고 나면 (중간에 돌아가도) 담아 둔 것을 비운다
}


/* ---------- 홈: 어록 · 게시판 ---------- */
// 탭은 처음 쓸 때 자동으로 만든다 (읽을 때 없으면 빈 것으로 본다)
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

async function getQuotes(){
  const sheets = await client();
  return (await readMemoRows(sheets, rng("Quotes", "A2:C")))
    .filter(r => r[0] && r[1])
    .map(r => ({ id: String(r[0]), text: String(r[1]), source: String(r[2] || "") }));
}
async function addQuote(text, source){
  const sheets = await client();
  const id = newId();
  await appendRows(sheets, "Quotes", [[id, text, source || ""]]);
  return id;
}
// 번호(A열)로 줄을 찾아 지운다
async function deleteRowById(key, lastCol, id, col = 0){
  const sheets = await client();
  const rows = await readMemoRows(sheets, rng(key, `A2:${lastCol}`));
  const idx = rows.findIndex(r => String(r[col]) === String(id));
  if (idx === -1) return null;
  await deleteDataRow(sheets, key, idx);
  return rows[idx];
}
const deleteQuote = id => deleteRowById("Quotes", "C", id);

// 게시판은 여러 사람이 자주 읽으니 아주 짧게만 캐시한다 (쓰면 바로 비운다)
const BOARD_TTL_MS = 8 * 1000;
function getBoard(){ return cached("board", BOARD_TTL_MS, readBoard); }
async function readBoard(){
  const sheets = await client();
  const [p, c, r] = await Promise.all([
    readMemoRows(sheets, rng("Posts", "A2:E")),
    readMemoRows(sheets, rng("Comments", "A2:F")),
    readMemoRows(sheets, rng("Reactions", "A2:E")),
  ]);
  const posts = p.filter(x => x[0]).map(x => ({ id: String(x[0]), name: x[1] || "", anonymous: x[2] === "1", text: x[3] || "", at: x[4] || "" }));
  const comments = c.filter(x => x[0]).map(x => ({ id: String(x[0]), postId: String(x[1]), name: x[2] || "", anonymous: x[3] === "1", text: x[4] || "", at: x[5] || "" }));
  // 같은 (글, 사람, 표현)은 맨 마지막 기록이 지금 상태
  const state = new Map();
  r.filter(x => x[0]).forEach(x => state.set(`${x[0]}\u0000${x[1]}\u0000${x[2]}`, { postId: String(x[0]), name: x[1], emoji: x[2], on: x[3] === "1" }));
  const reactions = [...state.values()].filter(x => x.on);
  const data = { posts, comments, reactions };
  return data;
}
async function addPost({ name, anonymous, text }){
  const sheets = await client();
  const id = newId();
  await appendRows(sheets, "Posts", [[id, name, anonymous ? "1" : "", text, new Date().toISOString()]]);
  cacheClear("board");
  return id;
}
async function deletePost(id){
  const row = await deleteRowById("Posts", "E", id);
  cacheClear("board");
  return row && { id: String(row[0]), name: row[1] };
}
async function getPostOwner(id){
  const { posts } = await getBoard();
  return posts.find(p => p.id === String(id)) || null;
}
async function addComment({ postId, name, anonymous, text }){
  const sheets = await client();
  const id = newId();
  await appendRows(sheets, "Comments", [[id, String(postId), name, anonymous ? "1" : "", text, new Date().toISOString()]]);
  cacheClear("board");
  return id;
}
async function deleteComment(id){
  const row = await deleteRowById("Comments", "F", id);
  cacheClear("board");
  return row && { id: String(row[0]), name: row[2] };
}
async function setReaction({ postId, name, emoji, on }){
  const sheets = await client();
  await appendRows(sheets, "Reactions", [[String(postId), name, emoji, on ? "1" : "0", new Date().toISOString()]]);
  cacheClear("board");
}

module.exports = {
  getUsers, addUser, updateUser, removeUser, reorderUsers,
  getSubmissions, addSubmission,
  getConfig, setConfig, setScheduleOverride, setMemoTitles,
  getChapterVerses, setChapterVerses, getChapterCounts,
  getMemoChecks, setMemoCheck,
  getMemoTests, addMemoTest, markMemoTestSent, markMemoTestsSeen, deleteMemoTest,
  getGachaSets, saveGachaSets, addGachaSet, deleteGachaSet,
  getGachaItems, setGachaItems, getGachaTokens, setGachaTokens, addGachaLog, getGachaLog, deleteGachaLog, setGachaLogUsed,
  getQuotes, addQuote, deleteQuote,
  getBoard, addPost, deletePost, getPostOwner, addComment, deleteComment, setReaction,
};
