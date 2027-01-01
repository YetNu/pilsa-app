const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const store = require("./_store");
const { fail } = require("./_http");
const { hasPerm } = require("../../public/js/data");

// 로그인 표에 찍는 도장. JWT_SECRET이 없으면 서버만 아는 구글 열쇠에서 만들고, 그것도 없으면(시험용) 켤 때마다 새로 정한다.
// 코드에 적힌 기본값은 두지 않는다 — 코드를 본 사람이 관리자 표를 만들 수 있다
const SECRET = process.env.JWT_SECRET
  || (process.env.GOOGLE_PRIVATE_KEY ? crypto.createHash("sha256").update("pilsa-jwt:" + process.env.GOOGLE_PRIVATE_KEY).digest("hex")
    : crypto.randomBytes(32).toString("hex"));

const signToken = user => jwt.sign({ name: user.name }, SECRET, { expiresIn: "7d" });

// 표는 "누구인지"만 믿는다. 지금도 활성 회원인지, 관리자인지는 회원 탭이 정한다
async function requireUser(event){
  const token = (event.headers.authorization || event.headers.Authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) fail(401, "로그인이 필요해요.");
  let name;
  try { ({ name } = jwt.verify(token, SECRET)); } catch { fail(401, "세션이 만료됐어요. 다시 로그인해주세요."); }
  const user = (await store.getUsers()).find(u => u.name === name);
  if (!user || user.status !== "approved") fail(401, "사용할 수 없는 계정이에요. 관리자에게 문의해주세요.");
  return user;
}

// 권한이 있는 사람만 (권한 목록은 data.js PERMS). 여러 개면 하나라도 있으면 된다
const need = (user, ...perms) => { if (!hasPerm(user, ...perms)) fail(403, "권한이 없어요. 관리자에게 문의해주세요."); return user; };
const requirePerm = async (event, ...perms) => need(await requireUser(event), ...perms);
// POST 동작 하나에 권한을 건다
const withPerm = (perm, run) => async (me, body) => { need(me, perm); return run(me, body); };
// 전체 관리자만 — 권한을 주고 빼는 일
const fullAdmin = run => async (me, body) => { if (me.role !== "admin") fail(403, "전체 관리자만 할 수 있어요."); return run(me, body); };
// 화면에 알려 줄 내 권한
const meView = user => ({ role: user.role, perms: user.perms });

module.exports = { requireUser, requirePerm, need, withPerm, fullAdmin, meView, signToken };
