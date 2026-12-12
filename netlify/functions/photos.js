const { getStore, connectLambda } = require("@netlify/blobs");
const { requireUser } = require("./_auth");

// 나눔 사진 — 회원이 글·댓글에 붙인 사진을 Netlify Blobs("board-photos" 저장소)에 둔다
//
// POST /api/photos  (로그인한 회원)  { type, data(base64) } → { id }
//      화면이 미리 줄여서(긴 쪽 1600px, JPEG) 보낸다
// GET  /api/photos/<id>  → 사진 (번호를 아는 사람만 — 번호는 길고 무작위라 짐작할 수 없다)
//
// 글·댓글 맨 앞에 "[[p:<id>]]"로 붙는다 (netlify/functions/home.js)
// 저장소 안: "f/<id>" = 사진 (metadata: type, by, at)

const TYPES = { "image/jpeg": 1, "image/png": 1, "image/webp": 1, "image/gif": 1 };
const MAX_FILE = 3 * 1024 * 1024;

let strongOk = null; // 올리자마자 보이게 strong으로 — 로컬(netlify dev)은 못 써서 보통 읽기로
async function openStore(){
  if (strongOk !== false){
    const s = getStore({ name: "board-photos", consistency: "strong" });
    if (strongOk) return s;
    try { await s.get("probe"); strongOk = true; return s; }
    catch (err){ if (!/uncachedEdgeURL/.test(String(err && err.message))) throw err; strongOk = false; }
  }
  return getStore({ name: "board-photos" });
}

exports.handler = async (event) => {
  try {
    connectLambda(event);
    const s = await openStore();

    if (event.httpMethod === "GET"){
      const m = /\/photos\/([a-z0-9]{10,40})$/.exec(event.path || "");
      if (!m) return { statusCode: 404, body: "Not Found" };
      const got = await s.getWithMetadata(`f/${m[1]}`, { type: "arrayBuffer" });
      if (!got) return { statusCode: 404, body: "Not Found" };
      return {
        statusCode: 200,
        headers: {
          "Content-Type": (got.metadata && got.metadata.type) || "application/octet-stream",
          "Cache-Control": "private, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        },
        body: Buffer.from(got.data).toString("base64"),
        isBase64Encoded: true,
      };
    }

    if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };
    const me = requireUser(event);
    const body = JSON.parse(event.body || "{}");
    if (!TYPES[body.type]) return json(400, { error: "사진(JPG · PNG · WEBP · GIF)만 올릴 수 있어요." });
    const buf = Buffer.from(String(body.data || ""), "base64");
    if (!buf.length) return json(400, { error: "사진이 비어 있어요." });
    if (buf.length > MAX_FILE) return json(400, { error: "사진이 너무 커요 (3MB까지)." });
    const id = "p" + Date.now().toString(36) + require("crypto").randomBytes(9).toString("hex");
    await s.set(`f/${id}`, buf, { metadata: { type: body.type, by: me.name, at: Date.now() } });
    return json(200, { id });
  } catch (err){
    const status = err.statusCode || 500;
    if (status === 500) console.error("[photos]", err);
    return json(status, { error: err.message || "서버 오류가 발생했어요." });
  }
};

function json(statusCode, body){
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
