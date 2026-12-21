const store = require("./_store");
const { requireUser } = require("./_auth");
const { openStore } = require("./_blobs");
const { endpoint, fail } = require("./_http");
const { isPilsaChapter } = require("../../public/js/data");

// 형광펜 — 필사하다 칠해 둔 절. 본인 것만 읽고 쓴다.
// GET → { marks: [{ book, chapter, verse, color, at, folders }], folders: [{ id, name, order }] },  GET ?text=1 → 절 본문(text)도 함께
// POST { book, chapter, verse, color } → 칠하기 (color가 빈 글자면 지우기). 색만 바꾸면 담긴 폴더는 그대로
// POST { action: "setFolders", book, chapter, verse, folders: [번호] } → 그 절을 담을 폴더 (여러 개, 빈 목록이면 어디에도 안 담음)
// POST { action: "addFolder" | "renameFolder" | "deleteFolder", id, name } → 폴더를 지워도 칠한 절은 남는다
// POST { action: "sortFolder", id, order: ["책|장|절"] } → 폴더 안 구절 순서 (처음에는 넣은 순서)
// 저장소: Netlify Blobs "markers", 회원마다 한 덩어리 { "책|장|절": { color, at, folders }, _folders: [{ id, name, order }] } — 구글 시트 읽기 한도를 쓰지 않는다
const COLORS = ["orange", "yellow", "pink", "green", "blue"];
const MAX_COUNT = 3000, MAX_FOLDERS = 50, MAX_NAME = 20;
const keyOf = me => `u/${encodeURIComponent(me.name)}`;
const readMarks = async (s, me) => { const { _folders = [], ...marks } = (await s.get(keyOf(me), { type: "json" })) || {}; return { marks, folders: _folders }; };
const saveMarks = (s, me, { marks, folders }) => s.setJSON(keyOf(me), { ...marks, _folders: folders });

const folderActions = {
  setFolders({ marks, folders }, { book, chapter, verse, folders: ids }){
    const k = `${book}|${chapter}|${verse}`, m = marks[k] || fail(404, "형광펜으로 칠한 구절이 아니에요."), before = m.folders || [];
    if (!Array.isArray(ids)) fail(400, "잘못된 요청이에요.");
    m.folders = folders.map(f => f.id).filter(id => ids.includes(id)); // 다른 기기에서 지운 폴더는 빠진다
    folders.forEach(f => {
      const had = before.includes(f.id), has = m.folders.includes(f.id);
      if (had !== has) f.order = [...f.order.filter(x => x !== k), ...(has ? [k] : [])]; // 새로 담으면 맨 뒤
    });
  },
  addFolder({ folders }, { id, name }){
    if (folders.length >= MAX_FOLDERS) fail(400, `폴더는 ${MAX_FOLDERS}개까지 만들 수 있어요.`);
    if (!/^[a-z0-9]{6,24}$/.test(id) || folders.some(f => f.id === id)) fail(400, "잘못된 요청이에요.");
    folders.push({ id, name: cleanName(folders, name), order: [] });
  },
  renameFolder({ folders }, { id, name }){
    const f = folders.find(x => x.id === id) || fail(404, "없어진 폴더예요.");
    f.name = cleanName(folders.filter(x => x !== f), name);
  },
  sortFolder({ folders }, { id, order }){
    const f = folders.find(x => x.id === id) || fail(404, "없어진 폴더예요.");
    if (!Array.isArray(order)) fail(400, "잘못된 요청이에요.");
    const had = new Set(f.order), next = [...new Set(order)].filter(k => had.has(k)), moved = new Set(next);
    f.order = [...next, ...f.order.filter(k => !moved.has(k))]; // 다른 기기에서 그사이 담은 것은 뒤에 남는다
  },
  deleteFolder(saved, { id }){
    saved.folders = saved.folders.filter(f => f.id !== id);
    Object.values(saved.marks).forEach(m => { if (m.folders) m.folders = m.folders.filter(x => x !== id); });
  },
};
function cleanName(others, name){
  const n = String(name || "").trim().slice(0, MAX_NAME) || fail(400, "폴더 이름을 적어 주세요.");
  if (others.some(f => f.name === n)) fail(400, "같은 이름의 폴더가 있어요.");
  return n;
}

exports.handler = endpoint({
  async GET(event){
    const me = await requireUser(event);
    const saved = await readMarks(await openStore(event, "markers"), me);
    const marks = Object.entries(saved.marks).map(([k, m]) => { const [book, chapter, verse] = k.split("|"); return { book, chapter: Number(chapter), verse: Number(verse), folders: [], ...m }; });
    if ((event.queryStringParameters || {}).text){
      const texts = new Map();
      for (const { book, chapter } of marks){
        const k = `${book}|${chapter}`;
        if (!texts.has(k)) texts.set(k, new Map((await store.getChapterVerses(book, chapter)).map(v => [v.verse, v.text])));
      }
      marks.forEach(m => { m.text = texts.get(`${m.book}|${m.chapter}`).get(m.verse) || ""; });
    }
    return { marks, folders: saved.folders };
  },
  async POST(event, body){
    const me = await requireUser(event), { book, chapter, verse, color, action } = body;
    if (action){
      if (!Object.hasOwn(folderActions, action)) fail(400, "알 수 없는 요청이에요.");
      const s = await openStore(event, "markers"), saved = await readMarks(s, me);
      folderActions[action](saved, body);
      await saveMarks(s, me, saved);
      return { folders: saved.folders };
    }
    if (!isPilsaChapter(book, chapter) || !Number.isInteger(verse) || verse < 1 || verse > 200) fail(400, "잘못된 요청이에요.");
    if (color && !COLORS.includes(color)) fail(400, "없는 색이에요.");
    const s = await openStore(event, "markers"), saved = await readMarks(s, me), marks = saved.marks, k = `${book}|${chapter}|${verse}`;
    if (color){
      if (!marks[k] && Object.keys(marks).length >= MAX_COUNT) fail(400, `형광펜은 ${MAX_COUNT}절까지 칠할 수 있어요.`);
      marks[k] = { at: Date.now(), ...marks[k], color };
    } else { delete marks[k]; saved.folders.forEach(f => { f.order = f.order.filter(x => x !== k); }); }
    await saveMarks(s, me, saved);
    return { ok: true };
  },
});
