const store = require("./_store");
const { requireUser, requirePerm } = require("./_auth");
const { endpoint, fail } = require("./_http");

// GET ?book=로마서&chapter=1 → 그 장의 본문 / GET (아무것도 없이) → 관리자: 장마다 저장된 절 수
// POST { book, chapter, verses } → 관리자: 그 장의 본문을 통째로 바꾼다
exports.handler = endpoint({
  async GET(event){
    const { book, chapter } = event.queryStringParameters || {};
    if (!book && !chapter){ await requirePerm(event, "pilsa.text"); return { chapters: await store.getChapterCounts() }; }
    await requireUser(event);
    if (!book || !chapter) fail(400, "책과 장을 골라 주세요.");
    return { verses: await store.getChapterVerses(book, Number(chapter)) };
  },
  async POST(event, { book, chapter, verses }){
    await requirePerm(event, "pilsa.text");
    if (!book || !Number.isInteger(chapter) || !Array.isArray(verses)) fail(400, "잘못된 요청이에요.");
    await store.setChapterVerses(String(book), chapter, verses
      .filter(v => v && Number.isInteger(v.verse) && v.verse > 0).map(v => ({ verse: v.verse, content: String(v.content || "") })));
    return { ok: true };
  },
});
