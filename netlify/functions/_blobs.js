// 그림 파일 저장소 (Netlify Blobs) — 사진·이모티콘·책 디자인이 함께 쓴다
const { getStore, connectLambda } = require("@netlify/blobs");
const { fail } = require("./_http");

// 올리자마자 보이게 strong(즉시 반영)으로 읽는다 — 내 컴퓨터(netlify dev)에서는 strong을 못 써서 보통 읽기로
let strongOk = null;
async function openStore(event, name){
  connectLambda(event);
  if (strongOk === null){
    try { await getStore({ name, consistency: "strong" }).get("index"); strongOk = true; }
    catch (err){ if (!/uncachedEdgeURL/.test(err.message || "")) throw err; strongOk = false; }
  }
  return getStore({ name, ...(strongOk && { consistency: "strong" }) });
}
// 파일 내보내기 — 파일 이름(번호)마다 내용이 바뀌지 않으니 오래 보관하게 한다
async function sendFile(store, key, visibility = "public"){
  const got = await store.getWithMetadata(key, { type: "arrayBuffer" });
  if (!got) return { statusCode: 404, body: "Not Found" };
  return {
    statusCode: 200,
    headers: {
      "Content-Type": (got.metadata && got.metadata.type) || "application/octet-stream",
      "Cache-Control": `${visibility}, max-age=31536000, immutable`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:", // svg를 바로 열어도 스크립트는 돌지 않게
    },
    body: Buffer.from(got.data).toString("base64"), isBase64Encoded: true,
  };
}
function decode(data, maxMB, what = "그림"){
  const buf = Buffer.from(String(data || ""), "base64");
  if (!buf.length) fail(400, `${what}이 비어 있어요.`);
  if (buf.length > maxMB * 1024 * 1024) fail(400, `${what}이 너무 커요 (${maxMB}MB까지).`);
  return buf;
}
module.exports = { openStore, sendFile, decode };
