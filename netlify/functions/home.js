const store = require("./_store");
const { requireUser } = require("./_auth");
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
async function owned(me, kind, id){
  const item = (await store.getBoard())[kind].find(x => x.id === id) || fail(404, "이미 지워졌어요.");
  if (item.name !== me.name && me.role !== "admin") fail(403, "내가 쓴 것만 지울 수 있어요.");
}
const postExists = async id => { if (!(await store.getBoard()).posts.some(p => p.id === id)) fail(404, "지워진 글이에요."); };

exports.handler = endpoint({
  async GET(event){
    const me = await requireUser(event);
    return { posts: boardFor(me, await store.getBoard()), emojis: EMOJIS };
  },
  POST: actions(requireUser, {
    async addPost(me, { text, anonymous }){ await store.addPost({ name: me.name, anonymous: !!anonymous, text: cleanText(text) }); },
    async deletePost(me, { id }){ await owned(me, "posts", id); await store.deletePost(id); },
    async addComment(me, { postId, text, anonymous }){
      const clean = cleanText(text); await postExists(postId);
      await store.addComment({ postId, name: me.name, anonymous: !!anonymous, text: clean });
    },
    async deleteComment(me, { id }){ await owned(me, "comments", id); await store.deleteComment(id); },
    async react(me, { postId, emoji, on }){
      if (!EMOJIS.includes(emoji)) fail(400, "잘못된 요청이에요.");
      await postExists(postId);
      await store.setReaction({ postId, name: me.name, emoji, on: !!on });
      if (!on) for (const [old, now] of Object.entries(OLD_EMOJI)) if (now === emoji) await store.setReaction({ postId, name: me.name, emoji: old, on: false });
    },
  }),
});

// 최신 글이 위로
function boardFor(me, { posts, comments, reactions }){
  const view = x => ({
    id: x.id, author: x.anonymous ? "익명" : x.name, anonymous: x.anonymous, text: x.text, at: x.at,
    mine: x.name === me.name, canDelete: x.name === me.name || me.role === "admin",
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
      comments: comments.filter(c => c.postId === p.id).map(c => ({ ...view(c), isPostAuthor: c.name === p.name && !c.anonymous && !p.anonymous })),
    };
  });
}
