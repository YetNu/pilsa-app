const store = require("./_store");
const { requireUser, requireAdmin } = require("./_auth");
const { endpoint, actions, fail } = require("./_http");
const { MISTAKE, mistakeCanDone } = require("../../public/js/data");

// 오답노트 — 관리자가 단원마다 연습 날짜별로 적고, 단원은 자기 기록만 본다.
// GET → 내 기록 { days, songs },  GET ?admin=1 → { users, songs },  GET ?name=<이름> → 그 단원의 기록 (둘 다 관리자)
// POST (관리자) save { name, date, items } · addSong { name } · renameSong { id, name } · deleteSong { id }
// 구글 시트의 "오답기록"·"오답공연곡" 탭에 저장한다 (_store.js)
//   days = [{ date, items: { "구간|세부 항목": { type, lv, st, memo } } }] (최근 날짜부터),  songs = [{ id, name }]
// 공연동작의 세부 항목은 곡 번호라서 이름을 바꿔도 기록이 이어진다. 곡을 지우면 목록에서만 빠지고 기록은 남는다
const MAX_SONGS = 50, MAX_NAME = 60, MAX_MEMO = 500;
const approved = async () => (await store.getUsers()).filter(u => u.status === "approved").map(u => u.name);

const isDate = d => { const t = /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + "T00:00:00Z"); return !!t && !isNaN(t) && t.toISOString().slice(0, 10) === d; };
function cleanItem(key, o, songs){
  const [part, detail, extra] = key.split("|"), bad = () => fail(400, "잘못된 기록이에요. 새로고침 후 다시 해주세요.");
  const details = part === MISTAKE.SONG ? songs.map(s => s.id) : Object.hasOwn(MISTAKE.DETAIL, part) ? MISTAKE.DETAIL[part] : [];
  if (extra !== undefined || !details.includes(detail) || !o || !Array.isArray(o.type)) bad();
  const item = { type: MISTAKE.TYPE.filter(t => o.type.includes(t)), lv: o.lv || "", st: o.st, memo: String(o.memo || "").trim() };
  if (item.type.length !== o.type.length || (item.lv && !MISTAKE.LV.includes(item.lv)) || !MISTAKE.ST.some(([v]) => v === item.st)) bad();
  if (item.memo.length > MAX_MEMO) fail(400, `특이사항은 ${MAX_MEMO}자까지 쓸 수 있어요.`);
  if (item.st === "done" && !mistakeCanDone(item)) fail(400, "실수가 남아 있으면 교정 완료로 둘 수 없어요.");
  return item;
}
function cleanName(songs, name){
  const n = typeof name === "string" ? name.trim().slice(0, MAX_NAME) : "";
  if (!n) fail(400, "공연곡 이름을 적어 주세요.");
  if (songs.some(s => s.name === n)) fail(400, "이미 있는 이름이에요.");
  return n;
}

const freshSongs = async () => { await store.freshMistakes(); return store.getMistakeSongs(); };
const gone = () => fail(404, "이미 지워진 공연곡이에요.");

const post = actions(requireAdmin, {
  // 그날 기록이 있으면 보낸 항목만 바꾸고 나머지는 그대로 둔다
  async save(me, { name, date, items }){
    if (!(await approved()).includes(name)) fail(404, "단원을 찾을 수 없어요.");
    if (!isDate(date)) fail(400, "연습 일자를 확인해 주세요.");
    const songs = await freshSongs();
    const clean = Object.fromEntries(Object.entries(items || {}).map(([k, o]) => [k, cleanItem(k, o, songs)]));
    if (!Object.keys(clean).length) fail(400, "저장할 기록이 없어요.");
    const updated = await store.saveMistakes(name, date, clean);
    return { days: await store.getMistakes(name), updated };
  },
  async addSong(me, { name }){
    const songs = await freshSongs();
    if (songs.length >= MAX_SONGS) fail(400, `공연곡은 ${MAX_SONGS}개까지 넣을 수 있어요.`);
    await store.addMistakeSong("s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), cleanName(songs, name));
    return { songs: await store.getMistakeSongs() };
  },
  async renameSong(me, { id, name }){
    const songs = await freshSongs();
    if (!songs.some(s => s.id === id)) gone();
    if (!(await store.renameMistakeSong(id, cleanName(songs.filter(s => s.id !== id), name)))) gone();
    return { songs: await store.getMistakeSongs() };
  },
  async deleteSong(me, { id }){
    await freshSongs();
    if (!(await store.deleteMistakeSong(id))) gone();
    return { songs: await store.getMistakeSongs() };
  },
});

exports.handler = endpoint({
  async GET(event){
    const q = event.queryStringParameters || {}, forAdmin = q.admin || q.name;
    const me = await (forAdmin ? requireAdmin : requireUser)(event);
    if (q.admin) return { users: await approved(), songs: await store.getMistakeSongs() };
    if (q.name) return { days: await store.getMistakes(q.name) };
    return { days: await store.getMistakes(me.name), songs: await store.getMistakeSongs() };
  },
  POST: post,
});
