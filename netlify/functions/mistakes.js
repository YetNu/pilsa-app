const store = require("./_store");
const { requireUser, requirePerm, need, withPerm } = require("./_auth");
const { endpoint, actions, fail } = require("./_http");
const { MISTAKE } = require("../../public/js/data");

// 오답노트 — 단원이 평가 날짜별로 통과·불통과와 부족한 점을 직접 적고, 자기 기록만 본다. 관리자(또는 권한을 받은 사람)는 모든 단원의 기록을 똑같이 적고 지울 수 있다.
// GET → 내 기록 { days, songs },  GET ?admin=1 → { users, songs, all: { 이름: days (부족한 점은 빼고) } },  GET ?name=<이름> → 그 단원의 기록 (둘 다 관리자)
// POST save { name, date, items } · remove { name, date } (본인 것 또는 관리자) · addSong { name } · renameSong { id, name } · deleteSong { id } (관리자)
// 구글 시트의 "오답기록"·"오답공연곡" 탭에 저장한다 (_store.js)
//   days = [{ date, items: { "구간|세부 항목": { st, memo } } }] (최근 날짜부터),  songs = [{ id, name }]
// 공연동작의 세부 항목은 곡 번호라서 이름을 바꿔도 기록이 이어진다. 곡을 지우면 목록에서만 빠지고 기록은 남는다
const MAX_SONGS = 50, MAX_NAME = 60, MAX_MEMO = 500;
const approved = async () => (await store.getUsers()).filter(u => u.status === "approved").map(u => u.name);

const isDate = d => { const t = /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + "T00:00:00Z"); return !!t && !isNaN(t) && t.toISOString().slice(0, 10) === d; };
// 부족한 점을 보내지 않으면 적혀 있던 글을 그대로 둔다
function cleanItem(key, o, songs){
  const [part, detail, extra] = key.split("|"), bad = () => fail(400, "잘못된 기록이에요. 새로고침 후 다시 해주세요.");
  const details = part === MISTAKE.SONG ? songs.map(s => s.id) : Object.hasOwn(MISTAKE.DETAIL, part) ? MISTAKE.DETAIL[part] : [];
  if (extra !== undefined || !details.includes(detail) || !o || !MISTAKE.ST.some(([v]) => v === o.st)) bad();
  if (o.memo === undefined) return { st: o.st };
  const memo = String(o.memo).trim();
  if (memo.length > MAX_MEMO) fail(400, `부족한 점은 ${MAX_MEMO}자까지 쓸 수 있어요.`);
  return { st: o.st, memo };
}
function cleanName(songs, name){
  const n = typeof name === "string" ? name.trim().slice(0, MAX_NAME) : "";
  if (!n) fail(400, "공연곡 이름을 적어 주세요.");
  if (songs.some(s => s.name === n)) fail(400, "이미 있는 이름이에요.");
  return n;
}

const freshSongs = async () => { await store.freshMistakes(); return store.getMistakeSongs(); };
// 전체 현황에는 통과·불통과만 — 글까지 보내면 기록이 쌓일수록 무거워진다
const noMemo = days => days.map(d => ({ date: d.date, items: Object.fromEntries(Object.entries(d.items).map(([k, o]) => [k, { st: o.st }])) }));
const gone = () => fail(404, "이미 지워진 공연곡이에요.");

const post = actions(requireUser, {
  // 그날 기록이 있으면 보낸 항목만 바꾸고 나머지는 그대로 둔다
  async save(me, { name, date, items }){
    if (name !== me.name) need(me, "mistake.write");
    if (!(await approved()).includes(name)) fail(404, "단원을 찾을 수 없어요.");
    if (!isDate(date)) fail(400, "평가 일자를 확인해 주세요.");
    const songs = await freshSongs();
    const clean = Object.fromEntries(Object.entries(items || {}).map(([k, o]) => [k, cleanItem(k, o, songs)]));
    if (!Object.keys(clean).length) fail(400, "저장할 기록이 없어요.");
    const updated = await store.saveMistakes(name, date, clean);
    return { days: await store.getMistakes(name), updated };
  },
  // 그날 기록을 모두 지운다
  async remove(me, { name, date }){
    if (name !== me.name) need(me, "mistake.delete");
    if (!isDate(date)) fail(400, "평가 일자를 확인해 주세요.");
    await store.freshMistakes();
    await store.deleteMistakes(name, date);
    return { days: await store.getMistakes(name) };
  },
  addSong: withPerm("mistake.song", async (_, { name }) => {
    const songs = await freshSongs();
    if (songs.length >= MAX_SONGS) fail(400, `공연곡은 ${MAX_SONGS}개까지 넣을 수 있어요.`);
    await store.addMistakeSong("s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), cleanName(songs, name));
    return { songs: await store.getMistakeSongs() };
  }),
  renameSong: withPerm("mistake.song", async (_, { id, name }) => {
    const songs = await freshSongs();
    if (!songs.some(s => s.id === id)) gone();
    if (!(await store.renameMistakeSong(id, cleanName(songs.filter(s => s.id !== id), name)))) gone();
    return { songs: await store.getMistakeSongs() };
  }),
  deleteSong: withPerm("mistake.song", async (_, { id }) => {
    await freshSongs();
    if (!(await store.deleteMistakeSong(id))) gone();
    return { songs: await store.getMistakeSongs() };
  }),
});

exports.handler = endpoint({
  async GET(event){
    const q = event.queryStringParameters || {}, forAdmin = q.admin || q.name;
    const me = forAdmin ? await requirePerm(event, "mistake.view") : await requireUser(event);
    if (q.admin){
      const { mistakeHidden } = await store.getConfig(), users = (await approved()).filter(n => !mistakeHidden.includes(n)), all = {};
      for (const name of users) all[name] = noMemo(await store.getMistakes(name));
      return { users, songs: await store.getMistakeSongs(), all };
    }
    if (q.name) return { days: await store.getMistakes(q.name) };
    return { days: await store.getMistakes(me.name), songs: await store.getMistakeSongs() };
  },
  POST: post,
});
