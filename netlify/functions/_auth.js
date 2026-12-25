const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const store = require("./_store");
const { fail } = require("./_http");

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

async function requireAdmin(event){
  const user = await requireUser(event);
  if (user.role !== "admin") fail(403, "관리자만 접근할 수 있어요.");
  return user;
}

module.exports = { requireUser, requireAdmin, signToken };
