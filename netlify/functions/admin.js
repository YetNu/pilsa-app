const store = require("./_store");
const { requireUser, requirePerm, withPerm, fullAdmin } = require("./_auth");
const { endpoint, actions, fail } = require("./_http");
const { isOverride, PERMS, cleanPerms } = require("../../public/js/data");

const found = ok => { if (!ok) fail(404, "회원을 찾을 수 없어요."); };

const statusOf = async name => ((await store.getUsers()).find(u => u.name === name) || fail(404, "회원을 찾을 수 없어요.")).status;

// 회원 관리·권한·필사 배정 — 동작마다 권한을 따로 본다 (권한 목록은 data.js PERMS)
exports.handler = endpoint({
  async GET(event){
    const me = await requirePerm(event, "member.approve", "member.nick", "member.active", "mistake.member");
    const { mistakeHidden } = await store.getConfig();
    // 누가 무슨 권한을 가졌는지는 전체 관리자만 본다
    return { users: (await store.getUsers()).map(({ passwordHash, role, perms, ...user }) => ({ ...user, ...(me.role === "admin" && { role, perms }), mistakeHidden: mistakeHidden.includes(user.name) })) };
  },
  POST: actions(requireUser, {
    // 권한 주기 { name, full: 전체 관리자인지, perms: [권한] } — 본인 것은 바꾸지 못해서 전체 관리자가 늘 한 명은 남는다
    setPerms: fullAdmin(async (me, { name, full, perms }) => {
      if (name === me.name) fail(400, "본인 권한은 바꿀 수 없어요.");
      if (typeof full !== "boolean" || !Array.isArray(perms) || !perms.every(p => PERMS.some(([, list]) => list.some(([id]) => id === p)))) fail(400, "잘못된 요청이에요.");
      if (await statusOf(name) !== "approved") fail(400, "활성 회원에게만 권한을 줄 수 있어요.");
      found(await store.setUserPerms(name, full, perms));
      return { ok: true, role: full ? "admin" : "member", perms: full ? [] : cleanPerms(perms) };
    }),
    approve: withPerm("member.approve", async (_, { name, nickname }) => {
      if (await statusOf(name) !== "pending") fail(400, "승인 대기 중인 회원이 아니에요.");
      found(await store.updateUser(name, { status: "approved", nickname: nickname || "" }));
    }),
    reject: withPerm("member.approve", async (_, { name }) => {
      const user = (await store.getUsers()).find(u => u.name === name);
      if (user && user.status !== "pending") fail(400, "승인 대기 중인 회원만 거절할 수 있어요.");
      found(await store.removeUser(name));
    }),
    // 지우지 않고 로그인만 막는다 — 기록은 남는다
    setActive: withPerm("member.active", async (me, { name, active }) => {
      const user = (await store.getUsers()).find(u => u.name === name);
      if (user && user.role === "admin" && me.role !== "admin") fail(403, "전체 관리자는 전체 관리자만 바꿀 수 있어요.");
      if (user && user.status === "pending") fail(400, "승인 대기 중인 회원이에요.");
      if (!active && name === me.name) fail(400, "본인 계정은 비활성화할 수 없어요.");
      found(await store.updateUser(name, { status: active ? "approved" : "inactive" }));
    }),
    setNickname: withPerm("member.nick", async (_, { name, nickname }) => { found(await store.updateUser(name, { nickname: nickname || "" })); }),
    // 오답노트 전체 표에 넣을지 — 평가를 보지 않는 사람은 뺀다
    setMistakeHidden: withPerm("mistake.member", async (_, { name, hidden }) => {
      found((await store.getUsers()).some(u => u.name === name));
      await store.setMistakeHidden(name, !!hidden);
    }),
    reorder: withPerm("member.nick", async (_, { names }) => {
      if (!Array.isArray(names) || !names.length) fail(400, "순서 정보가 없어요.");
      await store.reorderUsers(names);
    }),
    setPilsaOverride: withPerm("pilsa.plan", async (_, { date, count }) => {
      if (!isOverride(date, count)) fail(400, "잘못된 요청이에요.");
      return { ok: true, overrides: await store.setScheduleOverride("pilsa", date, count) };
    }),
  }),
});
