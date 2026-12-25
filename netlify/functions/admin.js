const store = require("./_store");
const { requireAdmin } = require("./_auth");
const { endpoint, actions, fail } = require("./_http");
const { isOverride } = require("../../public/js/data");

const found = ok => { if (!ok) fail(404, "회원을 찾을 수 없어요."); };

// 회원 관리와 필사 배정 (관리자 전용)
exports.handler = endpoint({
  async GET(event){
    await requireAdmin(event);
    return { users: (await store.getUsers()).map(({ passwordHash, ...user }) => user) };
  },
  POST: actions(requireAdmin, {
    async approve(_, { name, nickname }){ found(await store.updateUser(name, { status: "approved", nickname: nickname || "" })); },
    async reject(_, { name }){
      const user = (await store.getUsers()).find(u => u.name === name);
      if (user && user.status !== "pending") fail(400, "승인 대기 중인 회원만 거절할 수 있어요.");
      found(await store.removeUser(name));
    },
    // 지우지 않고 로그인만 막는다 — 기록은 남는다
    async setActive(me, { name, active }){
      if (!active && name === me.name) fail(400, "본인 계정은 비활성화할 수 없어요.");
      found(await store.updateUser(name, { status: active ? "approved" : "inactive" }));
    },
    async setNickname(_, { name, nickname }){ found(await store.updateUser(name, { nickname: nickname || "" })); },
    async reorder(_, { names }){
      if (!Array.isArray(names) || !names.length) fail(400, "순서 정보가 없어요.");
      await store.reorderUsers(names);
    },
    async setPilsaOverride(_, { date, count }){
      if (!isOverride(date, count)) fail(400, "잘못된 요청이에요.");
      return { ok: true, overrides: await store.setScheduleOverride("pilsa", date, count) };
    },
  }),
});
