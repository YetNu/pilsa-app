const store = require("./_store");
const { requireUser } = require("./_auth");
const { endpoint, fail } = require("./_http");
const { normalizeVerseText, isPilsaChapter } = require("../../public/js/data");

// 필사 제출 { book, chapter, rows: [{ verse, content }] } — 채점은 서버가 하고, 틀린 절의 번호만 알려 준다
exports.handler = endpoint({
  async POST(event, { book, chapter, rows }){
    const me = await requireUser(event);
    if (!isPilsaChapter(book, chapter) || !Array.isArray(rows)) fail(400, "잘못된 요청이에요.");
    const source = await store.getChapterVerses(book, chapter);
    if (!source.length) fail(400, `아직 관리자가 ${book} ${chapter}장 본문을 등록하지 않았어요.`);

    const wrong = source.filter((s, i) => {
      const r = rows[i];
      return !r || r.verse !== s.verse || typeof r.content !== "string" || normalizeVerseText(r.content) !== normalizeVerseText(s.text);
    }).map(s => s.verse);
    if (wrong.length) return { ok: false, message: `${wrong.join(", ")}절을 다시 확인해주세요.` };
    if (rows.length !== source.length) return { ok: false, message: "입력한 절의 개수가 맞지 않아요." };

    await store.addSubmission({ name: me.name, book, chapter });
    return { ok: true, message: "제출 완료" };
  },
});
