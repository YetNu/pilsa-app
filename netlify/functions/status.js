const store = require("./_store");
const { requireUser } = require("./_auth");
const { getAssignmentForDayIndex } = require("../../public/js/data");

// 내 필사 현황 — 성경 목록 화면에서 책마다 "창세기 3 / 50장", 장 상자마다 완료 표시를 하는 데 쓴다.
// done: 내가 필사를 마친 장 ["창세기|1", …] (예전 기록은 dayIndex로 어떤 장인지 찾는다)
// startDate / pilsaOverrides: 이번 주 배정 장을 계산하는 데 쓴다 (data.js dateToDayIndices)
exports.handler = async (event) => {
  if (event.httpMethod !== "GET") return { statusCode: 405, body: "Method Not Allowed" };

  try {
    const me = requireUser(event);
    const [submissionRows, config] = await Promise.all([store.getSubmissions(), store.getConfig()]);

    const done = new Set();
    submissionRows.forEach(s => {
      if (s.name !== me.name) return;
      let { book, chapter } = s;
      if (!book && Number.isInteger(s.dayIndex)){
        const a = getAssignmentForDayIndex(s.dayIndex)[0];
        if (a){ book = a.book; chapter = a.chapter; }
      }
      if (book && chapter) done.add(`${book}|${chapter}`);
    });

    return json(200, {
      done: [...done],
      startDate: config.start_date || "",
      pilsaOverrides: config.pilsa_overrides || {},
    });
  } catch (err) {
    console.error(err);
    return json(err.statusCode || 500, { error: err.message || "서버 오류가 발생했어요." });
  }
};

function json(statusCode, body){
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
