/* ===========================================================
   서신서 순서 (로마서 → 유다서), 개역한글 기준 장 수
   실제 서비스에서는 이 목록 순서대로 하루 1장씩 자동 배정됩니다.
   =========================================================== */
const EPISTLES = [
  { book: "로마서",     chapters: 16 },
  { book: "고린도전서", chapters: 16 },
  { book: "고린도후서", chapters: 13 },
  { book: "갈라디아서", chapters: 6 },
  { book: "에베소서",   chapters: 6 },
  { book: "빌립보서",   chapters: 4 },
  { book: "골로새서",   chapters: 4 },
  { book: "데살로니가전서", chapters: 5 },
  { book: "데살로니가후서", chapters: 3 },
  { book: "디모데전서", chapters: 6 },
  { book: "디모데후서", chapters: 4 },
  { book: "디도서",     chapters: 3 },
  { book: "빌레몬서",   chapters: 1 },
  { book: "히브리서",   chapters: 13 },
  { book: "야고보서",   chapters: 5 },
  { book: "베드로전서", chapters: 5 },
  { book: "베드로후서", chapters: 3 },
  { book: "요한1서",    chapters: 5 },
  { book: "요한2서",    chapters: 1 },
  { book: "요한3서",    chapters: 1 },
  { book: "유다서",     chapters: 1 },
];

/* 서신서를 다 쓴 뒤 이어서 쓸 신약의 나머지 책 (2026-12 추가) — 유다서 다음부터 이 순서로 배정된다.
   요한계시록은 필사하지 않는다 (암기만 — 본문 입력 목록에는 따로 넣는다).
   맨 뒤에 붙였으므로 이미 낸 필사 기록(몇 번째 장인지 = dayIndex)은 그대로 맞는다 */
const MORE_NT_BOOKS = [
  { book: "마태복음",   chapters: 28 },
  { book: "마가복음",   chapters: 16 },
  { book: "누가복음",   chapters: 24 },
  { book: "요한복음",   chapters: 21 },
  { book: "사도행전",   chapters: 28 },
];
/* 필사하는 책 전체 (배정 순서) */
const PILSA_BOOKS = [...EPISTLES, ...MORE_NT_BOOKS];

/* 전체 (책, 장) 순서를 1차원 리스트로 펼침 */
function buildChapterSequence(){
  const seq = [];
  PILSA_BOOKS.forEach(({ book, chapters }) => {
    for (let c = 1; c <= chapters; c++) seq.push({ book, chapter: c });
  });
  return seq; // 서신서 121장 + 복음서·사도행전 117장 = 238장
}
const CHAPTER_SEQUENCE = buildChapterSequence();

/* startDate(YYYY-MM-DD) 기준, index번째 날(0=시작일)에 배정되는 장을 반환 (하루 1장) */
function getAssignmentForDayIndex(dayIndex){
  const a = CHAPTER_SEQUENCE[dayIndex];
  return a ? [a] : [];
}

/* ---------- 날짜 ↔ dayIndex(= CHAPTER_SEQUENCE에서 몇 번째 장인지) ----------
   처음에는 시작일부터 매일(주말 포함) 1장씩이었는데, 2026-10-11(일)부터는 평일(월~금)에만
   1장씩(주 5장) 하기로 바꿨다. 이미 제출된 기록(Submissions의 dayIndex)은 "몇 번째 장"이라는
   뜻 그대로 유효해야 하므로, 전환일 이전 날짜는 예전처럼 달력 날짜 수로, 전환일부터는
   평일 수로 이어서 센다. (시작일 자체가 전환일 이후면 처음부터 평일만 센다) */
const PILSA_WEEKDAY_ONLY_FROM = "2026-10-11";
/* 2026-11-29(일)부터는 암기처럼 매일(주말 포함) 1장씩. 그 전 날짜는 위 규칙 그대로라 지난 배정은 바뀌지 않는다 */
const PILSA_DAILY_FROM = "2026-11-29";
/* 처음부터 정해 둔 "배정 안 함" 날짜 — 관리자 달력에 "제외"로 보인다 (달력에서 따로 개수를 정하면 그 값이 우선) */
const PILSA_FIXED_SKIPS = ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"];

// 배정 달력에서 바꾼 값으로 쓸 수 있는지 — 개수는 0~5, null은 기본대로
function isOverride(date, count){
  return /^\d{4}-\d{2}-\d{2}$/.test(String(date)) && (count === null || (Number.isInteger(count) && count >= 0 && count <= 5));
}
/* ---------- 날마다 몇 개씩 배정할지 바꾸기 (관리자 "필사 배정"·"암기 배정" 달력) ----------
   기본 규칙(위의 평일/매일 규칙)으로 그 날 1개 또는 0개가 배정되는데, 관리자가 날짜별로
   "배정 안 함(0)"이나 "2개, 3개…"로 바꿀 수 있다. 바꾼 값은 { "YYYY-MM-DD": 개수 } 로 Config에 저장되고,
   그 날을 빼면 다음 배정일부터 이어지고, 늘리면 그만큼 다음 날 배정이 당겨진다.
   (이미 낸 필사는 "몇 번째 장(dayIndex)"으로 저장돼 있어서, 날짜가 옮겨져도 기록은 그대로 그 장에 붙어 있다) */
let PILSA_OVERRIDES = {};
let MEMO_OVERRIDES = {};
function setPilsaOverrides(o){
  const fixed = Object.fromEntries(PILSA_FIXED_SKIPS.map(d => [d, 0]));
  PILSA_OVERRIDES = { ...fixed, ...(o && typeof o === "object" ? o : {}) };
}
setPilsaOverrides({});
function setMemoOverrides(o){ MEMO_OVERRIDES = o && typeof o === "object" ? o : {}; }

// 시작일부터 하루씩 걸으며 total개를 다 배정할 때까지의 일정표 { byDate: { 날짜: [첫 번호, 개수] }, dateOf: [번호 → 날짜] }
const scheduleCache = new Map();
function buildSchedule(kind, total, startDate, baseCount, overrides){
  const key = kind + "|" + startDate + "|" + JSON.stringify(overrides);
  if (scheduleCache.has(key)) return scheduleCache.get(key);
  const byDate = {}, dateOf = [];
  let idx = 0, date = startDate, guard = 0;
  while (idx < total && guard++ < 5000){
    const o = overrides[date];
    let c = Number.isInteger(o) && o >= 0 ? o : baseCount(date);
    c = Math.min(c, total - idx);
    if (c > 0){ byDate[date] = [idx, c]; for (let k = 0; k < c; k++) dateOf.push(date); }
    idx += c;
    date = addDays(date, 1);
  }
  const sched = { byDate, dateOf, last: dateOf[dateOf.length - 1] || startDate };
  if (scheduleCache.size > 20) scheduleCache.clear();
  scheduleCache.set(key, sched);
  return sched;
}
// 필사의 기본 규칙: 시작일이 전환일 전이면 전환일 전까지는 매일, 그 뒤로는 평일만 하루 1장,
// 2026-11-29부터는 다시 매일 하루 1장 (암기와 같음)
function pilsaBaseCount(startDate){
  const dailyPeriod = startDate < PILSA_WEEKDAY_ONLY_FROM;
  return date => date >= PILSA_DAILY_FROM ? 1
    : (dailyPeriod && date < PILSA_WEEKDAY_ONLY_FROM) ? 1 : (isWeekend(date) ? 0 : 1);
}
function pilsaSchedule(startDate){
  return buildSchedule("pilsa", CHAPTER_SEQUENCE.length, startDate, pilsaBaseCount(startDate), PILSA_OVERRIDES);
}

/* 그 날짜에 배정된 장들의 dayIndex 목록 (없으면 빈 목록) */
function dateToDayIndices(dateStr, startDate){
  if (!startDate || dateStr < startDate) return [];
  const e = pilsaSchedule(startDate).byDate[dateStr];
  return e ? Array.from({ length: e[1] }, (_, k) => e[0] + k) : [];
}
/* ===========================================================
   계시록 암기 — 요한계시록 장별 절 수 (개역한글 기준, 총 404절)
   필사 배정(EPISTLES)과는 별개라서 따로 둔다. 본문 자체는 필사와 똑같이
   관리자가 "본문 입력"에서 Chapters 시트에 넣어둔 것을 쓴다.
   =========================================================== */
const REVELATION = {
  book: "요한계시록",
  verses: [20, 29, 22, 11, 14, 17, 17, 13, 21, 11, 19, 17, 18, 20, 8, 21, 18, 24, 21, 15, 27, 21],
};
const REVELATION_TOTAL_VERSES = REVELATION.verses.reduce((a, b) => a + b, 0);

/* ===========================================================
   성경 66권 (개역한글 기준 장 수) — 성경 목록 화면과 관리자 본문 입력에 쓴다.
   66권 모두 아무 장이나 골라 필사할 수 있다 (요한계시록도 필사 — 계시록 암기는 성경 목록 맨 아래에 따로).
   (날짜별 배정 순서는 위의 PILSA_BOOKS 그대로 — 이 목록과는 별개)
   =========================================================== */
const OLD_TESTAMENT = [
  ["창세기", 50], ["출애굽기", 40], ["레위기", 27], ["민수기", 36], ["신명기", 34],
  ["여호수아", 24], ["사사기", 21], ["룻기", 4], ["사무엘상", 31], ["사무엘하", 24],
  ["열왕기상", 22], ["열왕기하", 25], ["역대상", 29], ["역대하", 36], ["에스라", 10],
  ["느헤미야", 13], ["에스더", 10], ["욥기", 42], ["시편", 150], ["잠언", 31],
  ["전도서", 12], ["아가", 8], ["이사야", 66], ["예레미야", 52], ["예레미야애가", 5],
  ["에스겔", 48], ["다니엘", 12], ["호세아", 14], ["요엘", 3], ["아모스", 9],
  ["오바댜", 1], ["요나", 4], ["미가", 7], ["나훔", 3], ["하박국", 3],
  ["스바냐", 3], ["학개", 2], ["스가랴", 14], ["말라기", 4],
].map(([book, chapters]) => ({ book, chapters }));
/* 필사 목록(구약·신약 책갈피)에는 요한계시록을 넣지 않는다 — 요한계시록은 계시록 책갈피에서 암기만 */
const BIBLE_BOOKS = [...OLD_TESTAMENT, ...MORE_NT_BOOKS, ...EPISTLES];
function isPilsaChapter(book, chapter){
  const b = BIBLE_BOOKS.find(x => x.book === book);
  return !!b && Number.isInteger(chapter) && chapter >= 1 && chapter <= b.chapters;
}
/* (책, 장)이 날짜별 배정 순서에서 몇 번째 장인지 (배정에 없는 장이면 -1) */
function chapterSequenceIndex(book, chapter){
  return CHAPTER_SEQUENCE.findIndex(a => a.book === book && a.chapter === chapter);
}

/* 관리자 본문 입력의 책 목록 — 성경 순서 그대로 (창세기 → … → 요한계시록(암기용)) */
const CONTENT_BOOKS = [...BIBLE_BOOKS, { book: REVELATION.book, chapters: REVELATION.verses.length }];

function isValidRevelationVerse(chapter, verse){
  return Number.isInteger(chapter) && Number.isInteger(verse)
    && chapter >= 1 && chapter <= REVELATION.verses.length
    && verse >= 1 && verse <= REVELATION.verses[chapter - 1];
}

/* 장 제목을 붙이는 절 범위 [[첫 절, 끝 절]…] — 1장만 1~8절·9~20절 제목이 따로 있고, 나머지는 장마다 하나 */
function memoTitleRanges(chapter){
  return chapter === 1 ? [[1, 8], [9, 20]] : [[1, REVELATION.verses[chapter - 1]]];
}

/* 저장된 장 제목을 지금 모양 { [장]: [{ from, to, text }] } 으로 맞춘다.
   처음에는 { [장]: "제목" } (여러 개면 줄바꿈)으로 저장했으므로, 그 값은 그 장의 절 범위에 차례로 붙인다 */
function normalizeMemoTitles(titles){
  const out = {};
  Object.entries(titles && typeof titles === "object" ? titles : {}).forEach(([ch, v]) => {
    if (!isValidRevelationVerse(Number(ch), 1)) return;
    const ranges = memoTitleRanges(Number(ch));
    const list = typeof v === "string"
      ? v.split("\n").map(t => t.trim()).filter(Boolean).slice(0, ranges.length).map((text, i) => ({ from: ranges[i][0], to: ranges[i][1], text }))
      : Array.isArray(v) ? v.filter(t => t && t.text) : [];
    if (list.length) out[ch] = list;
  });
  return out;
}

/* 암기를 시작하는 장 — 관리자가 따로 정하지 않았을 때의 기본값 */
const MEMO_DEFAULT_START_CHAPTER = 9;

/* 1장 1절 → 22장 21절 순서로 펼친 전체 절 목록 */
const REVELATION_SEQUENCE = [];
REVELATION.verses.forEach((count, i) => {
  for (let v = 1; v <= count; v++) REVELATION_SEQUENCE.push({ chapter: i + 1, verse: v });
});

function isWeekend(dateStr){
  const [y, m, d] = dateStr.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 || dow === 6;
}

/* 암기는 처음에 평일(월~금)마다 한 절씩(주 5절)이었고, 2026-10-25(일)부터는 매일(일~토) 한 절씩이다.
   이미 지난 배정이 바뀌지 않도록, 전환일 전 날짜는 예전처럼 평일만 세고 전환일부터는 매일 센다.
   (암기 시작일 자체가 전환일 이후면 처음부터 매일 센다) */
const MEMO_DAILY_FROM = "2026-10-25";

/* 암기의 기본 규칙: 전환일 전까지는 평일만, 전환일부터는 매일 한 절 (시작일이 전환일 이후면 처음부터 매일) */
function memoBaseCount(startDate){
  return date => (startDate >= MEMO_DAILY_FROM || date >= MEMO_DAILY_FROM) ? 1 : (isWeekend(date) ? 0 : 1);
}
function memoSchedule(startDate){
  return buildSchedule("memo", REVELATION_SEQUENCE.length, startDate, memoBaseCount(startDate), MEMO_OVERRIDES);
}
/* 암기 시작일부터 순서대로 배정했을 때, 그 날짜에 외울 절 목록 (없는 날은 빈 목록).
   1장이 아닌 장부터 시작하면(기본 9장) 22장까지 간 뒤 1장으로 돌아와 시작 장 직전까지 — 그래야 전장을 다 돈다 */
function getMemoVersesForDate(dateStr, startDate, startChapter){
  if (!startDate || dateStr < startDate) return [];
  const e = memoSchedule(startDate).byDate[dateStr];
  if (!e) return [];
  const offset = Math.max(REVELATION_SEQUENCE.findIndex(v => v.chapter === (startChapter || MEMO_DEFAULT_START_CHAPTER)), 0);
  return Array.from({ length: e[1] }, (_, k) => REVELATION_SEQUENCE[(offset + e[0] + k) % REVELATION_SEQUENCE.length]);
}
/* 보이지 않는 문자(BOM, zero-width space 등)와 줄바꿈 없는 공백(NBSP), 중복 공백을
   정리해서 눈으로는 같아 보이는데 byte 단위로는 다른 텍스트 때문에 채점이 계속
   틀리게 나오는 걸 막는다. 서버(submit.js)와 클라이언트(실시간 오타 표시) 양쪽에서
   같은 기준으로 비교해야 하므로 여기 한 곳에만 둔다.
   (코드에 보이지 않는 문자를 그대로 적으면 알아보기 어려우니 항상 \uXXXX 코드값으로 표기) */
const INVISIBLE_CODE_POINTS = [
  0x200B, 0x200C, 0x200D, 0xFEFF, // ZWSP, ZWNJ, ZWJ, BOM
  0x200E, 0x200F, 0x202A, 0x202B, 0x202C, 0x202D, 0x202E, // 좌우 방향 제어문자
];
const INVISIBLE_CHARS_RE = new RegExp(
  "[" + INVISIBLE_CODE_POINTS.map(c => "\\u" + c.toString(16).padStart(4, "0")).join("") + "]", "g"
);
const NBSP_RE = new RegExp("\\u00A0", "g");

function normalizeVerseText(text){
  return (text || "")
    .replace(INVISIBLE_CHARS_RE, "")
    .replace(NBSP_RE, " ") // NBSP는 눈에 보이는 일반 공백으로 취급
    .replace(/\s+/g, " ")  // 중복 공백을 하나로
    .trim();
}

/* YYYY-MM-DD 문자열 유틸
   주의: toISOString()은 UTC 기준으로 변환하기 때문에, 한국(UTC+9)처럼 UTC보다 앞선
   시간대에서는 자정 근처(또는 addDays로 만든 로컬 자정 Date)에 하루가 밀려서 나오는
   버그가 있었다. 로컬 캘린더 기준 연/월/일을 직접 조합해서 항상 보이는 그대로의
   날짜가 나오게 한다. */
function toISODate(d){
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function addDays(dateStr, n){
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + n);
  return toISODate(d);
}

/* ===========================================================
   오답노트 — 실수 발생 구간과 세부 항목, 고르는 값 (화면과 서버가 함께 쓴다)
   공연동작의 세부 항목은 관리자가 넣는 공연곡이라 여기에는 없다
   =========================================================== */
const MISTAKE = {
  DETAIL: {
    "기본제식": ["좌향좌", "우향우", "좌로이동", "우로이동", "우로어깨총", "뒤로돌아", "앞으로가(제자리)", "공군경례"],
    "해군동작": ["아홉", "아홉투", "열둘", "열여섯", "사인조", "20계", "36계"],
    "공군1동작": ["십이-원", "십사-원", "십육-원", "십팔-원", "이십-원"],
    "공군2동작": ["십이-투", "십사-투", "십육-투", "십팔-투", "이십-투"],
    "공군3동작": ["십이-쓰리", "십사-쓰리", "십육-쓰리", "십팔-쓰리", "이십-쓰리"],
    "공연동작": [],
  },
  SONG: "공연동작",
  ST: [["pass", "통과"], ["fail", "불통과"]],
};

/* ---------- 관리 권한 ----------
   전체 관리자(회원 탭의 역할 admin)는 모두 할 수 있고, 나머지 회원에게는 아래 것을 하나씩 준다 (관리자 화면 "권한").
   [번호, 이름, 먼저 있어야 하는 권한]. 번호는 시트에 저장되므로 바꾸지 않는다. 서버가 늘 다시 확인하고, 화면은 보이는 것만 맞춘다 */
const PERMS = [
  ["오답노트", [["mistake.view", "기록 보기"], ["mistake.write", "기록 적기·고치기", "mistake.view"], ["mistake.delete", "기록 지우기", "mistake.view"],
    ["mistake.song", "공연곡 넣기·고치기", "mistake.view"], ["mistake.member", "표에 넣고 뺄 사람 정하기", "mistake.view"]]],
  ["암기", [["memo.result", "시험·테스트 결과 보기"], ["memo.resultDelete", "결과 지우기", "memo.result"], ["memo.mode", "시험 모드·테스트 보호"],
    ["memo.plan", "암기 배정"], ["memo.title", "장 제목"], ["memo.art", "퍼즐 그림"]]],
  ["필사", [["pilsa.text", "장별 본문"], ["pilsa.plan", "필사 배정"]]],
  ["뽑기", [["gacha.set", "뽑기 종류·항목"], ["gacha.token", "뽑기 기회 주기"], ["gacha.log", "뽑기 현황"]]],
  ["꾸미기", [["design", "책 디자인"], ["sticker", "이모티콘"]]],
  ["나눔", [["board.delete", "다른 사람 글·댓글 지우기"]]],
  ["회원", [["member.approve", "가입 승인·거절"], ["member.nick", "별명·순서"], ["member.active", "활성화·비활성화"]]],
];
const PERM_NEEDS = Object.fromEntries(PERMS.flatMap(([, list]) => list.map(([id, , needs]) => [id, needs || ""])));
// 아는 권한만, 먼저 있어야 하는 권한까지 채워서 늘 같은 차례로
function cleanPerms(list){
  const on = new Set((Array.isArray(list) ? list : []).filter(p => typeof p === "string" && Object.hasOwn(PERM_NEEDS, p)));
  [...on].forEach(p => { if (PERM_NEEDS[p]) on.add(PERM_NEEDS[p]); });
  return Object.keys(PERM_NEEDS).filter(p => on.has(p));
}
// 이 사람이 할 수 있는지 — 여러 개를 주면 하나라도 있으면 된다
const hasPerm = (user, ...perms) => !!user && (user.role === "admin" || perms.some(p => (user.perms || []).includes(p)));

/* Netlify Functions(Node)에서도 같은 배정/본문 로직을 재사용하기 위한 export
   (브라우저에서는 module이 없어 이 블록이 그냥 무시됨) */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    CHAPTER_SEQUENCE, BIBLE_BOOKS, REVELATION, MEMO_DEFAULT_START_CHAPTER,
    dateToDayIndices, getMemoVersesForDate, isOverride, isPilsaChapter, isValidRevelationVerse,
    memoTitleRanges, normalizeMemoTitles, normalizeVerseText, addDays, MISTAKE,
    PERMS, cleanPerms, hasPerm,
  };
}
