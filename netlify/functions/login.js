const bcrypt = require("bcryptjs");
const store = require("./_store");
const { signToken, meView } = require("./_auth");
const { endpoint, fail } = require("./_http");

exports.handler = endpoint({
  async POST(_, { name, password }){
    if (typeof name !== "string" || typeof password !== "string" || !name || !password) fail(400, "이름과 비밀번호를 입력해주세요.");
    const user = (await store.getUsers()).find(u => u.name === name);
    if (!user) fail(401, "회원 정보를 찾을 수 없어요.");
    if (user.status === "inactive") fail(403, "비활성화된 계정이에요. 관리자에게 문의해주세요.");
    if (user.status !== "approved") fail(403, "관리자 승인 대기 중이에요.");
    if (!(await bcrypt.compare(password, user.passwordHash || ""))) fail(401, "이름 또는 비밀번호가 올바르지 않아요.");
    return { token: signToken(user), name: user.name, nickname: user.nickname, ...meView(user) };
  },
});
