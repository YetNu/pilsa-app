// 관리 권한 — 맡은 일만 되고, 나머지는 서버가 막는다
const test = require("node:test"), assert = require("node:assert/strict");
const { call, tabs, PASSWORD } = require("./fake");
const { PERMS, cleanPerms } = require("../public/js/data");
const req = async (method, url, token, body) => { const r = await call(method, url, { token, body }); let d = {}; try { d = JSON.parse(r.body); } catch {} return { status: r.statusCode, raw: r.body, ...d }; };
const login = name => req("POST", "/api/login", undefined, { name, password: PASSWORD });
const tokenOf = async name => (await login(name)).token;
const ids = PERMS.flatMap(([, l]) => l.map(([id]) => id));
let admin, a; // 전체 관리자, 가람
test.before(async () => { admin = await tokenOf("관리자"); a = await tokenOf("가람"); });
const give = (perms, full = false, name = "가람", by = admin) => req("POST", "/api/admin", by, { action: "setPerms", name, full, perms });

// 권한마다 그 권한으로만 열리는 요청. 내용이 틀려도(400·404) 막힌 것(403)과 구별된다
const USES = {
  "mistake.view": [["GET", "mistakes?admin=1"], ["GET", "mistakes?name=나래"]],
  "mistake.write": [["POST", "mistakes", { action: "save", name: "나래", date: "x" }]],
  "mistake.delete": [["POST", "mistakes", { action: "remove", name: "나래", date: "x" }]],
  "mistake.song": ["addSong", "renameSong", "deleteSong"].map(action => ["POST", "mistakes", { action, id: "없음", name: "" }]),
  "mistake.member": [["POST", "admin", { action: "setMistakeHidden", name: "없음" }]],
  "memo.result": [["GET", "memorize?all=1"]],
  "memo.resultDelete": [["POST", "memorize", { action: "deleteTest", name: "없음" }]],
  "memo.mode": [["POST", "memorize", { action: "setStrict" }], ["POST", "memorize", { action: "setReview" }]],
  "memo.plan": [["POST", "memorize", { action: "setMemoOverride" }]],
  "memo.title": [["POST", "memorize", { action: "setMemoTitles" }]],
  "memo.art": [["POST", "themes", { action: "setMemoArt" }], ["POST", "themes", { action: "clearMemoArt" }]],
  "pilsa.text": [["GET", "chapters"], ["POST", "chapters", {}]],
  "pilsa.plan": [["POST", "admin", { action: "setPilsaOverride" }]],
  "gacha.set": ["addSet", "renameSet", "deleteSet", "setItems"].map(action => ["POST", "gacha", { action, set: "없음" }]),
  "gacha.token": [["POST", "gacha", { action: "setTokens", set: "없음" }]],
  "gacha.log": [["POST", "gacha", { action: "setLogUsed" }], ["POST", "gacha", { action: "deleteLog" }]],
  "design": [["POST", "themes", { action: "setMonth", month: "x" }], ["POST", "themes", { action: "createFull" }], ["POST", "themes", { action: "setCoverPos" }]],
  "sticker": [["POST", "stickers", { action: "delete", id: "없음" }]],
  "member.approve": [["POST", "admin", { action: "approve", name: "없음" }], ["POST", "admin", { action: "reject", name: "없음" }]],
  "member.nick": [["POST", "admin", { action: "setNickname", name: "없음" }], ["POST", "admin", { action: "reorder" }]],
  "member.active": [["POST", "admin", { action: "setActive", name: "없음" }]],
};

test("권한 하나를 주면 그 일만 되고 나머지는 모두 막힌다", async () => {
  assert.deepEqual(ids.filter(id => !USES[id]), ["board.delete"], "새 권한은 여기에도 넣는다");
  for (const on of [null, ...ids]){
    assert.equal((await give(on ? [on] : [])).status, 200);
    const mine = cleanPerms([on]);
    for (const [id, list] of Object.entries(USES)) for (const [method, path, body] of list){
      const { status } = await req(method, `/api/${path}`, a, body);
      assert.equal(status !== 403, mine.includes(id), `${on} → ${id} ${path} ${body ? body.action : ""}: ${status}`);
    }
  }
  await give([]);
});

test("권한을 주고 빼면 다시 로그인하지 않아도 바로 적용되고, 먼저 있어야 하는 권한이 채워진다", async () => {
  assert.deepEqual((await give(["mistake.song"])).perms, ["mistake.view", "mistake.song"]);
  assert.deepEqual((await req("GET", "/api/home", a)).me, { role: "member", perms: ["mistake.view", "mistake.song"] });
  assert.deepEqual((await login("가람")).perms, ["mistake.view", "mistake.song"]);
  await give([]);
  assert.deepEqual((await req("GET", "/api/status", a)).me, { role: "member", perms: [] });
});

test("권한은 전체 관리자만 주고, 본인 것은 못 바꾸고, 모르는 권한·승인 안 된 사람은 거절한다", async () => {
  await give(ids);
  assert.equal((await give(["design"], false, "나래", a)).status, 403);
  assert.equal((await give([], true, "가람", a)).status, 403);
  const list = await req("GET", "/api/admin", a);
  assert.equal(list.status, 200); assert.ok(list.users.every(u => !("perms" in u) && !("role" in u))); assert.ok(!list.raw.includes("passwordHash"));
  assert.equal((await req("POST", "/api/admin", a, { action: "setActive", name: "관리자", active: false })).status, 403);
  assert.equal((await give([], false, "관리자")).status, 400);
  assert.equal((await give(["모름"])).status, 400); assert.equal((await give(["constructor"])).status, 400);
  assert.equal((await give(["design"], false, "대기")).status, 400); assert.equal((await give(["design"], false, "없는사람")).status, 404);
  await give([]);
});

test("전체 관리자였던 사람을 일부 권한으로 바꿀 수 있다", async () => {
  await give([], true); assert.equal((await give(["design"], false, "나래", a)).status, 200);
  assert.equal(tabs.get("회원").rows.find(r => r[0] === "가람")[4], "admin");
  assert.equal((await give(["mistake.view"])).status, 200);
  assert.equal(tabs.get("회원").rows.find(r => r[0] === "가람")[4], "member");
  assert.equal((await give([], false, "나래", a)).status, 403);
  assert.equal((await req("GET", "/api/mistakes?admin=1", a)).status, 200);
  await give([]); await give([], false, "나래");
});

test("나눔: 권한을 받으면 남의 글을 지울 수 있다", async () => {
  await req("POST", "/api/home", admin, { action: "addPost", text: "관리자 글" });
  const first = async () => (await req("GET", "/api/home", a)).posts[0], { id, canDelete } = await first();
  assert.equal(canDelete, false); assert.equal((await req("POST", "/api/home", a, { action: "deletePost", id })).status, 403);
  await give(["board.delete"]); assert.equal((await first()).canDelete, true);
  assert.equal((await req("POST", "/api/home", a, { action: "deletePost", id })).status, 200);
  await give([]);
});
