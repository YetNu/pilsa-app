const bcrypt = require("bcryptjs");
const store = require("./_store");
const { endpoint, fail } = require("./_http");

const PW_RULE = /^(?=.*[A-Za-z])(?=.*\d)(?=.*[!@#$%^&*()_\-+=?.,])[A-Za-z\d!@#$%^&*()_\-+=?.,]{8,}$/;

exports.handler = endpoint({
  async POST(_, body){
    const { password, passwordConfirm } = body, name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || typeof password !== "string" || !password) fail(400, "이름과 비밀번호를 입력해주세요.");
    if (name.length > 20 || /[<>&"'`\\\u0000-\u001f]/.test(name)) fail(400, "이름은 20자 이내로, 특수문자 없이 적어주세요."); // 다른 사람 화면에 그대로 보인다
    if (password !== passwordConfirm) fail(400, "비밀번호가 일치하지 않아요.");
    if (!PW_RULE.test(password)) fail(400, "비밀번호는 영어+숫자+특수문자 포함 8자 이상이어야 해요.");
    await store.refresh();
    if ((await store.getUsers()).some(u => u.name === name)) fail(409, "이미 사용 중인 이름이에요.");
    await store.addUser({ name, passwordHash: await bcrypt.hash(password, 10) });
    return { ok: true, message: "가입 신청 완료. 관리자 승인을 기다려주세요." };
  },
});
