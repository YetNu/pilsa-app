const store = require("./_store");
const { requireUser, meView } = require("./_auth");
const { endpoint } = require("./_http");
const { CHAPTER_SEQUENCE } = require("../../public/js/data");

// 내 필사 현황 { done: ["창세기|1", …], startDate, pilsaOverrides }
exports.handler = endpoint({
  async GET(event){
    const me = await requireUser(event);
    const { startDate, pilsaOverrides } = await store.getConfig();
    // 옛 기록에는 책·장 대신 배정 순서(몇 번째 장)만 있다
    const mine = (await store.getSubmissions()).filter(s => s.name === me.name).map(s => s.book ? s : CHAPTER_SEQUENCE[s.dayIndex]);
    return { done: [...new Set(mine.filter(Boolean).map(s => `${s.book}|${s.chapter}`))], startDate, pilsaOverrides, me: meView(me) };
  },
});
