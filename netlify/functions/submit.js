const store = require("./_store");
const { requireUser } = require("./_auth");
const { getAssignmentForDayIndex, normalizeVerseText, isPilsaChapter, chapterSequenceIndex } = require("../../public/js/data");

// 채점은 반드시 서버(이 함수)에서만 수행 — 정답 비교 로직을 클라이언트에 두지 않기 위함
// 원문은 관리자가 Chapters 시트에 입력해둔 내용을 그대로 조회해서 채점한다 (chapters.js 참고)
// body: { book, chapter, rows } — 성경 목록에서 고른 장 (창세기~유다서 아무 장이나, 날짜와 상관없이 언제든)
//       (예전 화면의 { dayIndex, rows }도 받는다 — 배정 순서의 몇 번째 장)
exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };

  try {
    const user = requireUser(event); // { name, role, nickname }
    let { book, chapter, dayIndex, rows } = JSON.parse(event.body || "{}");
    // rows: [{ verse: 1, content: "..." }, ...]

    if (!book && Number.isInteger(dayIndex)){
      const a = getAssignmentForDayIndex(dayIndex)[0];
      if (a){ book = a.book; chapter = a.chapter; }
    }
    if (!isPilsaChapter(book, chapter) || !Array.isArray(rows)){
      return json(400, { error: "잘못된 요청이에요." });
    }

    const source = await store.getChapterVerses(book, chapter);
    if (!source.length) return json(400, { error: `아직 관리자가 ${book} ${chapter}장 본문을 등록하지 않았어요.` });

    // 절 번호까지는 사용자에게 알려주되, 정답 본문 자체는 절대 응답에 담지 않는다
    // (그대로 붙여넣기 하는 식으로 채점을 우회하지 못하게 하기 위함)
    let ok = rows.length === source.length;
    const wrongVerses = [];
    const maxLen = Math.max(rows.length, source.length);
    for (let i = 0; i < maxLen; i++){
      const r = rows[i];
      const s = source[i];
      if (!s) continue; // 원문보다 더 많이 입력한 절은 번호로 짚어줄 수 없음
      if (!r || r.verse !== s.verse || typeof r.content !== "string" || normalizeVerseText(r.content) !== normalizeVerseText(s.text)){
        ok = false;
        wrongVerses.push(s.verse);
      }
    }

    if (!ok){
      const message = wrongVerses.length
        ? `${wrongVerses.join(", ")}절을 다시 확인해주세요.`
        : "입력한 절의 개수가 맞지 않아요.";
      return json(200, { ok: false, message });
    }

    // Submissions 시트에 완료 기록 append (사용자명 | dayIndex | 제출시각 | 책 | 장)
    // 배정 순서에 있는 장이면 dayIndex도 함께 적어 둔다 (예전 기록과 같은 장으로 묶이게)
    const idx = chapterSequenceIndex(book, chapter);
    await store.addSubmission({ name: user.name, dayIndex: idx === -1 ? null : idx, book, chapter, at: new Date().toISOString() });

    return json(200, { ok: true, message: "제출 완료" });
  } catch (err) {
    console.error(err);
    return json(err.statusCode || 500, { error: err.message || "서버 오류가 발생했어요." });
  }
};

function json(statusCode, body){
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
