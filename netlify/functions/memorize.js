const store = require("./_store");
const { requireUser, requireAdmin } = require("./_auth");
const { endpoint, actions, fail } = require("./_http");
const { isOverride, isValidRevelationVerse: isVerse, memoTitleRanges, MEMO_DEFAULT_START_CHAPTER } = require("../../public/js/data");

const asAdmin = run => async (me, body) => { if (me.role !== "admin") fail(403, "관리자만 접근할 수 있어요."); return run(me, body); };
const isRange = p => p && isVerse(p.chapter, p.from) && isVerse(p.chapter, p.to) && p.from <= p.to;

// 계시록 암기
// GET       → 모두의 체크, 배정에 쓰는 설정, 내 시험·테스트 기록
// GET ?all=1 → 관리자: 모든 사람의 시험·테스트 기록
exports.handler = endpoint({
  async GET(event){
    if ((event.queryStringParameters || {}).all){
      await requireAdmin(event);
      const { reviewOn, memoTitles } = await store.getConfig();
      const users = (await store.getUsers()).filter(u => u.status === "approved").map(({ name, nickname }) => ({ name, nickname }));
      return { tests: await store.getMemoTests(), users, reviewOn, memoTitles };
    }
    const me = await requireUser(event);
    const { memoStartDate, memoStartChapter, strict, reviewOn, memoOverrides, memoTitles } = await store.getConfig();
    return {
      checks: await store.getMemoChecks(),
      startDate: memoStartDate, startChapter: memoStartChapter || MEMO_DEFAULT_START_CHAPTER,
      strict, reviewOn, memoOverrides, memoTitles,
      myTests: (await store.getMemoTests()).filter(t => t.name === me.name).map(({ name, ...test }) => test),
    };
  },

  POST: actions(requireUser, {
    async check(me, { chapter, verse, done }){
      if (!isVerse(chapter, verse)) fail(400, "잘못된 요청이에요.");
      await store.setMemoCheck(me.name, chapter, verse, !!done);
    },

    // 범위 시험·테스트 기록 { kind: "exam" | "practice", chapter, from, to, parts?, answers }
    // parts는 여러 장에 걸친 범위(이때 답마다 chapter가 있다). 절 번호가 음수인 답은 장 제목 — -(제목 범위의 첫 절)
    async submitTest(me, { kind, chapter, from, to, parts, answers }){
      const { reviewOn, memoTitles } = await store.getConfig();
      if ((kind === "exam") !== reviewOn) fail(400, `지금은 시험 모드${reviewOn ? "예요" : "가 아니에요"}. 새로고침 후 다시 해주세요.`);
      const ranges = (Array.isArray(parts) && parts.length ? parts : [{ chapter, from, to }]);
      if (ranges.length > 10 || !ranges.every(isRange) || !Array.isArray(answers)) fail(400, "잘못된 요청이에요.");
      const clean = ranges.map(p => ({ chapter: p.chapter, from: p.from, to: p.to })), multi = clean.length > 1;
      const covered = (c, v) => clean.some(p => p.chapter === c && v >= p.from && v <= p.to);
      const titled = (c, first) => (memoTitles[c] || []).some(t => {
        if (t.from !== first) return false;
        for (let v = t.from; v <= t.to; v++) if (!covered(c, v)) return false;
        return true;
      });
      await store.addMemoTest({
        kind: reviewOn ? "exam" : "practice", name: me.name, ...clean[0], parts: multi ? clean : null,
        answers: answers.filter(a => {
          if (!a || !Number.isInteger(a.verse)) return false;
          const c = multi ? a.chapter : clean[0].chapter;
          return a.verse < 0 ? titled(c, -a.verse) : covered(c, a.verse);
        }).map(a => ({ ...(multi && { chapter: a.chapter }), verse: a.verse, text: String(a.text || "").slice(0, 2000) })),
      });
    },

    deleteTest: asAdmin(async (_, { name, at, kind }) => {
      if (!(await store.deleteMemoTest(String(name), String(at), kind === "practice" ? "practice" : "exam"))) fail(404, "기록을 찾을 수 없어요. 새로고침 후 다시 해주세요.");
    }),
    setMemoOverride: asAdmin(async (_, { date, count }) => {
      if (!isOverride(date, count)) fail(400, "잘못된 요청이에요.");
      return { ok: true, overrides: await store.setScheduleOverride("memo", date, count) };
    }),
    // { titles: { 장: [{ from, to, text }] } } — 보낸 장만 바꾼다. 절 범위는 정해진 것만 받는다
    setMemoTitles: asAdmin(async (_, { titles }) => {
      if (!titles || typeof titles !== "object" || Array.isArray(titles)) fail(400, "잘못된 요청이에요.");
      const clean = {};
      for (const [ch, list] of Object.entries(titles)){
        if (!isVerse(Number(ch), 1) || !Array.isArray(list)) fail(400, "잘못된 요청이에요.");
        clean[Number(ch)] = memoTitleRanges(Number(ch)).map(([from, to]) => {
          const t = list.find(x => x && x.from === from && x.to === to);
          return { from, to, text: String((t && t.text) || "").replace(/\s+/g, " ").trim() };
        }).filter(t => t.text);
        if (clean[Number(ch)].some(t => t.text.length > 100)) fail(400, `${ch}장 제목이 너무 길어요 (100자까지).`);
      }
      return { ok: true, memoTitles: await store.setMemoTitles(clean) };
    }),
    // 테스트 보호 (전체화면에서만 · 다른 화면에 다녀오면 답 지우기)
    setStrict: asAdmin(async (_, { strict }) => {
      if (typeof strict !== "boolean") fail(400, "잘못된 요청이에요.");
      await store.setConfig("memo_strict", strict ? "1" : "0");
      return { ok: true, strict };
    }),
    // 시험 모드
    setReview: asAdmin(async (_, { on }) => {
      if (typeof on !== "boolean") fail(400, "잘못된 요청이에요.");
      await store.setConfig("memo_review_on", on ? "1" : "0");
    }),
  }),
});
