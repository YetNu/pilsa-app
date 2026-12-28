// 앱이 꼭 지켜야 하는 약속 — 서버 코드를 가짜 시트에 붙여 처음부터 끝까지 부른다. 실행: npm test
const test = require("node:test"), assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { call, tabs, PASSWORD, verseText } = require("./fake");
const D = require("../public/js/data");

const req = async (method, url, opt) => { const r = await call(method, url, opt); let data = {}; try { data = JSON.parse(r.body); } catch {} return { status: r.statusCode, ...data, raw: r.body }; };
const login = (name, password = PASSWORD) => req("POST", "/api/login", { body: { name, password } });
const tokenOf = async name => (await login(name)).token;
const rows = (book, ch, n) => Array.from({ length: n }, (_, i) => ({ verse: i + 1, content: verseText(book, ch, i + 1) }));

test("로그인: 맞으면 되고, 틀린 비밀번호·없는 사람·승인 전·비활성은 안 된다", async () => {
  assert.equal((await login("가람")).status, 200);
  assert.equal((await login("가람", "틀림")).status, 401);
  assert.equal((await login("없는사람")).status, 401);
  assert.equal((await login("대기")).status, 403);
  assert.equal((await login("쉼")).status, 403);
});

test("로그인하지 않으면 아무 데이터도 못 본다", async () => {
  for (const p of ["status", "home", "memorize", "gacha", "admin", "mistakes", "chapters?book=창세기&chapter=1"]) assert.equal((await req("GET", `/api/${p}`)).status, 401, p);
});

test("코드에 적힌 글자로 만든 가짜 관리자 표는 통하지 않는다", async () => {
  const forged = jwt.sign({ name: "관리자", role: "admin" }, "local-dev-insecure-secret-change-me");
  assert.equal((await req("GET", "/api/admin", { token: forged })).status, 401);
});

test("비활성으로 바꾸면 이미 로그인한 사람도 바로 막힌다", async () => {
  const admin = await tokenOf("관리자"), t = await tokenOf("나래");
  await req("POST", "/api/admin", { token: admin, body: { action: "setActive", name: "나래", active: false } });
  const blocked = (await req("GET", "/api/status", { token: t })).status;
  await req("POST", "/api/admin", { token: admin, body: { action: "setActive", name: "나래", active: true } });
  assert.equal(blocked, 401);
  assert.equal((await req("GET", "/api/status", { token: t })).status, 200);
});

test("회원은 관리자 일을 할 수 없다", async () => {
  const t = await tokenOf("가람");
  assert.equal((await req("GET", "/api/admin", { token: t })).status, 403);
  for (const [p, action] of [["admin", "setActive"], ["memorize", "setReview"], ["gacha", "setTokens"], ["themes", "delete"], ["stickers", "delete"], ["mistakes", "save"], ["mistakes", "remove"], ["mistakes", "addSong"], ["mistakes", "deleteSong"]])
    assert.equal((await req("POST", `/api/${p}`, { token: t, body: { action } })).status, 403, `${p} ${action}`);
});

test("필사: 똑같이 쓰면 100% 통과하고, 한 글자 틀리거나 비우면 통과하지 못한다", async () => {
  const token = await tokenOf("가람"), send = r => req("POST", "/api/submit", { token, body: { book: "마태복음", chapter: 1, rows: r } });
  const good = rows("마태복음", 1, 12);
  assert.equal((await send([])).ok, false);
  const bad = structuredClone(good); bad[4].content = bad[4].content.replace("시험", "시헌");
  const r = await send(bad);
  assert.equal(r.ok, false); assert.match(r.message, /^5절/); assert.ok(!r.raw.includes("시험용"), "정답이 새면 안 된다");
  assert.equal((await send(good.slice(1))).ok, false);
  assert.deepEqual((await req("GET", "/api/status", { token })).done, []);
  assert.equal((await send(good)).ok, true);
  assert.deepEqual((await req("GET", "/api/status", { token })).done, ["마태복음|1"]);
  assert.deepEqual((await req("GET", "/api/status", { token: await tokenOf("나래") })).done, []);
});

test("암기: 체크와 해제가 본인 것에만 남는다", async () => {
  const token = await tokenOf("가람"), check = (verse, done) => req("POST", "/api/memorize", { token, body: { action: "check", chapter: 9, verse, done } });
  await check(1, true); await check(2, true); await check(1, false);
  const { checks } = await req("GET", "/api/memorize", { token });
  assert.deepEqual(checks["가람"], ["9:2"]); assert.equal(checks["나래"], undefined);
  assert.equal((await check(99, true)).status, 400);
});

test("암기 시험·테스트: 지금 모드 쪽에만 기록되고 관리자가 지울 수 있다", async () => {
  const token = await tokenOf("가람"), admin = await tokenOf("관리자");
  const submit = kind => req("POST", "/api/memorize", { token, body: { action: "submitTest", kind, chapter: 9, from: 1, to: 2, answers: [{ verse: 1, text: "가" }, { verse: 2, text: "나" }, { verse: 3, text: "범위 밖" }] } });
  assert.equal((await submit("practice")).ok, true); assert.equal((await submit("exam")).status, 400);
  await req("POST", "/api/memorize", { token: admin, body: { action: "setReview", on: true } });
  assert.equal((await submit("exam")).ok, true); assert.equal((await submit("practice")).status, 400);
  const { myTests } = await req("GET", "/api/memorize", { token });
  assert.deepEqual(myTests.map(t => t.kind).sort(), ["exam", "practice"]);
  assert.equal(myTests[0].answers.length, 2);
  await req("POST", "/api/memorize", { token: admin, body: { action: "deleteTest", name: "가람", at: myTests[0].at, kind: myTests[0].kind } });
  assert.equal((await req("GET", "/api/memorize?all=1", { token: admin })).tests.length, 1);
});

test("장 제목: 저장하면 모두에게 보인다", async () => {
  const token = await tokenOf("관리자");
  await req("POST", "/api/memorize", { token, body: { action: "setMemoTitles", titles: { 9: [{ from: 1, to: 21, text: "나팔" }] } } });
  assert.deepEqual((await req("GET", "/api/memorize", { token: await tokenOf("나래") })).memoTitles, { 9: [{ from: 1, to: 21, text: "나팔" }] });
});

test("나눔: 익명은 이름이 새지 않고, 남의 글은 관리자만 지운다", async () => {
  const a = await tokenOf("가람"), b = await tokenOf("나래"), admin = await tokenOf("관리자");
  const post = (token, body) => req("POST", "/api/home", { token, body });
  await post(a, { action: "addPost", text: "비밀 고백", anonymous: true });
  const seen = await req("GET", "/api/home", { token: b });
  assert.equal(seen.posts[0].author, "익명"); assert.ok(!seen.raw.includes("가람"), "익명 이름이 새면 안 된다");
  const id = seen.posts[0].id;
  await post(b, { action: "addComment", postId: id, text: "힘내요" }); await post(b, { action: "react", postId: id, emoji: "🙏", on: true });
  const again = (await req("GET", "/api/home", { token: a })).posts[0];
  assert.equal(again.comments[0].text, "힘내요"); assert.deepEqual(again.reactors, { "🙏": ["나래"] });
  assert.equal((await post(b, { action: "deletePost", id })).status, 403);
  assert.equal((await post(admin, { action: "deletePost", id })).status, 200);
});

test("뽑기: 준 기회만큼만 뽑히고 기록이 그 수만큼 남는다", async () => {
  const admin = await tokenOf("관리자"), token = await tokenOf("가람");
  await req("POST", "/api/gacha", { token: admin, body: { action: "setItems", set: "1", items: [{ type: "win", text: "커피" }, { type: "lose", text: "꽝" }] } });
  await req("POST", "/api/gacha", { token: admin, body: { action: "setTokens", set: "1", name: "가람", count: 2 } });
  const draw = () => req("POST", "/api/gacha", { token, body: { action: "draw", set: "1" } });
  assert.deepEqual([(await draw()).status, (await draw()).status, (await draw()).status], [200, 200, 400]);
  assert.equal((await req("GET", "/api/gacha?mine=1", { token })).log.length, 2);
  // 최근 뽑기: 뽑기를 골라 보면 다른 뽑기의 기록은 빠진다
  await req("POST", "/api/gacha", { token: admin, body: { action: "addSet", id: "77", name: "둘째 뽑기" } });
  assert.equal((await req("GET", "/api/gacha?recent=1&set=1", { token })).log.length, 2);
  assert.equal((await req("GET", "/api/gacha?recent=1&set=77", { token })).log.length, 0);
  await req("POST", "/api/gacha", { token: admin, body: { action: "deleteSet", set: "77" } });
});

test("본문: 한 장을 고쳐도 다른 장은 그대로다", async () => {
  const token = await tokenOf("관리자"), before = tabs.get("본문").rows.filter(r => r[0] && r[0] !== "창세기").length;
  await req("POST", "/api/chapters", { token, body: { book: "창세기", chapter: 1, verses: [{ verse: 1, content: "새 본문" }] } });
  assert.deepEqual((await req("GET", "/api/chapters?book=창세기&chapter=1", { token })).verses, [{ verse: 1, text: "새 본문" }]);
  assert.equal((await req("GET", "/api/chapters?book=창세기&chapter=2", { token })).verses.length, 8);
  assert.equal(tabs.get("본문").rows.filter(r => r[0] && r[0] !== "창세기").length, before);
});

test("배정: 필사 238장·암기 404절이 빠짐도 겹침도 없고, 지난 날짜 배정은 그대로다", () => {
  const walk = fn => { const out = []; for (let d = "2026-07-19", i = 0; i < 1200; i++, d = D.addDays(d, 1)) out.push(...fn(d)); return out; };
  const pilsa = walk(d => D.dateToDayIndices(d, "2026-07-19"));
  assert.deepEqual(pilsa, Array.from({ length: 238 }, (_, i) => i));
  const memo = walk(d => D.getMemoVersesForDate(d, "2026-10-11", 9)).map(v => `${v.chapter}:${v.verse}`);
  assert.equal(memo.length, 404); assert.equal(new Set(memo).size, 404); assert.equal(memo[0], "9:1");
  assert.deepEqual(D.dateToDayIndices("2026-12-01", "2026-07-19"), []);
  assert.equal(D.BIBLE_BOOKS.reduce((n, b) => n + b.chapters, 0) + D.REVELATION.verses.length, 1189);
});

test("책 디자인·퍼즐 그림: 올리면 그 달 디자인이 되고 네 모서리가 생기고, 바꾸면 안 쓰는 디자인은 사라진다", async () => {
  const token = await tokenOf("관리자"), b64 = v => Buffer.from(v).toString("base64");
  const png = Buffer.alloc(32); png.write("\x89PNG", 0, "latin1"); png.writeUInt32BE(40, 16); png.writeUInt32BE(30, 20);
  const post = body => req("POST", "/api/themes", { token, body });
  const files = [...["cover.css", "page-art.css", "page-plain.css"].map(file => ({ file, data: b64(".bk-theme--새이름{ background:url(/themes/새이름/cover.png) }") })), { file: "cover.png", data: b64(png) }, { file: "corner-tl.png", data: b64(png) }];
  const a = await post({ action: "createFull", name: "겨울", swatch: ["#ffffff"], files, month: "2026-12" });
  assert.equal(a.status, 200);
  const id = a.months["2026-12"];
  const css = await call("GET", `/api/themes/${id}/cover.css`);
  assert.equal(Buffer.from(css.body, "base64").toString(), `.bk-theme--${id}{ background:url(/api/themes/${id}/cover.png) }`);
  for (const k of ["tl", "tr", "bl", "br"]) assert.equal((await call("GET", `/api/themes/${id}/corner-${k}.svg`)).statusCode, 200, k);
  assert.equal((await post({ action: "createFull", name: "빠짐", files: files.slice(1) })).status, 400);
  const pos = await post({ action: "setCoverPos", id, x: 20, y: 80, z: 150 });
  assert.deepEqual(pos.themes.find(t => t.id === id).coverPos, { x: 20, y: 80, z: 150 });
  const art = await post({ action: "setMemoArt", chapter: 9, kind: "plain", file: "x.png", data: b64(png) });
  assert.equal((await call("GET", art.memoArt[9].plain)).statusCode, 200);
  assert.equal((await post({ action: "clearMemoArt", chapter: 9, kind: "plain", known: {} })).memoArt[9], undefined);
  const gone = await post({ action: "setMonth", month: "2026-12", id: "", drop: true });
  assert.deepEqual([gone.months, gone.themes.length], [{}, 1]);
  assert.equal((await call("GET", `/api/themes/${id}/cover.css`)).statusCode, 404);
});

test("이모티콘·나눔 사진: 올린 그림이 그대로 나오고 지우면 사라진다", async () => {
  const admin = await tokenOf("관리자"), member = await tokenOf("가람"), data = Buffer.from("그림").toString("base64");
  const post = body => req("POST", "/api/stickers", { token: admin, body });
  const { stickers: [a] } = await post({ action: "add", name: "하트", type: "image/png", data });
  const b = (await post({ action: "add", name: "별", type: "image/png", data })).stickers[1];
  assert.deepEqual((await post({ action: "move", id: b.id, dir: -1 })).stickers.map(s => s.name), ["별", "하트"]);
  assert.equal((await call("GET", `/api/stickers/${a.id}`)).body, data);
  assert.deepEqual((await post({ action: "delete", id: a.id })).stickers.map(s => s.name), ["별"]);
  const photo = await req("POST", "/api/photos", { token: member, body: { type: "image/jpeg", data } });
  assert.equal((await call("GET", `/api/photos/${photo.id}`)).body, data);
  assert.equal((await req("POST", "/api/photos", { token: member, body: { type: "image/svg+xml", data } })).status, 400);
});

test("형광펜: 칠한 절이 본인 것에만 남고, 색을 바꾸거나 지울 수 있다", async () => {
  const token = await tokenOf("가람"), other = await tokenOf("나래");
  const mark = (verse, color, book = "마태복음", chapter = 5) => req("POST", "/api/markers", { token, body: { book, chapter, verse, color } });
  const list = async (t = token, q = "") => (await req("GET", `/api/markers${q}`, { token: t })).marks.map(m => [m.book, m.chapter, m.verse, m.color, m.text].filter(x => x !== undefined));
  assert.equal((await req("GET", "/api/markers")).status, 401);
  assert.equal((await mark(3, "yellow")).status, 200); await mark(4, "pink");
  assert.deepEqual(await list(), [["마태복음", 5, 3, "yellow"], ["마태복음", 5, 4, "pink"]]);
  await mark(3, "orange"); await mark(4, "");
  assert.deepEqual(await list(token, "?text=1"), [["마태복음", 5, 3, "orange", verseText("마태복음", 5, 3)]]);
  assert.deepEqual(await list(other), []);
  for (const bad of [mark(0, "yellow"), mark("3", "yellow"), mark(3, "red"), mark(3, "yellow", "없는책"), mark(3, "yellow", "마태복음", 99)]) assert.equal((await bad).status, 400);
});

test("형광펜 폴더: 한 절을 여러 폴더에 담고, 폴더를 지우거나 색을 바꿔도 칠한 절은 남는다", async () => {
  const token = await tokenOf("나래"), at = { book: "마태복음", chapter: 5, verse: 7 };
  const post = body => req("POST", "/api/markers", { token, body }), get = () => req("GET", "/api/markers", { token });
  await post({ ...at, color: "yellow" });
  assert.deepEqual((await get()).marks[0].folders, []);
  await post({ action: "addFolder", id: "aaaaaa", name: "위로" }); await post({ action: "addFolder", id: "bbbbbb", name: "기도" });
  assert.equal((await post({ action: "setFolders", ...at, folders: ["aaaaaa", "bbbbbb", "zzzzzz"] })).status, 200);
  const before = (await get()).marks[0];
  await post({ ...at, color: "blue" });
  assert.deepEqual((await get()).marks[0], { ...before, color: "blue", folders: ["aaaaaa", "bbbbbb"] });
  assert.deepEqual((await post({ action: "renameFolder", id: "aaaaaa", name: "힘이 되는 말씀" })).folders.map(f => f.name), ["힘이 되는 말씀", "기도"]);
  // 넣은 순서대로, 순서를 바꾸면 바꾼 대로. 지운 구절은 순서에서도 빠진다
  await post({ ...at, verse: 2, color: "pink" }); await post({ action: "setFolders", ...at, verse: 2, folders: ["aaaaaa"] });
  const order = async () => (await get()).folders[0].order;
  assert.deepEqual(await order(), ["마태복음|5|7", "마태복음|5|2"]);
  await post({ action: "sortFolder", id: "aaaaaa", order: ["마태복음|5|2", "없는|1|1"] });
  assert.deepEqual(await order(), ["마태복음|5|2", "마태복음|5|7"]);
  await post({ ...at, verse: 2, color: "" });
  assert.deepEqual(await order(), ["마태복음|5|7"]);
  await post({ action: "deleteFolder", id: "bbbbbb" });
  const now = await get();
  assert.deepEqual([now.marks.length, now.marks[0].folders, now.folders.length], [1, ["aaaaaa"], 1]);
  for (const bad of [{ action: "addFolder", id: "cccccc", name: " " }, { action: "addFolder", id: "cccccc", name: "힘이 되는 말씀" }, { action: "addFolder", id: "x", name: "가" }, { action: "없음" }]) assert.equal((await post(bad)).status, 400);
  assert.equal((await post({ action: "setFolders", ...at, verse: 8, folders: [] })).status, 404);
});

test("오답노트: 본인과 관리자가 적고, 기록은 본인만 보고, 같은 날 다시 저장하면 고른 항목만 바뀐다", async () => {
  const admin = await tokenOf("관리자"), token = await tokenOf("가람"), other = await tokenOf("나래");
  const item = (st = "fail") => ({ st });
  const own = (items, date = "2026-12-20", name = "가람", who = token) => req("POST", "/api/mistakes", { token: who, body: { action: "save", name, date, items } });
  const save = (items, date = "2026-12-20", name = "가람") => req("POST", "/api/mistakes", { token: admin, body: { action: "save", name, date, items } });
  // 탭이 아직 없어도 빈 기록으로 열리고, 처음 저장할 때 머리글과 함께 만들어진다
  assert.deepEqual(await req("GET", "/api/mistakes", { token }).then(r => [r.status, r.days, r.songs]), [200, [], []]);
  assert.equal(tabs.has("오답기록"), false);
  assert.equal((await save({ "기본제식|좌향좌": item(), "해군동작|아홉": item() })).updated, false);
  await save({ "기본제식|좌향좌": item() }, "2026-12-26");
  assert.equal((await own({ "기본제식|좌향좌": { st: "fail", memo: " 늦어요 " } })).days[1].items["기본제식|좌향좌"].memo, "늦어요");
  // 관리자도 부족한 점을 적을 수 있고, 글을 보내지 않으면 적혀 있던 글이 남는다
  assert.equal((await save({ "기본제식|좌향좌": { st: "fail", memo: "관리자 글" } })).days[1].items["기본제식|좌향좌"].memo, "관리자 글");
  await own({ "기본제식|좌향좌": { st: "fail", memo: "늦어요" } });
  const again = await save({ "해군동작|아홉": item("pass"), "기본제식|좌향좌": item() });
  assert.equal(again.updated, true);
  // 단원은 관리자가 적지 않은 항목도 스스로 적을 수 있고, 남의 기록에는 못 적는다
  assert.deepEqual((await own({ "기본제식|우향우": { st: "pass", memo: "" } }, "2026-12-19", "나래", other)).days.map(d => d.date), ["2026-12-19"]);
  assert.equal((await own({ "기본제식|좌향좌": item() }, "2026-12-20", "가람", other)).status, 403);
  assert.equal((await own({ "기본제식|좌향좌": { st: "fail", memo: "가".repeat(501) } })).status, 400);
  const { days } = await req("GET", "/api/mistakes", { token });
  assert.deepEqual(days.map(d => d.date), ["2026-12-26", "2026-12-20"]);
  assert.deepEqual(days[1].items, { "기본제식|좌향좌": { st: "fail", memo: "늦어요" }, "해군동작|아홉": { st: "pass", memo: "" } });
  // 시트에는 항목마다 한 줄 — 다시 저장한 항목은 줄이 늘지 않고 그 줄이 바뀐다
  const sheet = tabs.get("오답기록").rows;
  assert.deepEqual(sheet[0].slice(0, 4), ["이름", "연습 일자", "구간", "세부 항목"]);
  assert.deepEqual(sheet.slice(1).filter(r => r[0] === "가람").map(r => r.slice(0, 8)), [
    ["가람", "2026-12-20", "기본제식", "좌향좌", "", "", "불통과", "늦어요"],
    ["가람", "2026-12-20", "해군동작", "아홉", "", "", "통과", ""],
    ["가람", "2026-12-26", "기본제식", "좌향좌", "", "", "불통과", ""]]);
  // 예전 방식으로 적힌 기록도 읽는다 — 교정 완료 = 통과, 나머지 = 불통과. 다시 저장해도 옛 칸은 지우지 않는다
  sheet[1][4] = "박자 느림"; sheet[1][5] = "보통"; sheet[1][6] = "교정 진행 중"; sheet[2][6] = "교정 완료";
  await save({ "공군1동작|십이-원": item() });
  assert.deepEqual(Object.values((await req("GET", "/api/mistakes", { token })).days[1].items).map(o => o.st), ["fail", "pass", "fail"]);
  await save({ "기본제식|좌향좌": item("pass") });
  assert.deepEqual(tabs.get("오답기록").rows[1].slice(4, 8), ["박자 느림", "보통", "통과", "늦어요"]);
  // 남의 기록은 못 본다
  assert.deepEqual((await req("GET", "/api/mistakes", { token: other })).days.map(d => d.date), ["2026-12-19"]);
  for (const q of ["name=가람", "admin=1"]) assert.equal((await req("GET", `/api/mistakes?${q}`, { token: other })).status, 403, q);
  assert.equal((await req("GET", "/api/mistakes?name=가람", { token: admin })).days.length, 2);
  const { users, all } = await req("GET", "/api/mistakes?admin=1", { token: admin });
  assert.deepEqual(users, ["관리자", "가람", "나래"]);
  // 전체 현황 — 모든 단원의 통과·불통과만 (부족한 점은 빼고)
  assert.deepEqual([all.관리자, all.나래], [[], [{ date: "2026-12-19", items: { "기본제식|우향우": { st: "pass" } } }]]);
  assert.deepEqual(all.가람[1].items["기본제식|좌향좌"], { st: "pass" });
  // 평가를 보지 않는 사람은 전체 현황에서만 뺀다 — 기록은 남고 다시 넣을 수 있다
  const hide = (who, name, hidden) => req("POST", "/api/admin", { token: who, body: { action: "setMistakeHidden", name, hidden } });
  assert.equal((await hide(token, "나래", true)).status, 403);
  assert.equal((await hide(admin, "없는사람", true)).status, 404);
  await hide(admin, "나래", true); await hide(admin, "관리자", true);
  const shown = await req("GET", "/api/mistakes?admin=1", { token: admin });
  assert.deepEqual([shown.users, Object.keys(shown.all)], [["가람"], ["가람"]]);
  assert.equal((await req("GET", "/api/mistakes", { token: other })).days.length, 1);
  assert.deepEqual((await req("GET", "/api/admin", { token: admin })).users.filter(u => u.mistakeHidden).map(u => u.name), ["관리자", "나래"]);
  await hide(admin, "나래", false); await hide(admin, "관리자", false);
  assert.deepEqual((await req("GET", "/api/mistakes?admin=1", { token: admin })).users, ["관리자", "가람", "나래"]);
  // 잘못된 기록은 받지 않는다 — 없는 항목·값·날짜
  for (const bad of [save({ "기본제식|좌향좌": item("") }), save({ "기본제식|좌향좌": item("need") }), save({ "기본제식|없음": item() }), save({ "constructor|name": item() }),
    save({}), save({ "기본제식|좌향좌": item() }, "2026-02-30")]) assert.equal((await bad).status, 400);
  assert.equal((await save({ "기본제식|좌향좌": item() }, "2026-12-20", "대기")).status, 404);
  assert.equal((await req("GET", "/api/mistakes", { token })).days.length, 2);
  // 지우기 — 본인과 관리자만, 그날 것 모두. 다른 날·다른 사람 기록은 그대로
  const remove = (who, date, name = "가람") => req("POST", "/api/mistakes", { token: who, body: { action: "remove", name, date } });
  assert.equal((await remove(other, "2026-12-20")).status, 403);
  assert.equal((await remove(token, "2026-02-30")).status, 400);
  assert.deepEqual((await remove(token, "2026-12-20")).days.map(d => d.date), ["2026-12-26"]);
  assert.deepEqual((await remove(admin, "2026-12-20")).days.length, 1); // 이미 지웠어도 탈이 없다
  assert.deepEqual(tabs.get("오답기록").rows.slice(1).map(r => r.slice(0, 2)), [["가람", "2026-12-26"], ["나래", "2026-12-19"]]);
});

test("오답노트 공연곡: 이름을 바꿔도 기록이 이어지고, 지우면 목록에서 빠진다", async () => {
  const admin = await tokenOf("관리자"), post = body => req("POST", "/api/mistakes", { token: admin, body });
  const { songs: [song] } = await post({ action: "addSong", name: " 첫 곡 " });
  assert.equal(song.name, "첫 곡");
  assert.equal((await post({ action: "addSong", name: "첫 곡" })).status, 400);
  assert.equal((await post({ action: "addSong", name: " " })).status, 400);
  const key = `공연동작|${song.id}`, items = { [key]: { st: "fail" } };
  assert.equal((await post({ action: "save", name: "나래", date: "2026-12-20", items })).status, 200);
  assert.deepEqual((await post({ action: "renameSong", id: song.id, name: "새 이름" })).songs, [{ id: song.id, name: "새 이름" }]);
  assert.equal(tabs.get("오답기록").rows.at(-1)[3], "새 이름"); // 지난 기록에 적힌 곡 이름도 바뀐다
  const mine = await req("GET", "/api/mistakes", { token: await tokenOf("나래") });
  assert.deepEqual([mine.songs[0].name, Object.keys(mine.days[0].items)], ["새 이름", [key]]);
  assert.deepEqual((await post({ action: "deleteSong", id: song.id })).songs, []);
  assert.equal((await post({ action: "deleteSong", id: song.id })).status, 404);
  assert.equal((await post({ action: "save", name: "나래", date: "2026-12-20", items })).status, 400);
});
