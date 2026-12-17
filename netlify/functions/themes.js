const { getStore, connectLambda } = require("@netlify/blobs");
const { requireAdmin } = require("./_auth");

// 성경책 디자인 — 관리자가 올린 디자인(도안 3개 + 그림)을 Netlify Blobs("book-themes" 저장소)에 둔다
//
// 기본 제공 디자인 "white"(흰색)는 public/themes/white 의 고정 파일. 올린 디자인은 여기서 내보낸다.
//
// GET  /api/themes                → { default, themes:[{ id, name, swatch, builtin? }] }   (누구나 — 로그인 전 표지도 디자인을 따라서)
// GET  /api/themes/<id>/<파일>     → 그 디자인의 파일 (cover.css, corner-tl.svg …)          (누구나)
// POST /api/themes  (관리자)
//   createFull { name, swatch:[밝은 색, 어두운 색], files:[{ file, data(base64) }], month? } — 관리자 화면이 그림 2장으로 만든 도안·그림을 한 번에
//              (month를 주면 그 달 디자인으로 바로 정하고, 그 달에 있던 디자인은 안 쓰이면 지운다)
//   setCoverPos { id, x, y, z }  (표지 그림 자리·확대 — 관리자가 끌어서 맞춘다)
//   update  { id, name, swatch }   delete { id }   setDefault { id }   setMonth { month:"YYYY-MM", id }  (그 달 모든 회원의 디자인)
//   setMemoArt { chapter:1~22, kind:"plain"|"title", file:"x.jpg", data(base64) }  (암기 퍼즐 그림 — 장마다 제목 없는 그림·제목 있는 그림)
//   clearMemoArt { chapter, kind }    setMemoQuote { chapter, text, source }  (그 장 퍼즐 완성 그림의 어록 — text가 비면 지운다)
// GET  /api/themes/memo/<장>/<파일> → 그 장 퍼즐 그림 (누구나)
//
// 저장소 안: "index" = { default, themes:[{ id, name, swatch, files:[], ready, at }], memoArt:{ "9":{ plain, title } } },
//           "f/<id>/<파일>" = 파일 내용,  "m/<장>/<파일>" = 암기 퍼즐 그림

const BUILTIN = [{ id: "white", name: "흰색", swatch: ["#FBF8F3", "#E2DACD"], builtin: true }];
const PARTS = ["cover.css", "page-art.css", "page-plain.css"];
const TYPES = {
  css: "text/css; charset=utf-8", svg: "image/svg+xml", png: "image/png",
  jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
};
const MAX_FILE = 4 * 1024 * 1024;
const MAX_FILES = 40;
const PLACEHOLDER = "새이름"; // 빈 도안(public/themes/_도안) 안의 이름 — 올릴 때 디자인 번호로 바꾼다

// 올린 디자인이 바로 보이게 strong(즉시 반영)으로 읽는다 — 로컬(netlify dev)은 strong을 못 써서 보통 읽기로
let strongOk = null; // 이 컨테이너에서 strong을 쓸 수 있는지 (처음 한 번 알아본다)
async function openStore(){
  if (strongOk !== false){
    const s = getStore({ name: "book-themes", consistency: "strong" });
    if (strongOk) return s;
    try { await s.get("index", { type: "json" }); strongOk = true; return s; }
    catch (err){ if (!/uncachedEdgeURL/.test(String(err && err.message))) throw err; strongOk = false; }
  }
  return getStore({ name: "book-themes" });
}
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
  if (!id || BUILTIN.some(b => b.id === id) || idx.default === id) return;
  if (Object.values(idx.months || {}).includes(id)) return;
  const t = idx.themes.find(x => x.id === id); if (!t) return;
  try { await removeFiles(s, t); } catch {}
  idx.themes = idx.themes.filter(x => x !== t);
}
const publicList = idx => {
  // cover: 표지 그림 파일 주소, coverPos: 관리자가 맞춘 표지 그림 자리 { x, y (0~100 %), z (100~300 % 확대) }
  const themes = [...BUILTIN, ...idx.themes.filter(t => t.ready).map(({ id, name, swatch, files, coverPos }) => {
    const o = { id, name, swatch };
    const f = (files || []).find(n => /^cover\.(webp|jpe?g|png)$/i.test(n));
    if (f) o.cover = `/api/themes/${id}/${f}`;
    if (coverPos) o.coverPos = coverPos;
    return o;
  })];
  const def = themes.some(t => t.id === idx.default) ? idx.default : "white";
  // 달마다 정한 디자인 { "2026-12": "d…" } — 지워진 디자인은 뺀다
  const months = {};
  Object.entries(idx.months || {}).forEach(([m, id]) => { if (themes.some(t => t.id === id)) months[m] = id; });
  // 암기 퍼즐 그림 { "9": { plain: 주소, title: 주소 } }
  const memoArt = {};
  Object.entries(idx.memoArt || {}).forEach(([ch, a]) => {
    const o = {};
    ["plain", "title"].forEach(k => { if (a && a[k]) o[k] = `/api/themes/memo/${ch}/${a[k]}`; });
    if (a && a.quote && a.quote.text) o.quote = a.quote;
    if (o.plain || o.title || o.quote) memoArt[ch] = o;
  });
  return { default: def, themes, months, memoArt, rev: idx.rev || 0 };
};
const cleanSwatch = sw => {
  const ok = c => typeof c === "string" && /^#[0-9a-f]{3,8}$/i.test(c);
  return Array.isArray(sw) && ok(sw[0]) ? [sw[0], ok(sw[1]) ? sw[1] : sw[0]] : ["#E2DACD", "#C9C2B4"];
};
const cleanName = n => (typeof n === "string" ? n.trim().slice(0, 20) : "");

exports.handler = async (event) => {
  try {
    connectLambda(event);
    const s = await openStore();

    if (event.httpMethod === "GET"){
      const mm = /\/themes\/memo\/(\d{1,2})\/([A-Za-z0-9._-]+)$/.exec(event.path || "");
      if (mm) return await sendStored(s, `m/${mm[1]}/${mm[2]}`);
      const m = /\/themes\/([a-z0-9]+)\/([A-Za-z0-9._-]+)$/.exec(event.path || "");
      if (m) return await sendFile(s, m[1], m[2]);
      const idx = await readIndex(s);
      return json(200, publicList(idx), { "Cache-Control": "no-store" });
    }

    if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method Not Allowed" };
    requireAdmin(event);
    const body = JSON.parse(event.body || "{}");
    const idx = await readIndex(s, Number(body.rev) || 0);
    const find = id => idx.themes.find(t => t.id === String(id));

    // createFull { name, swatch, files:[{ file, data(base64) }] } — 파일을 한 번에 받아 바로 목록에 올린다.
    // (create → upload 여러 번으로 나누면, 배포된 사이트의 저장소는 방금 쓴 목록을 바로 못 읽어 "디자인을 찾을 수 없어요"가 났다)
    if (body.action === "createFull"){
      const name = cleanName(body.name);
      if (!name) return json(400, { error: "디자인 이름을 적어 주세요." });
      const list = Array.isArray(body.files) ? body.files : [];
      if (!list.length) return json(400, { error: "올릴 파일이 없어요." });
      if (list.length > MAX_FILES) return json(400, { error: `파일은 ${MAX_FILES}개까지 올릴 수 있어요.` });
      const id = "d" + Date.now().toString(36);
      const ready = [];
      for (const f of list){
        const r = prepFile(id, f && f.file, f && f.data);
        if (r.error) return json(400, { error: r.error });
        ready.push(r);
      }
      const t = { id, name, swatch: cleanSwatch(body.swatch), files: [...new Set(ready.map(r => r.file))], ready: false, at: Date.now() };
      const missing = PARTS.filter(p => !t.files.includes(p));
      if (missing.length) return json(400, { error: `도안이 빠졌어요: ${missing.join(", ")}` });
      for (const r of ready) await s.set(`f/${id}/${r.file}`, r.buf, { metadata: { type: r.type } });
      await makeCorners(s, t);
      t.ready = true;
      idx.themes.push(t);
      // month가 오면 — 그 달 디자인으로 바로 정한다. 그 달에 있던 디자인은 다른 달·기본에 안 쓰이면 지운다 (달마다 새로 넣는 방식)
      const month = String(body.month || "");
      if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month)){
        idx.months = idx.months || {};
        const old = idx.months[month];
        idx.months[month] = id;
        await dropIfUnused(s, idx, old);
      }
      await writeIndex(s, idx);
      return json(200, publicList(idx));
    }

    if (body.action === "update"){
      const t = find(body.id);
      if (!t) return json(404, { error: "디자인을 찾을 수 없어요." });
      const name = cleanName(body.name);
      if (!name) return json(400, { error: "디자인 이름을 적어 주세요." });
      t.name = name;
      if (body.swatch) t.swatch = cleanSwatch(body.swatch);
      await writeIndex(s, idx);
      return json(200, publicList(idx));
    }

    if (body.action === "delete"){
      const t = find(body.id);
      if (!t) return json(404, { error: "이미 지워진 디자인이에요." });
      await removeFiles(s, t);
      idx.themes = idx.themes.filter(x => x !== t);
      if (idx.default === t.id) idx.default = "white";
      Object.keys(idx.months || {}).forEach(m => { if (idx.months[m] === t.id) delete idx.months[m]; });
      await writeIndex(s, idx);
      return json(200, publicList(idx));
    }

    // setMonth { month:"2026-12", id } — 그 달 모든 회원의 책 디자인 (id가 비면 그 달 지정을 지운다 → 기본 디자인)
    if (body.action === "setMonth"){
      const month = String(body.month || "");
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json(400, { error: "달을 알 수 없어요." });
      idx.months = idx.months || {};
      const id = body.id ? String(body.id) : "";
      const old = idx.months[month];
      if (!id){ delete idx.months[month]; if (body.drop) await dropIfUnused(s, idx, old); } // drop: 빼면서 다른 데 안 쓰는 디자인은 지운다
      else {
        if (!BUILTIN.some(b => b.id === id) && !(find(id) && find(id).ready)) return json(404, { error: "디자인을 찾을 수 없어요." });
        idx.months[month] = id;
      }
      await writeIndex(s, idx);
      return json(200, publicList(idx));
    }

    // setMemoQuote { chapter, text, source } — 그 장 퍼즐을 다 맞추면 뜨는 그림 가운데의 어록 (text가 비면 지운다)
    if (body.action === "setMemoQuote"){
      const ch = Number(body.chapter);
      if (!Number.isInteger(ch) || ch < 1 || ch > 22) return json(400, { error: "장을 알 수 없어요." });
      const text = typeof body.text === "string" ? body.text.trim() : "";
      const source = typeof body.source === "string" ? body.source.trim() : "";
      if (text.length > 120) return json(400, { error: "어록은 120자까지 쓸 수 있어요." });
      if (source.length > 40) return json(400, { error: "출처는 40자까지 쓸 수 있어요." });
      idx.memoArt = idx.memoArt || {};
      const cur = idx.memoArt[ch] || {};
      if (text) cur.quote = { text, source }; else delete cur.quote;
      if (cur.plain || cur.title || cur.quote) idx.memoArt[ch] = cur; else delete idx.memoArt[ch];
      await writeIndex(s, idx);
      return json(200, publicList(idx));
    }

    // setMemoArt { chapter, kind, file, data } — 암기 퍼즐 그림 (plain = 제목 없는 그림: 퍼즐, title = 제목 있는 그림: 다 맞추면 크게)
    if (body.action === "setMemoArt" || body.action === "clearMemoArt"){
      const ch = Number(body.chapter), kind = String(body.kind || "");
      if (!Number.isInteger(ch) || ch < 1 || ch > 22) return json(400, { error: "장을 알 수 없어요." });
      if (kind !== "plain" && kind !== "title") return json(400, { error: "그림 종류를 알 수 없어요." });
      idx.memoArt = idx.memoArt || {};
      const cur = idx.memoArt[ch] || {};
      // 화면에 보이던 그 장의 그림(known) — 목록이 옛것이어도 다른 쪽 그림이 사라지지 않게 화면이 아는 것을 따른다
      const known = body.known && typeof body.known === "object" ? body.known : null;
      if (known) ["plain", "title"].forEach(k => {
        if (k === kind) return;
        const f = String(known[k] || "").split("/").pop();
        if (/^(plain|title)-[a-z0-9]+\.(jpe?g|png|webp)$/.test(f)) cur[k] = f; else delete cur[k];
      });
      if (cur[kind]){ try { await s.delete(`m/${ch}/${cur[kind]}`); } catch {} }
      delete cur[kind];
      if (body.action === "setMemoArt"){
        const ext = (String(body.file || "").split(".").pop() || "").toLowerCase();
        if (!["jpg", "jpeg", "png", "webp"].includes(ext)) return json(400, { error: "그림은 jpg·png·webp만 올릴 수 있어요." });
        const buf = Buffer.from(String(body.data || ""), "base64");
        if (!buf.length) return json(400, { error: "그림이 비어 있어요." });
        if (buf.length > MAX_FILE) return json(400, { error: "그림이 너무 커요 (4MB까지)." });
        const file = `${kind}-${Date.now().toString(36)}.${ext}`; // 바꿀 때마다 새 이름 — 오래 보관(캐시)해도 새 그림이 보이게
        await s.set(`m/${ch}/${file}`, buf, { metadata: { type: TYPES[ext] } });
        cur[kind] = file;
      }
      if (cur.plain || cur.title || cur.quote) idx.memoArt[ch] = cur; else delete idx.memoArt[ch];
      await writeIndex(s, idx);
      return json(200, publicList(idx));
    }

    // setCoverPos { id, x, y, z } — 표지 그림의 가운데 자리(가로·세로 %)와 확대(%) — 모든 회원 표지에 같게
    if (body.action === "setCoverPos"){
      const t = find(body.id);
      if (!t) return json(404, { error: "디자인을 찾을 수 없어요." });
      const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.round(Math.min(hi, Math.max(lo, n)) * 10) / 10 : d; };
      const pos = { x: num(body.x, 0, 100, 50), y: num(body.y, 0, 100, 50), z: num(body.z, 100, 300, 100) };
      // 그림 크기(w·h px)도 함께 — 회원 화면이 그림을 받기 전에 바로 확대 크기를 계산해 새로고침 때 표지가 튀지 않게
      const w = Math.round(Number(body.w)), h = Math.round(Number(body.h));
      if (w > 0 && h > 0 && w < 20000 && h < 20000){ pos.w = w; pos.h = h; }
      // 맞춘 틀의 가로:세로 — 다른 크기 화면에서도 맞춘 한가운데가 그대로 한가운데에 오게
      const r = Number(body.r);
      if (Number.isFinite(r) && r > .2 && r < 5) pos.r = Math.round(r * 1000) / 1000;
      if (pos.x === 50 && pos.y === 50 && pos.z === 100) delete t.coverPos; else t.coverPos = pos;
      await writeIndex(s, idx);
      return json(200, publicList(idx));
    }

    if (body.action === "setDefault"){
      const id = String(body.id);
      if (!BUILTIN.some(b => b.id === id) && !(find(id) && find(id).ready)) return json(404, { error: "디자인을 찾을 수 없어요." });
      idx.default = id;
      await writeIndex(s, idx);
      return json(200, publicList(idx));
    }

    return json(400, { error: "알 수 없는 요청이에요." });
  } catch (err){
    const status = err.statusCode || 500;
    if (status === 500) console.error("[themes]", err);
    return json(status, { error: err.message || "서버 오류가 발생했어요." });
  }
};

const sendFile = (s, id, file) => sendStored(s, `f/${id}/${file}`);
async function sendStored(s, key){
  const got = await s.getWithMetadata(key, { type: "arrayBuffer" });
  if (!got) return { statusCode: 404, body: "Not Found" };
  const type = (got.metadata && got.metadata.type) || "application/octet-stream";
  return {
    statusCode: 200,
    headers: {
      "Content-Type": type,
      // 디자인 번호마다 파일이 바뀌지 않으니 오래 보관 (고치려면 지우고 새로 올린다)
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      // svg를 주소로 바로 열어도 그 안의 스크립트는 돌지 않게
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
    },
    body: Buffer.from(got.data).toString("base64"),
    isBase64Encoded: true,
  };
}
/* 모서리 문양 — 왼쪽 위 한 장(corner-tl.svg 또는 corner-tl.png, 줄여서 corner.svg / corner.png도 됨)만 올리면
   좌우·위아래로 뒤집어 나머지 모서리를 만든다. 도안은 늘 corner-tl/tr/bl/br.svg 네 장을 쓴다.
   한 장을 svg 틀 안에 그림으로 넣고(data: 주소) 틀째 뒤집는다 — svg든 png든 같은 방법 */
const CORNERS = { tl: [1, 1], tr: [-1, 1], bl: [1, -1], br: [-1, -1] }; // 좌우, 위아래
async function makeCorners(s, t){
  const src = ["corner-tl.svg", "corner-tl.png", "corner.svg", "corner.png"].find(f => t.files.includes(f));
  if (!src) return;
  const todo = Object.keys(CORNERS).filter(k => !t.files.includes(`corner-${k}.svg`));
  if (!todo.length) return;
  const got = await s.get(`f/${t.id}/${src}`, { type: "arrayBuffer" });
  if (!got) return;
  const buf = Buffer.from(got);
  const size = src.endsWith(".png") ? pngSize(buf) : svgSize(buf.toString("utf8"));
  if (!size) return;
  const [w, h] = size;
  const mime = src.endsWith(".png") ? "image/png" : "image/svg+xml";
  const href = `data:${mime};base64,${buf.toString("base64")}`;
  for (const k of todo){
    const [sx, sy] = CORNERS[k];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">` +
      `<g transform="matrix(${sx} 0 0 ${sy} ${sx < 0 ? w : 0} ${sy < 0 ? h : 0})">` +
      `<image width="${w}" height="${h}" href="${href}"/></g></svg>`;
    await s.set(`f/${t.id}/corner-${k}.svg`, Buffer.from(svg, "utf8"), { metadata: { type: TYPES.svg } });
    t.files.push(`corner-${k}.svg`);
  }
}
function pngSize(buf){ // PNG 머리(IHDR)의 가로·세로
  if (buf.length < 24 || buf.toString("ascii", 1, 4) !== "PNG") return null;
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
function svgSize(text){ // viewBox가 있으면 그 크기, 없으면 width·height
  const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(text);
  if (vb) return [Number(vb[1]), Number(vb[2])];
  const w = /<svg[^>]*\swidth\s*=\s*["']([\d.]+)/i.exec(text), h = /<svg[^>]*\sheight\s*=\s*["']([\d.]+)/i.exec(text);
  return w && h ? [Number(w[1]), Number(h[1])] : [120, 120];
}

// 올린 파일 하나 검사·손질 — 도안(css) 안의 "새이름"을 디자인 번호로 바꾼다
function prepFile(id, file, data){
  file = String(file || "");
  const ext = (file.split(".").pop() || "").toLowerCase();
  if (!/^[A-Za-z0-9._-]+$/.test(file) || !TYPES[ext]) return { error: `"${file}" — 파일 이름은 영문·숫자로, 종류는 css·svg·png·jpg·webp·gif만 올릴 수 있어요.` };
  let buf = Buffer.from(String(data || ""), "base64");
  if (!buf.length) return { error: `"${file}" 파일이 비어 있어요.` };
  if (buf.length > MAX_FILE) return { error: `"${file}" 파일이 너무 커요 (4MB까지).` };
  if (ext === "css"){
    const css = buf.toString("utf8").split(`/themes/${PLACEHOLDER}/`).join(`/api/themes/${id}/`).split(PLACEHOLDER).join(id);
    if (PARTS.includes(file) && !css.includes(`.bk-theme--${id}`)) return { error: `${file} 안에 ".bk-theme--${PLACEHOLDER}" 이름이 없어요.` };
    buf = Buffer.from(css, "utf8");
  }
  return { file, buf, type: TYPES[ext] };
}

async function removeFiles(s, t){
  for (const f of t.files) await s.delete(`f/${t.id}/${f}`);
}
function json(statusCode, body, extra = {}){
  return { statusCode, headers: { "Content-Type": "application/json", ...extra }, body: JSON.stringify(body) };
}
