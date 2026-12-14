/* =====================================================================
   성경책 디자인 불러오기
   - 기본 제공: 흰색 (public/themes/white — 고정 파일)
   - 나머지: 관리자가 관리자 화면 "책 디자인"에서 올린 디자인 (서버 /api/themes, Netlify Blobs)
   - 디자인마다 도안 3개: cover.css(표지) · page-art.css(그림 있는 쪽) · page-plain.css(그림 없는 쪽)
   - 관리자가 달마다 정한 디자인을 모든 회원이 같이 본다 (정하지 않은 달은 기본 디자인). 서버 목록은 pilsa_book_themes 에 담아 두고
     다음에 열 때 head에서 바로 입힌다 (화면이 그려지기 전에 — 깜빡이지 않게). 최신 목록은 app.js가 받아 온다
   ===================================================================== */
(function () {
  const BUILTIN = [{ id: "white", name: "흰색", swatch: ["#FBF8F3", "#E2DACD"], builtin: true }];
  const PARTS = ["cover", "page-art", "page-plain"];
  const missing = {}; // 도안을 못 불러온 디자인 — 목록에서 뺀다

  function cached() {
    try { const c = JSON.parse(localStorage.getItem("pilsa_book_themes") || "null"); return c && Array.isArray(c.themes) ? c : null; }
    catch { return null; }
  }
  // 고를 수 있는 디자인 목록 + 기본 디자인
  function list() {
    const c = cached();
    let themes = (c ? c.themes : BUILTIN).filter(t => t && t.id && !missing[t.id]);
    if (!themes.some(t => t.id === "white") && !missing.white) themes = [...BUILTIN, ...themes];
    const def = c && themes.some(t => t.id === c.default) ? c.default : (themes[0] || BUILTIN[0]).id;
    return { default: def, themes, months: (c && c.months) || {}, memoArt: (c && c.memoArt) || {} };
  }
  const base = t => (t.builtin || t.id === "white" ? `/themes/${t.id}/` : `/api/themes/${t.id}/`);
  // 지금 입힐 디자인 — 관리자가 이번 달에 정한 디자인 (모든 회원 같게). 정하지 않은 달은 기본 디자인
  function monthKey() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; }
  function chosen() {
    const l = list(), m = l.months[monthKey()];
    return l.themes.some(t => t.id === m) ? m : l.default;
  }
  let active = null;
  function linksHTML(t) {
    return PARTS.map(p => `<link rel="stylesheet" data-bk-theme="${t.id}" href="${base(t)}${p}.css" onerror="bookThemeMissing('${t.id}','${p}')">`).join("");
  }
  function setClass(id) {
    const root = document.documentElement;
    [...root.classList].filter(k => k.startsWith("bk-theme--")).forEach(k => root.classList.remove(k));
    root.classList.add("bk-theme--" + id);
    active = id;
    applyCoverPos(id);
  }
  // 관리자가 맞춘 표지 그림 자리 — 가로·세로 %(--bk-cover-pos)와 확대(--bk-cover-zoom, 크기는 app.js fitCoverArt가 맞춘다)
  function applyCoverPos(id, pos) {
    const root = document.documentElement;
    const t = list().themes.find(x => x.id === id);
    const p = pos || (t && t.coverPos);
    if (p) { root.style.setProperty("--bk-cover-pos", `${p.x}% ${p.y}%`); root.style.setProperty("--bk-cover-zoom", String((p.z || 100) / 100)); }
    else { root.style.removeProperty("--bk-cover-pos"); root.style.removeProperty("--bk-cover-zoom"); }
    window.dispatchEvent(new Event("bk-cover-pos"));
  }
  // 디자인 바꾸기 — 그 디자인의 도안 3개만 불러온다
  function apply(id) {
    const l = list();
    const t = l.themes.find(x => x.id === id) || l.themes.find(x => x.id === l.default) || BUILTIN[0];
    if (t.id === active && document.querySelector(`link[data-bk-theme="${t.id}"]`)) return t.id;
    // 새 도안 3개를 다 받은 뒤에 바꾼다 — 먼저 지우면 받는 동안 디자인 없는 기본 색(주황)이 잠깐 보였다
    const old = [...document.querySelectorAll("link[data-bk-theme]")].filter(el => el.dataset.bkTheme !== t.id);
    const tmp = document.createElement("div");
    tmp.innerHTML = linksHTML(t);
    const links = [...tmp.children];
    let left = links.length, done = false;
    const swap = () => {
      if (done) return; done = true;
      setClass(t.id);
      old.forEach(el => el.remove());
    };
    links.forEach(el => {
      const fin = () => { if (--left <= 0) swap(); };
      el.addEventListener("load", fin); el.addEventListener("error", fin);
      document.head.appendChild(el);
    });
    setTimeout(swap, 4000); // 너무 늦으면 그냥 바꾼다
    active = t.id;
    return t.id;
  }

  window.BOOK_THEME_PARTS = PARTS;
  window.bookThemeCoverPos = (pos) => applyCoverPos(active, pos); // pos를 주면 잠깐 입혀 보기, 안 주면 저장된 값으로
  window.bookThemeList = list;
  window.bookThemeChosen = chosen;
  window.bookThemeApply = apply;
  // 서버에서 받은 최신 목록을 담아 두고, 지금 디자인이 사라졌으면 기본 디자인으로
  window.bookThemeSetList = function (data) {
    try { localStorage.setItem("pilsa_book_themes", JSON.stringify({ default: data.default, themes: data.themes, months: data.months || {}, memoArt: data.memoArt || {} })); } catch {}
    const r = apply(chosen());
    applyCoverPos(active); // 같은 디자인이라도 자리가 바뀌었을 수 있다
    return r;
  };
  window.bookThemeMissing = function (id, part) {
    if (missing[id]) return;
    missing[id] = true;
    console.warn(`[성경책 디자인] "${id}" 디자인의 ${part}.css 도안을 불러오지 못했습니다 — 목록에서 뺍니다`);
    if (id === active) apply(chosen());
  };

  // 처음 열 때: head에서 바로 (style.css 뒤라서 디자인이 이긴다)
  const l = list();
  const t = l.themes.find(x => x.id === chosen()) || BUILTIN[0];
  document.write(linksHTML(t));
  setClass(t.id);
})();
