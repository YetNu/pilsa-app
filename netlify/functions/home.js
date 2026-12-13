const store = require("./_store");
const { requireUser } = require("./_auth");

// 홈 화면 — 어록 · 게시판(글, 댓글, 감정표현)
//
// GET               → { quotes, posts, emojis }   (로그인한 회원 누구나)
// POST { action, … }
//   회원:   addPost { text, anonymous } / deletePost { id } (내 글만, 관리자는 모두)
//           addComment { postId, text, anonymous } / deleteComment { id } (내 댓글만, 관리자는 모두)
//           react { postId, emoji, on }   (emoji = 기본 다섯 개 중 하나만)
//   글·댓글 맨 앞에 "[[p:<id>]]"(사진, 네 장까지)와 "[[s:<id>]]"를 붙이면 관리자 이모티콘을 크게 보낸다 (이모티콘만 보내도 된다 — netlify/functions/stickers.js). 댓글도 같다
//   관리자: addQuote { text, source } / deleteQuote { id }
//
// 익명 글·댓글은 시트에는 이름이 남지만, 응답에는 이름을 절대 담지 않는다 (내 것인지만 mine으로 알려 준다)

const EMOJIS = ["❤️", "🙏", "👍", "😊", "😭"];
const OLD_EMOJI = { "😢": "😭" }; // 예전 반응은 새 이모티콘으로 센다 (2026-12 우는 얼굴로 바꿈)
const MAX_TEXT = 2000;
// 글 맨 앞의 표시 — 이모티콘 [[s:<id>]] 하나, 사진 [[p:<id>]] 네 장까지 (netlify/functions/stickers.js · photos.js)
const TAGS = /^(?:\[\[(?:s:[a-z0-9]{4,24}|p:[a-z0-9]{10,40})\]\]\s*)+/;
const bodyLen = t => t.replace(TAGS, "").trim().length;
const tagsOk = t => { const m = TAGS.exec(t); if (!m) return true; return (m[0].match(/\[\[s:/g) || []).length <= 1 && (m[0].match(/\[\[p:/g) || []).length <= 4; };

exports.handler = async (event) => {
  try {
    const me = requireUser(event);
    const isAdmin = me.role === "admin";

    if (event.httpMethod === "GET"){
      const [quotes, board] = await Promise.all([store.getQuotes(), store.getBoard()]);
      return json(200, {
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
      if (bodyLen(text) > MAX_TEXT) return json(400, { error: `글은 ${MAX_TEXT}자까지 쓸 수 있어요.` });
      if (!tagsOk(text)) return json(400, { error: "사진은 네 장까지 붙일 수 있어요." });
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
      if (bodyLen(text) > MAX_TEXT) return json(400, { error: `댓글은 ${MAX_TEXT}자까지 쓸 수 있어요.` });
      if (!tagsOk(text)) return json(400, { error: "사진은 네 장까지 붙일 수 있어요." });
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
      // 끌 때는 예전 이모티콘으로 남은 반응도 같이 지운다
      if (!body.on) for (const [old, now] of Object.entries(OLD_EMOJI)) if (now === body.emoji) await store.setReaction({ postId: body.postId, name: me.name, emoji: old, on: false });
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
    const counts = {}, mine = [], who = {}; // who: 반응마다 누른 사람 이름 (카톡처럼 누가 달았는지 보여 준다)
    reactions.filter(r => r.postId === p.id).forEach(r => {
      const e = OLD_EMOJI[r.emoji] || r.emoji;
      who[e] = who[e] || [];
      if (who[e].includes(r.name)) return; // 예전·새 이모티콘을 둘 다 누른 경우 한 번만
      who[e].push(r.name);
      counts[e] = (counts[e] || 0) + 1;
      if (r.name === myName) mine.push(e);
    });
    return {
      id: p.id, author: author(p), anonymous: p.anonymous, text: p.text, at: p.at,
      mine: p.name === myName, canDelete: p.name === myName || isAdmin,
      reactions: counts, myReactions: mine, reactors: who,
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
