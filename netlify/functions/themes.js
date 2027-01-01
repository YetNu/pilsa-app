const { requirePerm } = require("./_auth");
const { openStore, sendFile, decode } = require("./_blobs");
const { endpoint, fail } = require("./_http");

// 성경책 디자인과 암기 퍼즐 그림. 기본 디자인 "white"(흰색)는 public/themes/white 의 고정 파일이고, 올린 것은 Netlify Blobs("book-themes")에 있다
//
// GET  /api/themes → { default, themes:[{ id, name, swatch, cover?, coverPos? }], months, memoArt, rev }  (누구나 — 로그인 전 표지도 디자인을 따라서)
// GET  /api/themes/<id>/<파일> · /api/themes/memo/<장>/<파일> → 파일 (누구나)
// POST (관리자)
//   createFull { name, swatch, files:[{ file, data(base64) }], month } — 그림으로 만든 디자인을 올려 그 달에 넣는다
//   setMonth { month:"YYYY-MM", id, drop }  (id가 비면 기본 디자인으로. drop: 다른 달에도 안 쓰면 지운다)
//   setCoverPos { id, x, y, z, w, h, r }  (표지 그림 자리 % · 확대 % · 그림 크기 px · 맞춘 틀의 가로:세로)
//   setMemoArt { chapter, kind:"plain"|"title", file, data, known } · clearMemoArt { chapter, kind, known }
//
// 저장소 안: "index" = { default, themes:[{ id, name, swatch, files, ready, at, coverPos? }], months:{ "2026-12": id }, memoArt:{ "9":{ plain, title } }, rev },
//           "f/<id>/<파일>" = 디자인 파일, "m/<장>/<파일>" = 암기 퍼즐 그림
const BUILTIN = [{ id: "white", name: "흰색", swatch: ["#FBF8F3", "#E2DACD"], builtin: true }];
const PARTS = ["cover.css", "page-art.css", "page-plain.css"];
const IMAGE = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
const TYPES = { ...IMAGE, css: "text/css; charset=utf-8", svg: "image/svg+xml" };
const MAX_MB = 4, MAX_FILES = 40;
const PLACEHOLDER = "새이름"; // 빈 도안(public/themes/_도안) 안의 이름 — 올릴 때 디자인 번호로 바꾼다
const extOf = file => String(file || "").split(".").pop().toLowerCase();

// 배포된 저장소는 방금 쓴 목록을 곧바로 못 읽을 때가 있다(예전 목록이 옴) — 그대로 고쳐 쓰면 바로 전에 넣은 것이 사라진다.
// 그래서 목록에 바뀐 번호(rev)를 붙이고, ① 이 컨테이너가 마지막에 쓴 목록을 기억해 두고 ② 화면이 아는 번호(minRev)보다
// 옛 목록이 오면 잠깐 기다려 다시 읽는다 — 더 새것(번호가 큰 것)을 쓴다
let lastIdx = null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function readIndex(s, minRev = 0){
  let idx = null;
  for (let i = 0; i < 6; i++){
    const got = await s.get("index", { type: "json" });
    idx = got && Array.isArray(got.themes) ? got : { default: "white", themes: [] };
    if (lastIdx && (lastIdx.rev || 0) > (idx.rev || 0)) idx = JSON.parse(JSON.stringify(lastIdx));
    if (!minRev || (idx.rev || 0) >= minRev) break;
    await sleep(400 + i * 300);
  }
  return idx;
}
const writeIndex = async (s, idx) => {
  idx.rev = Math.max(Date.now(), (idx.rev || 0) + 1);
  await s.setJSON("index", idx);
  lastIdx = JSON.parse(JSON.stringify(idx));
};
// 어느 달·기본에도 안 쓰이는 올린 디자인을 지운다 (목록이 따로 없어서 남겨 두면 찾을 길이 없다)
async function dropIfUnused(s, idx, id){
  if (!id || id === idx.default) return;
  if (Object.values(idx.months || {}).includes(id)) return;
  const t = idx.themes.find(x => x.id === id); if (!t) return;
  try { for (const f of t.files) await s.delete(`f/${t.id}/${f}`); } catch { /* 파일이 남아도 화면에는 안 보인다 */ }
  idx.themes = idx.themes.filter(x => x !== t);
}
function publicList(idx){
  const themes = [...BUILTIN, ...idx.themes.filter(t => t.ready).map(({ id, name, swatch, files, coverPos }) => {
    const cover = (files || []).find(n => /^cover\.(webp|jpe?g|png)$/i.test(n));
    return { id, name, swatch, ...(cover && { cover: `/api/themes/${id}/${cover}` }), ...(coverPos && { coverPos }) };
  })];
  const exists = id => themes.some(t => t.id === id);
  const memoArt = {};
  Object.entries(idx.memoArt || {}).forEach(([ch, a]) => {
    const urls = Object.fromEntries(["plain", "title"].filter(k => a && a[k]).map(k => [k, `/api/themes/memo/${ch}/${a[k]}`]));
    if (urls.plain || urls.title) memoArt[ch] = urls;
  });
  return {
    default: exists(idx.default) ? idx.default : "white", themes,
    months: Object.fromEntries(Object.entries(idx.months || {}).filter(([, id]) => exists(id))), memoArt, rev: idx.rev || 0,
  };
}
const cleanSwatch = sw => {
  const ok = c => typeof c === "string" && /^#[0-9a-f]{3,8}$/i.test(c);
  return Array.isArray(sw) && ok(sw[0]) ? [sw[0], ok(sw[1]) ? sw[1] : sw[0]] : ["#E2DACD", "#C9C2B4"];
};
const cleanName = n => (typeof n === "string" ? n.trim().slice(0, 20) : "");

const monthOf = v => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v)) ? String(v) : fail(400, "달을 알 수 없어요.");

// 목록(idx)을 고치는 일들 — 끝나면 아래 handler가 저장하고 새 목록을 돌려준다
const ACTIONS = {
  // 파일을 한 번에 받는다 (나눠 받으면 저장소가 방금 쓴 목록을 바로 못 읽어 "디자인을 찾을 수 없어요"가 났다)
  async createFull(s, idx, { name, swatch, files, month }){
    const title = cleanName(name) || fail(400, "디자인 이름을 적어 주세요.");
    if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) fail(400, `파일은 1~${MAX_FILES}개까지 올릴 수 있어요.`);
    const id = "d" + Date.now().toString(36), ready = files.map(f => prepFile(id, f || {}));
    const missing = PARTS.filter(p => !ready.some(r => r.file === p));
    if (missing.length) fail(400, `도안이 빠졌어요: ${missing.join(", ")}`);
    const corner = ready.find(r => r.file === "corner-tl.png");
    if (corner) ready.push(...cornerFiles(corner.buf));
    for (const r of ready) await s.set(`f/${id}/${r.file}`, r.buf, { metadata: { type: TYPES[extOf(r.file)] } });
    idx.themes.push({ id, name: title, swatch: cleanSwatch(swatch), files: [...new Set(ready.map(r => r.file))], ready: true, at: Date.now() });
    if (month) await putMonth(s, idx, monthOf(month), id, true);
  },
  async setMonth(s, idx, { month, id, drop }){
    if (id && ![...BUILTIN, ...idx.themes].some(t => t.id === id)) fail(404, "디자인을 찾을 수 없어요.");
    await putMonth(s, idx, monthOf(month), id, drop && !id);
  },
  async setMemoArt(s, idx, body){
    const { chapter, kind, art } = await clearArt(s, idx, body);
    const ext = extOf(body.file);
    if (!IMAGE[ext]) fail(400, "그림은 jpg·png·webp만 올릴 수 있어요.");
    const file = `${kind}-${Date.now().toString(36)}.${ext}`; // 바꿀 때마다 새 이름 — 오래 보관(캐시)해도 새 그림이 보이게
    await s.set(`m/${chapter}/${file}`, decode(body.data, MAX_MB), { metadata: { type: IMAGE[ext] } });
    art[kind] = file;
  },
  async clearMemoArt(s, idx, body){ await clearArt(s, idx, body); },
  async setCoverPos(s, idx, body){
    const t = idx.themes.find(x => x.id === body.id) || fail(404, "디자인을 찾을 수 없어요.");
    const num = (v, lo, hi, d) => Number.isFinite(Number(v)) ? Math.round(Math.min(hi, Math.max(lo, Number(v))) * 10) / 10 : d;
    const pos = { x: num(body.x, 0, 100, 50), y: num(body.y, 0, 100, 50), z: num(body.z, 100, 300, 100) };
    // 그림 크기(px) — 회원 화면이 그림을 받기 전에 바로 확대 크기를 계산해 새로고침 때 표지가 튀지 않게
    const w = Math.round(Number(body.w)), h = Math.round(Number(body.h)), r = Number(body.r);
    if (w > 0 && h > 0 && w < 20000 && h < 20000) Object.assign(pos, { w, h });
    if (r > .2 && r < 5) pos.r = Math.round(r * 1000) / 1000;
    if (pos.x === 50 && pos.y === 50 && pos.z === 100) delete t.coverPos; else t.coverPos = pos;
  },
};

exports.handler = endpoint({
  async GET(event){
    const s = await openStore(event, "book-themes");
    const m = /\/themes\/(?:memo\/(\d{1,2})|([a-z0-9]+))\/([A-Za-z0-9._-]+)$/.exec(event.path || "");
    return m ? sendFile(s, m[1] ? `m/${m[1]}/${m[3]}` : `f/${m[2]}/${m[3]}`) : publicList(await readIndex(s));
  },
  async POST(event, body){
    await requirePerm(event, ["setMemoArt", "clearMemoArt"].includes(body.action) ? "memo.art" : "design");
    if (!Object.hasOwn(ACTIONS, body.action)) fail(400, "알 수 없는 요청이에요.");
    const s = await openStore(event, "book-themes"), idx = await readIndex(s, Number(body.rev) || 0);
    await ACTIONS[body.action](s, idx, body);
    await writeIndex(s, idx);
    return publicList(idx);
  },
});

async function putMonth(s, idx, month, id, drop){
  idx.months = idx.months || {};
  const old = idx.months[month];
  if (id) idx.months[month] = id; else delete idx.months[month];
  if (drop) await dropIfUnused(s, idx, old);
}
// 그 장의 그림 한 장을 뺀다. known = 화면에 보이던 그 장의 그림 — 목록이 옛것이어도 다른 쪽 그림이 사라지지 않게 화면이 아는 것을 따른다
async function clearArt(s, idx, { chapter: ch, kind, known }){
  const chapter = Number(ch), other = { plain: "title", title: "plain" }[kind];
  if (!Number.isInteger(chapter) || chapter < 1 || chapter > 22) fail(400, "장을 알 수 없어요.");
  if (!other) fail(400, "그림 종류를 알 수 없어요.");
  idx.memoArt = idx.memoArt || {};
  const art = idx.memoArt[chapter] = idx.memoArt[chapter] || {};
  if (known && typeof known === "object"){
    const file = String(known[other] || "").split("/").pop();
    if (/^(plain|title)-[a-z0-9]+\.(jpe?g|png|webp)$/.test(file)) art[other] = file; else delete art[other];
  }
  if (art[kind]){ try { await s.delete(`m/${chapter}/${art[kind]}`); } catch { /* 파일이 남아도 화면에는 안 보인다 */ } }
  delete art[kind];
  return { chapter, kind, art };
}
// 왼쪽 위 문양(png) 한 장을 svg 틀에 넣고 뒤집어 네 모서리를 만든다 — 도안은 corner-tl/tr/bl/br.svg 를 쓴다
function cornerFiles(png){
  if (png.length < 24 || png.toString("ascii", 1, 4) !== "PNG") fail(400, "모서리 문양은 png 그림이어야 해요.");
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20), href = `data:image/png;base64,${png.toString("base64")}`;
  return Object.entries({ tl: [1, 1], tr: [-1, 1], bl: [1, -1], br: [-1, -1] }).map(([k, [sx, sy]]) => ({
    file: `corner-${k}.svg`,
    buf: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><g transform="matrix(${sx} 0 0 ${sy} ${sx < 0 ? w : 0} ${sy < 0 ? h : 0})"><image width="${w}" height="${h}" href="${href}"/></g></svg>`),
  }));
}
// 올린 파일 하나 검사 — 도안(css) 안의 "새이름"은 디자인 번호로 바꾼다
function prepFile(id, { file, data }){
  if (!/^[A-Za-z0-9._-]+$/.test(file || "") || !TYPES[extOf(file)]) fail(400, `"${file}" 파일은 올릴 수 없어요.`);
  let buf = decode(data, MAX_MB, `"${file}" 파일`);
  if (extOf(file) === "css"){
    const css = buf.toString("utf8").split(`/themes/${PLACEHOLDER}/`).join(`/api/themes/${id}/`).split(PLACEHOLDER).join(id);
    if (PARTS.includes(file) && !css.includes(`.bk-theme--${id}`)) fail(400, `${file} 안에 ".bk-theme--${PLACEHOLDER}" 이름이 없어요.`);
    buf = Buffer.from(css, "utf8");
  }
  return { file, buf };
}
