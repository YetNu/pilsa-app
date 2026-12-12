const { getStore, connectLambda } = require("@netlify/blobs");
const { requireAdmin } = require("./_auth");

// 나눔 이모티콘 — 관리자가 올린 그림을 Netlify Blobs("stickers" 저장소)에 둔다
//
// GET  /api/stickers          → { stickers:[{ id, name }] }   (누구나 — 그림 주소는 /api/stickers/<id>)
// GET  /api/stickers/<id>     → 그 이모티콘 그림                (누구나 — <img>로 바로 보이게)
// POST /api/stickers  (관리자)
//   add { name, type, data(base64) }   rename { id, name }   delete { id }   move { id, dir: -1|1 }
//
// 글·댓글에는 "[[s:<id>]]"로 붙고, 반응에는 "s:<id>"로 남는다 (netlify/functions/home.js)
// 저장소 안: "index" = { stickers:[{ id, name, type, at }] },  "f/<id>" = 그림

const TYPES = { "image/png": 1, "image/gif": 1, "image/webp": 1, "image/jpeg": 1 }; // svg는 받지 않는다 (스크립트 걱정)
const MAX_FILE = 1024 * 1024;
const MAX_COUNT = 200;

let strongOk = null; // 올리자마자 보이게 strong으로 — 로컬(netlify dev)은 못 써서 보통 읽기로
async function openStore(){
  if (strongOk !== false){
    const s = getStore({ name: "stickers", consistency: "strong" });
    if (strongOk) return s;
    try { await s.get("index", { type: "json" }); strongOk = true; return s; }
    catch (err){ if (!/uncachedEdgeURL/.test(String(err && err.message))) throw err; strongOk = false; }
  }
  return getStore({ name: "stickers" });
}
async function readIndex(s){
  const idx = await s.get("index", { type: "json" });
  return idx && Array.isArray(idx.stickers) ? idx : { stickers: [] };
}
const publicList = idx => ({ stickers: idx.stickers.map(({ id, name }) => ({ id, name })) });
const cleanName = n => (typeof n === "string" ? n.trim().slice(0, 20) : "");

exports.handler = async (event) => {
  try {
    connectLambda(event);
    const s = await openStore();

    if (event.httpMethod === "GET"){
      const m = /\/stickers\/([a-z0-9]+)$/.exec(event.path || "");
      if (m) return await sendFile(s, m[1]);
      return json(200, publicList(await readIndex(s)), { "Cache-Control": "no-store" });
    }

    if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };
    requireAdmin(event);
    const body = JSON.parse(event.body || "{}");
    const idx = await readIndex(s);
    const find = id => idx.stickers.find(t => t.id === String(id));

    if (body.action === "add"){
      const name = cleanName(body.name);
      if (!name) return json(400, { error: "이모티콘 이름을 적어 주세요." });
      if (!TYPES[body.type]) return json(400, { error: "PNG · GIF · WEBP · JPG 그림만 올릴 수 있어요." });
      if (idx.stickers.length >= MAX_COUNT) return json(400, { error: `이모티콘은 ${MAX_COUNT}개까지예요.` });
      const buf = Buffer.from(String(body.data || ""), "base64");
      if (!buf.length) return json(400, { error: "그림이 비어 있어요." });
      if (buf.length > MAX_FILE) return json(400, { error: "그림이 너무 커요 (1MB까지)." });
      const id = "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      await s.set(`f/${id}`, buf, { metadata: { type: body.type } });
      idx.stickers.push({ id, name, type: body.type, at: Date.now() });
      await s.setJSON("index", idx);
      return json(200, publicList(idx));
    }
    if (body.action === "rename"){
      const t = find(body.id); if (!t) return json(404, { error: "지워진 이모티콘이에요." });
      const name = cleanName(body.name); if (!name) return json(400, { error: "이름을 적어 주세요." });
      t.name = name;
      await s.setJSON("index", idx);
      return json(200, publicList(idx));
    }
    if (body.action === "move"){
      const i = idx.stickers.findIndex(t => t.id === String(body.id)), j = i + (body.dir < 0 ? -1 : 1);
      if (i < 0) return json(404, { error: "지워진 이모티콘이에요." });
      if (j >= 0 && j < idx.stickers.length) [idx.stickers[i], idx.stickers[j]] = [idx.stickers[j], idx.stickers[i]];
      await s.setJSON("index", idx);
      return json(200, publicList(idx));
    }
    if (body.action === "delete"){
      const t = find(body.id); if (!t) return json(404, { error: "이미 지워진 이모티콘이에요." });
      await s.delete(`f/${t.id}`);
      idx.stickers = idx.stickers.filter(x => x !== t);
      await s.setJSON("index", idx);
      return json(200, publicList(idx));
    }
    return json(400, { error: "알 수 없는 요청이에요." });
  } catch (err){
    const status = err.statusCode || 500;
    if (status === 500) console.error("[stickers]", err);
    return json(status, { error: err.message || "서버 오류가 발생했어요." });
  }
};

async function sendFile(s, id){
  const got = await s.getWithMetadata(`f/${id}`, { type: "arrayBuffer" });
  if (!got) return { statusCode: 404, body: "Not Found" };
  return {
    statusCode: 200,
    headers: {
      "Content-Type": (got.metadata && got.metadata.type) || "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable", // 번호마다 그림이 바뀌지 않는다 (고치려면 지우고 새로)
      "X-Content-Type-Options": "nosniff",
    },
    body: Buffer.from(got.data).toString("base64"),
    isBase64Encoded: true,
  };
}

function json(statusCode, body, headers = {}){
  return { statusCode, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) };
}
