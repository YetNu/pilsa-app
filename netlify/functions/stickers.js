const { requirePerm } = require("./_auth");
const { openStore, sendFile, decode } = require("./_blobs");
const { endpoint, fail } = require("./_http");

// 나눔 이모티콘 — GET → { stickers: [{ id, name }] }, GET /api/stickers/<id> → 그림
// POST (관리자) add { name, type, data } · rename { id, name } · move { id, dir } · delete { id }
const TYPES = ["image/png", "image/gif", "image/webp", "image/jpeg"]; // svg는 스크립트가 들어갈 수 있어 받지 않는다
const MAX_COUNT = 200;
const readList = async s => ((await s.get("index", { type: "json" })) || {}).stickers || [];
const view = list => ({ stickers: list.map(({ id, name }) => ({ id, name })) });
const cleanName = n => (typeof n === "string" && n.trim().slice(0, 20)) || fail(400, "이모티콘 이름을 적어 주세요.");

exports.handler = endpoint({
  async GET(event){
    const s = await openStore(event, "stickers"), m = /\/stickers\/([a-z0-9]+)$/.exec(event.path || "");
    return m ? sendFile(s, `f/${m[1]}`) : view(await readList(s));
  },
  async POST(event, { action, id, name, type, data, dir }){
    await requirePerm(event, "sticker");
    const s = await openStore(event, "stickers"), list = await readList(s), i = list.findIndex(t => t.id === id);
    if (action === "add"){
      const t = { id: "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: cleanName(name), type, at: Date.now() };
      if (!TYPES.includes(type)) fail(400, "PNG · GIF · WEBP · JPG 그림만 올릴 수 있어요.");
      if (list.length >= MAX_COUNT) fail(400, `이모티콘은 ${MAX_COUNT}개까지예요.`);
      await s.set(`f/${t.id}`, decode(data, 1), { metadata: { type } });
      list.push(t);
    } else {
      if (i < 0) fail(404, "이미 지워진 이모티콘이에요.");
      if (action === "rename") list[i].name = cleanName(name);
      else if (action === "move"){ const j = i + (dir < 0 ? -1 : 1); if (list[j]) [list[i], list[j]] = [list[j], list[i]]; }
      else if (action === "delete"){ await s.delete(`f/${id}`); list.splice(i, 1); }
      else fail(400, "알 수 없는 요청이에요.");
    }
    await s.setJSON("index", { stickers: list });
    return view(list);
  },
});
