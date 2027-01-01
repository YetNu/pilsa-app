// 나눔 실시간 전달 — Pusher로 실제로 보내지 않고, 보내려던 것을 붙잡아 확인한다
const test = require("node:test"), assert = require("node:assert/strict"), crypto = require("crypto");
const { call, PASSWORD } = require("./fake");
const KEYS = { PUSHER_APP_ID: "3", PUSHER_KEY: "testkey", PUSHER_SECRET: "testsecret", PUSHER_CLUSTER: "ap3" };
const on = () => Object.assign(process.env, KEYS), off = () => Object.keys(KEYS).forEach(k => delete process.env[k]);
let sent = [], reply = async () => ({ ok: true });
globalThis.fetch = async (url, opt) => { sent.push({ url: new URL(url), body: JSON.parse(opt.body), raw: opt.body }); return reply(); };
const req = async (method, token, body) => { const r = await call(method, "/api/home", { token, body }); return { status: r.statusCode, raw: r.body, ...JSON.parse(r.body) }; };
const tokenOf = async name => JSON.parse((await call("POST", "/api/login", { body: { name, password: PASSWORD } })).body).token;
const last = () => JSON.parse(sent.at(-1).body.data);
test.beforeEach(() => { sent = []; reply = async () => ({ ok: true }); on(); });

test("키가 없으면 아무것도 보내지 않고 예전처럼 동작한다", async () => {
  off(); const t = await tokenOf("가람");
  assert.equal((await req("GET", t)).live, null);
  assert.equal((await req("POST", t, { action: "addPost", text: "안녕" })).status, 200);
  assert.equal((await req("POST", t, { action: "liveAuth", socketId: "1.2" })).status, 400);
  assert.equal(sent.length, 0);
});

test("로그인한 사람만 들을 수 있고, 비밀 키는 화면으로 나가지 않는다", async () => {
  const t = await tokenOf("가람"), r = await req("GET", t);
  assert.deepEqual(r.live, { key: "testkey", cluster: "ap3", channel: "private-board" }); assert.ok(!r.raw.includes("testsecret"));
  assert.equal((await req("POST", undefined, { action: "liveAuth", socketId: "1.2" })).status, 401);
  assert.equal((await req("POST", t, { action: "liveAuth", socketId: "1.2:private-x" })).status, 400);
  const mac = crypto.createHmac("sha256", "testsecret").update("1.2:private-board").digest("hex");
  assert.equal((await req("POST", t, { action: "liveAuth", socketId: "1.2" })).auth, `testkey:${mac}`);
});

test("글·댓글·반응·지우기가 바로 전달되고, 익명 이름은 새지 않는다", async () => {
  const a = await tokenOf("가람"), b = await tokenOf("나래");
  const { change } = await req("POST", a, { action: "addPost", text: "비밀", anonymous: true, socketId: "1.2" });
  assert.equal(last().post.author, "익명"); assert.ok(!sent[0].raw.includes("가람")); assert.equal(sent[0].body.socket_id, "1.2");
  const { url, raw } = sent[0], q = url.search.slice(1).split("&auth_signature=");
  assert.equal(url.host, "api-ap3.pusher.com"); assert.equal(url.searchParams.get("body_md5"), crypto.createHash("md5").update(raw).digest("hex"));
  assert.equal(q[1], crypto.createHmac("sha256", "testsecret").update(`POST\n/apps/3/events\n${q[0]}`).digest("hex"));
  const postId = change.post.id;
  assert.equal((await req("GET", b)).posts[0].id, postId);
  await req("POST", a, { action: "addComment", postId, text: "또 나", anonymous: true });
  assert.ok(!sent.at(-1).raw.includes("가람")); assert.equal(last().comment.isPostAuthor, false);
  const commentId = last().comment.id;
  await req("POST", b, { action: "react", postId, emoji: "🙏", on: true });
  assert.deepEqual(last(), { type: "react", postId, emoji: "🙏", on: true, name: "나래" });
  await req("POST", a, { action: "deleteComment", id: commentId }); assert.deepEqual(last(), { type: "deleteComment", id: commentId });
  const n = sent.length;
  assert.equal((await req("POST", b, { action: "deletePost", id: postId })).status, 403); assert.equal(sent.length, n);
  await req("POST", a, { action: "deletePost", id: postId }); assert.deepEqual(last(), { type: "deletePost", id: postId });
});

test("Pusher가 멈춰도 글은 저장되고, 너무 긴 글은 새로 받으라고만 알린다", async () => {
  const t = await tokenOf("가람");
  reply = async () => { throw new Error("멈춤"); };
  assert.equal((await req("POST", t, { action: "addPost", text: "그래도 남는다" })).status, 200);
  assert.equal((await req("GET", t)).posts[0].text, "그래도 남는다");
  reply = async () => ({ ok: true });
  await req("POST", t, { action: "addPost", text: "\n가\"".repeat(600) + "가" });
  assert.ok(Buffer.byteLength(sent.at(-1).raw) < 10240);
  await req("POST", t, { action: "addPost", text: "😀\"".repeat(660) + "가".repeat(20) });
  assert.ok(Buffer.byteLength(sent.at(-1).raw) < 10240);
});
