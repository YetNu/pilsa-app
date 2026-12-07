const store = require("./_store");
const { requireUser } = require("./_auth");
const { connectLambda, getStore } = require("@netlify/blobs");

// 홈 화면 — 사진 · 어록 · 게시판(글, 댓글, 감정표현)
//
// GET               → { photo: 사진 번호 | null, quotes, posts }   (로그인한 회원 누구나)
// GET ?photo=1      → 사진 파일 그대로 (회원만 볼 수 있게 이것도 로그인 필요 — 화면에서 fetch로 받아 띄운다)
// POST { action, … }
//   회원:   addPost { text, anonymous } / deletePost { id } (내 글만, 관리자는 모두)
//           addComment { postId, text, anonymous } / deleteComment { id } (내 댓글만, 관리자는 모두)
//           react { postId, emoji, on }
//   관리자: addQuote { text, source } / deleteQuote { id } / setPhoto { dataUrl } / deletePhoto
//
// 익명 글·댓글은 시트에는 이름이 남지만, 응답에는 이름을 절대 담지 않는다 (내 것인지만 mine으로 알려 준다)

const EMOJIS = ["❤️", "🙏", "👍", "😊", "😢"];
const MAX_TEXT = 2000;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024; // 화면에서 줄여서 보내므로 보통 0.5MB 안팎

function photoStore(event){
  connectLambda(event); // Lambda 방식 함수에서 Blobs를 쓰려면 먼저 연결해야 한다
  return getStore("home");
}

exports.handler = async (event) => {
  try {
    const me = requireUser(event);
    const isAdmin = me.role === "admin";
    const q = event.queryStringParameters || {};

    if (event.httpMethod === "GET" && q.photo){
      const blobs = photoStore(event);
      const found = await blobs.getWithMetadata("photo", { type: "arrayBuffer" });
      if (!found) return { statusCode: 404, body: "" };
      return {
        statusCode: 200,
        headers: { "Content-Type": (found.metadata && found.metadata.type) || "image/jpeg", "Cache-Control": "private, max-age=31536000" },
        body: Buffer.from(found.data).toString("base64"),
        isBase64Encoded: true,
      };
    }

    if (event.httpMethod === "GET"){
      const [quotes, board, photoMeta] = await Promise.all([
        store.getQuotes(),
        store.getBoard(),
        photoStore(event).getMetadata("photo").catch(() => null),
      ]);
      return json(200, {
        photo: photoMeta ? String((photoMeta.metadata && photoMeta.metadata.version) || "1") : null,
        quotes,
        posts: boardForUser(board, me.name, isAdmin),
        emojis: EMOJIS,
      });
    }

    if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };
    const body = JSON.parse(event.body || "{}");
    const { action } = body;
    const text = typeof body.text === "string" ? body.text.trim() : "";

    if (action === "addPost"){
      if (!text) return json(400, { error: "내용을 적어 주세요." });
      if (text.length > MAX_TEXT) return json(400, { error: `글은 ${MAX_TEXT}자까지 쓸 수 있어요.` });
      await store.addPost({ name: me.name, anonymous: !!body.anonymous, text });
      return json(200, { ok: true });
    }
    if (action === "deletePost"){
      const post = await store.getPostOwner(body.id);
      if (!post) return json(404, { error: "이미 지워진 글이에요." });
      if (post.name !== me.name && !isAdmin) return json(403, { error: "내가 쓴 글만 지울 수 있어요." });
      await store.deletePost(body.id);
      return json(200, { ok: true });
    }
    if (action === "addComment"){
      if (!text) return json(400, { error: "댓글을 적어 주세요." });
      if (text.length > MAX_TEXT) return json(400, { error: `댓글은 ${MAX_TEXT}자까지 쓸 수 있어요.` });
      if (!(await store.getPostOwner(body.postId))) return json(404, { error: "지워진 글이에요." });
      await store.addComment({ postId: body.postId, name: me.name, anonymous: !!body.anonymous, text });
      return json(200, { ok: true });
    }
    if (action === "deleteComment"){
      const { comments } = await store.getBoard();
      const c = comments.find(x => x.id === String(body.id));
      if (!c) return json(404, { error: "이미 지워진 댓글이에요." });
      if (c.name !== me.name && !isAdmin) return json(403, { error: "내가 쓴 댓글만 지울 수 있어요." });
      await store.deleteComment(body.id);
      return json(200, { ok: true });
    }
    if (action === "react"){
      if (!EMOJIS.includes(body.emoji)) return json(400, { error: "잘못된 요청이에요." });
      if (!(await store.getPostOwner(body.postId))) return json(404, { error: "지워진 글이에요." });
      await store.setReaction({ postId: body.postId, name: me.name, emoji: body.emoji, on: !!body.on });
      return json(200, { ok: true });
    }

    // ---------- 관리자 ----------
    if (!isAdmin) return json(403, { error: "관리자만 할 수 있어요." });

    if (action === "addQuote"){
      if (!text) return json(400, { error: "어록을 적어 주세요." });
      const source = typeof body.source === "string" ? body.source.trim() : "";
      await store.addQuote(text, source);
      return json(200, { ok: true, quotes: await store.getQuotes() });
    }
    if (action === "deleteQuote"){
      await store.deleteQuote(body.id);
      return json(200, { ok: true, quotes: await store.getQuotes() });
    }
    if (action === "setPhoto"){
      const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(body.dataUrl || "");
      if (!m) return json(400, { error: "사진 파일(jpg, png, webp)만 올릴 수 있어요." });
      const buf = Buffer.from(m[2], "base64");
      if (buf.length > MAX_PHOTO_BYTES) return json(400, { error: "사진이 너무 커요." });
      const version = Date.now().toString(36);
      // ArrayBuffer로 넘긴다 (Buffer 그대로 넘기면 버전에 따라 내용이 깨질 수 있다)
      await photoStore(event).set("photo", buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), { metadata: { type: m[1], version } });
      return json(200, { ok: true, photo: version });
    }
    if (action === "deletePhoto"){
      await photoStore(event).delete("photo");
      return json(200, { ok: true, photo: null });
    }

    return json(400, { error: "알 수 없는 요청이에요." });
  } catch (err) {
    console.error(err);
    return json(err.statusCode || 500, { error: err.message || "서버 오류가 발생했어요." });
  }
};

// 화면에 보낼 게시판 — 최신 글이 위로. 익명이면 이름 대신 "익명"
function boardForUser({ posts, comments, reactions }, myName, isAdmin){
  const author = x => x.anonymous ? "익명" : x.name;
  return posts.slice().reverse().map(p => {
    const counts = {}, mine = [];
    reactions.filter(r => r.postId === p.id).forEach(r => {
      counts[r.emoji] = (counts[r.emoji] || 0) + 1;
      if (r.name === myName) mine.push(r.emoji);
    });
    return {
      id: p.id, author: author(p), anonymous: p.anonymous, text: p.text, at: p.at,
      mine: p.name === myName, canDelete: p.name === myName || isAdmin,
      reactions: counts, myReactions: mine,
      comments: comments.filter(c => c.postId === p.id).map(c => ({
        id: c.id, author: author(c), anonymous: c.anonymous, text: c.text, at: c.at,
        mine: c.name === myName, canDelete: c.name === myName || isAdmin,
        isPostAuthor: c.name === p.name && !c.anonymous && !p.anonymous,
      })),
    };
  });
}

function json(statusCode, body){
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
