const store = require("./_store");
const live = require("./_live");
const { requireUser, meView } = require("./_auth");
const { hasPerm } = require("../../public/js/data");
const { endpoint, actions, fail } = require("./_http");

// 나눔 — 글·댓글·반응. 익명이면 시트에는 이름이 남지만 응답에는 절대 담지 않는다 (내 것인지만 mine으로)
const EMOJIS = ["❤️", "🙏", "👍", "😊", "😭", "😡"];
const OLD_EMOJI = { "😢": "😭" }; // 예전 반응은 새 이모티콘으로 센다
const MAX_TEXT = 2000;
// 글 맨 앞의 표시 — 이모티콘 [[s:<id>]] 하나(stickers.js), 사진 [[p:<id>]] 네 장까지(photos.js)
const TAGS = /^(?:\[\[(?:s:[a-z0-9]{4,24}|p:[a-z0-9]{10,40})\]\]\s*)+/;

function cleanText(raw){
  const text = typeof raw === "string" ? raw.trim() : "", tags = (TAGS.exec(text) || [""])[0];
  if (!text) fail(400, "내용을 적어 주세요.");
  if (text.length - tags.length > MAX_TEXT) fail(400, `${MAX_TEXT}자까지 쓸 수 있어요.`);
  if (tags.split("[[s:").length > 2 || tags.split("[[p:").length > 5) fail(400, "사진은 네 장까지 붙일 수 있어요.");
  return text;
}
// 글·댓글 찾기 — 방금 올라온 글은 담아 둔 것에 아직 없을 수 있어, 없으면 시트를 새로 읽어 한 번 더 본다
async function findItem(kind, id){
  const look = async () => (await store.getBoard())[kind].find(x => x.id === id);
  const item = await look(); if (item) return item;
  await store.refresh(); return look();
}
async function owned(me, kind, id){
  const item = (await findItem(kind, id)) || fail(404, "이미 지워졌어요.");
  if (item.name !== me.name && !hasPerm(me, "board.delete")) fail(403, "내가 쓴 것만 지울 수 있어요.");
}
const needPost = async id => (await findItem("posts", id)) || fail(404, "지워진 글이에요.");
// 바뀐 것을 접속한 사람들에게 바로 보내고, 보낸 화면에도 같은 것을 돌려준다
async function tell(socketId, change){ await live.send(change, socketId); return { ok: true, change }; }

exports.handler = endpoint({
  async GET(event){
    const me = await requireUser(event);
    return { posts: boardFor(me, await store.getBoard()), emojis: EMOJIS, live: live.publicConfig(), me: meView(me) };
  },
  POST: actions(requireUser, {
    async liveAuth(me, { socketId }){ return { auth: live.authorize(socketId) || fail(400, "잘못된 요청이에요.") }; },
    async addPost(me, { text, anonymous, socketId }){
      const p = await store.addPost({ name: me.name, anonymous: !!anonymous, text: cleanText(text) });
      return tell(socketId, { type: "post", post: shown(p) });
    },
    async deletePost(me, { id, socketId }){ await owned(me, "posts", id); await store.deletePost(id); return tell(socketId, { type: "deletePost", id }); },
    async addComment(me, { postId, text, anonymous, socketId }){
      const clean = cleanText(text), post = await needPost(postId);
      const c = await store.addComment({ postId, name: me.name, anonymous: !!anonymous, text: clean });
      return tell(socketId, { type: "comment", postId, comment: { ...shown(c), isPostAuthor: byPostAuthor(c, post) } });
    },
    async deleteComment(me, { id, socketId }){ await owned(me, "comments", id); await store.deleteComment(id); return tell(socketId, { type: "deleteComment", id }); },
    async react(me, { postId, emoji, on, socketId }){
      if (!EMOJIS.includes(emoji)) fail(400, "잘못된 요청이에요.");
      await needPost(postId);
      await store.setReaction({ postId, name: me.name, emoji, on: !!on });
      if (!on) for (const [old, now] of Object.entries(OLD_EMOJI)) if (now === emoji) await store.setReaction({ postId, name: me.name, emoji: old, on: false });
      return tell(socketId, { type: "react", postId, emoji, on: !!on, name: me.name });
    },
  }),
});

// 누구에게나 보여도 되는 모습 — 익명이면 이름을 뺀다 (실시간으로 보내는 것도 이것)
const shown = x => ({ id: x.id, author: x.anonymous ? "익명" : x.name, anonymous: x.anonymous, text: x.text, at: x.at });
const byPostAuthor = (c, p) => c.name === p.name && !c.anonymous && !p.anonymous;
// 최신 글이 위로
function boardFor(me, { posts, comments, reactions }){
  const view = x => ({
    ...shown(x), mine: x.name === me.name, canDelete: x.name === me.name || hasPerm(me, "board.delete"),
  });
  return posts.slice().reverse().map(p => {
    const who = {}; // 반응마다 누른 사람
    reactions.filter(r => r.postId === p.id).forEach(r => { const e = OLD_EMOJI[r.emoji] || r.emoji; (who[e] = who[e] || new Set()).add(r.name); });
    const entries = Object.entries(who);
    return {
      ...view(p),
      reactions: Object.fromEntries(entries.map(([e, names]) => [e, names.size])),
      myReactions: entries.filter(([, names]) => names.has(me.name)).map(([e]) => e),
      reactors: Object.fromEntries(entries.map(([e, names]) => [e, [...names]])),
      comments: comments.filter(c => c.postId === p.id).map(c => ({ ...view(c), isPostAuthor: byPostAuthor(c, p) })),
    };
  });
}
