/* =====================================================================
   성경책 디자인 불러오기
   - 기본 제공: 흰색 (public/themes/white — 고정 파일)
   - 나머지: 관리자가 관리자 화면 "책 디자인"에서 올린 디자인 (서버 /api/themes, Netlify Blobs)
   - 디자인마다 도안 3개: cover.css(표지) · page-art.css(그림 있는 쪽) · page-plain.css(그림 없는 쪽)
   - 회원이 고른 디자인은 이 기기에 기억 (pilsa_book_color). 서버 목록은 pilsa_book_themes 에 담아 두고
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
    return { default: def, themes };
  }
  const base = t => (t.builtin || t.id === "white" ? `/themes/${t.id}/` : `/api/themes/${t.id}/`);
  // 이 기기에서 고른 디자인 (없거나 사라졌으면 기본 디자인)
  function chosen() {
    const l = list();
    try { const c = localStorage.getItem("pilsa_book_color"); if (l.themes.some(t => t.id === c)) return c; } catch {}
    return l.default;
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
  }
  // 디자인 바꾸기 — 그 디자인의 도안 3개만 불러온다
  function apply(id) {
    const l = list();
    const t = l.themes.find(x => x.id === id) || l.themes.find(x => x.id === l.default) || BUILTIN[0];
    if (t.id === active && document.querySelector(`link[data-bk-theme="${t.id}"]`)) return t.id;
    document.querySelectorAll("link[data-bk-theme]").forEach(el => el.remove());
    document.head.insertAdjacentHTML("beforeend", linksHTML(t));
    setClass(t.id);
    return t.id;
  }

  window.BOOK_THEME_PARTS = PARTS;
  window.bookThemeList = list;
  window.bookThemeChosen = chosen;
  window.bookThemeApply = apply;
  // 서버에서 받은 최신 목록을 담아 두고, 지금 디자인이 사라졌으면 기본 디자인으로
  window.bookThemeSetList = function (data) {
    try { localStorage.setItem("pilsa_book_themes", JSON.stringify({ default: data.default, themes: data.themes })); } catch {}
    return apply(chosen());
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
