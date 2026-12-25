const crypto = require("crypto");
const { requireUser } = require("./_auth");
const { openStore, sendFile, decode } = require("./_blobs");
const { endpoint, fail } = require("./_http");

// 나눔 사진 — POST { type, data(base64) } → { id } (화면이 미리 줄여서 보낸다) / GET /api/photos/<id> (번호가 길고 무작위라 아는 사람만 본다)
const TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

exports.handler = endpoint({
  async GET(event){
    const m = /\/photos\/([a-z0-9]{10,40})$/.exec(event.path || "");
    return m ? sendFile(await openStore(event, "board-photos"), `f/${m[1]}`, "private") : { statusCode: 404, body: "Not Found" };
  },
  async POST(event, { type, data }){
    const me = await requireUser(event);
    if (!TYPES.includes(type)) fail(400, "사진(JPG · PNG · WEBP · GIF)만 올릴 수 있어요.");
    const buf = decode(data, 3, "사진"), id = "p" + Date.now().toString(36) + crypto.randomBytes(9).toString("hex");
    await (await openStore(event, "board-photos")).set(`f/${id}`, buf, { metadata: { type, by: me.name, at: Date.now() } });
    return { id };
  },
});
