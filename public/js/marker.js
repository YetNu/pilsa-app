// 형광펜 — 필사 화면에서 절을 누르면 색을 골라 칠하고, 칠한 절을 한 창에 모아 본다. 회원마다 서버에 저장한다 (netlify/functions/markers.js)
const Marker = (() => {
  const COLORS = [["orange", "주황"], ["yellow", "노랑"], ["pink", "분홍"], ["green", "연두"], ["blue", "하늘"]];
  // 말씀 보관함 — 펼친 책에 책갈피
  const ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6.5C10 5 7 4.5 3 4.8v13.4c4-.3 7 .2 9 1.8 2-1.6 5-2.1 9-1.8V4.8C17 4.5 14 5 12 6.5z"/><path d="M12 6.5V20"/><path d="M15.5 5v6l1.7-1.3L19 11V4.700" fill="rgb(var(--hl-orange))" stroke-width="1.2"/></svg>`;
  const openBtn = () => `<button type="button" class="hl-open" data-hl-open title="칠해 둔 구절을 폴더별로 모아 보기" aria-label="말씀 보관함">${ICON}<span>말씀 보관함</span><b>${marks.size || ""}</b></button>`;
  const verseRef = (book, chapter, verse) => `${book} ${chapter}장 ${verse}절`;
  const keyOf = (book, chapter, verse) => `${book}|${chapter}|${verse}`;

  const FOLDER = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`;

  const FOLDER_NEW = FOLDER.replace("</svg>", `<path d="M12 10.5v5M9.5 13h5"/></svg>`);

  let marks = new Map(); // "책|장|절" → 색
  let folders = [], inFolders = new Map(); // 폴더 [{ id, name, order: 담긴 구절 순서 }], "책|장|절" → 담긴 폴더 번호들
  let owner = null, loading = null, queue = Promise.resolve();

  // 칠해 둔 절 받아 오기 — 로그인한 사람마다 한 번
  function load(){
    if (!AUTH.token) return Promise.resolve();
    if (owner === AUTH.token) return loading || Promise.resolve();
    const token = owner = AUTH.token;
    marks = new Map(); folders = []; inFolders = new Map();
    return loading = api("/markers").then(r => {
      if (owner !== token) return;
      const touched = marks; // 받는 사이에 칠한 것이 있으면 그것이 우선
      marks = new Map((r.marks || []).map(m => [keyOf(m.book, m.chapter, m.verse), m.color]));
      learnFolders(r);
      touched.forEach((c, k) => { if (c) marks.set(k, c); else marks.delete(k); });
      refresh();
    }).catch(() => { if (owner === token) owner = null; }) // 다음에 장을 열 때 다시 받는다
      .finally(() => { if (owner === token || !owner) loading = null; });
  }
  function reset(){ owner = null; loading = null; marks = new Map(); folders = []; inFolders = new Map(); closePick(); closeFolders(); closeList(); }
  function learnFolders(r){
    folders = r.folders || [];
    inFolders = new Map((r.marks || []).map(m => [keyOf(m.book, m.chapter, m.verse), m.folders || []]));
  }
  // 저장은 차례대로 하나씩 (회원마다 한 덩어리라 겹치면 앞의 것이 지워진다)
  function send(body){
    const token = AUTH.token, p = queue.then(() => { if (AUTH.token !== token) throw new Error("로그인이 바뀌었어요."); return api("/markers", { method: "POST", body }); });
    queue = p.catch(() => {});
    return p;
  }

  function refresh(){
    paint();
    document.querySelectorAll(".hl-open b").forEach(b => { b.textContent = marks.size || ""; });
  }
  // 지금 펼친 장의 절마다 색을 입힌다 — 위쪽 원문 칸과, 폰·태블릿에서 입력칸 위에 붙는 원문
  function paint(){
    const a = openAssignment; if (!a || !a.verses.length) return;
    const top = document.querySelectorAll("#pilsa-panel__text .source-row__text"), inline = document.querySelectorAll("#typing-area-list .verse-input-row__source");
    a.verses.forEach((v, i) => {
      const color = marks.get(keyOf(a.book, a.chapter, v.verse)) || "";
      [top[i], inline[i]].forEach(el => {
        if (!el || (el.dataset.hl || "") === color) return;
        el.dataset.hl = color;
        el.innerHTML = color ? `<mark class="hl is-${color}">${escapeHtml(v.text)}</mark>` : escapeHtml(v.text);
      });
    });
  }

  // 먼저 칠해 보이고 차례대로 저장한다. 저장에 실패하면 되돌린다
  function setMark(book, chapter, verse, color){
    const k = keyOf(book, chapter, verse), before = marks.get(k) || "", token = AUTH.token;
    if (before === color) return Promise.resolve(true);
    const put = c => { if (c) marks.set(k, c); else if (loading) marks.set(k, ""); else marks.delete(k); refresh(); };
    put(color);
    if (!color) inFolders.delete(k);
    return send({ book, chapter, verse, color }).then(() => true, err => {
      if (AUTH.token === token){ if ((marks.get(k) || "") === color) put(before); showAlertModal(`형광펜을 저장하지 못했어요. ${err.message}`); }
      return false;
    });
  }

  const askErase = m => showConfirmModal(`${m.book} ${m.chapter}장 ${m.verse}절의 형광펜을 지울까요?${(inFolders.get(keyOf(m.book, m.chapter, m.verse)) || []).length ? " 담아 둔 폴더에서도 사라져요." : ""}`, "지우기");

  // 설정 "칠할 때 폴더 고르기" — 이 기기에 기억, 처음에는 켜짐
  const ASK_KEY = "pilsa_marker_ask_folder";
  const askFolderOn = () => { try { return localStorage.getItem(ASK_KEY) !== "0"; } catch { return true; } };
  const setAskFolder = on => { try { localStorage.setItem(ASK_KEY, on ? "1" : "0"); } catch { /* 저장 안 되는 브라우저면 늘 켜짐 */ } };

  /* ---------- 색 고르개 ---------- */
  const pick = document.createElement("div");
  pick.className = "hl-pick"; pick.hidden = true;
  pick.setAttribute("role", "toolbar"); pick.setAttribute("aria-label", "형광펜 색");
  document.body.appendChild(pick);
  let picking = null; // { el, book, chapter, verse }
  function openPick(el, verse){
    closePick();
    const { book, chapter } = openAssignment, now = marks.get(keyOf(book, chapter, verse)) || "";
    picking = { el, book, chapter, verse };
    el.classList.add("is-picking");
    pick.innerHTML = COLORS.map(([c, name]) => `<button type="button" class="hl-dot is-${c}${c === now ? " is-on" : ""}" data-hl-color="${c}" aria-label="${name}" title="${name}" aria-pressed="${c === now}"></button>`).join("")
      + (now ? `<button type="button" class="hl-pick__off" data-hl-folder>폴더</button><button type="button" class="hl-pick__off" data-hl-color="">지우기</button>` : "");
    pick.hidden = false;
    // 절 바로 아래, 자리가 없으면 위. 칸 밖으로 잘린 긴 절이면 보이는 부분에 맞춘다
    const r = el.getBoundingClientRect(), vv = window.visualViewport, w = pick.offsetWidth, h = pick.offsetHeight;
    const top = vv ? vv.offsetTop : 0, bottom = top + (vv ? vv.height : innerHeight);
    const box = el.closest(".pilsa-panel__text"), b = box ? box.getBoundingClientRect() : { top, bottom };
    const under = Math.min(r.bottom, b.bottom) + 6;
    pick.style.top = `${Math.max(top + 8, under + h > bottom - 8 ? Math.max(r.top, b.top) - h - 6 : under)}px`;
    pick.style.left = `${Math.max(8, Math.min(r.left + 8, innerWidth - w - 8))}px`;
  }
  function closePick(){
    if (!picking) return;
    picking.el.classList.remove("is-picking"); picking = null; pick.hidden = true;
  }
  pick.addEventListener("click", async e => {
    const b = e.target.closest("[data-hl-color], [data-hl-folder]"); if (!b || !picking) return;
    const { book, chapter, verse } = picking, color = b.dataset.hlColor, isNew = !marks.get(keyOf(book, chapter, verse));
    closePick();
    if (color === undefined){ openFolders({ book, chapter, verse }); return; }
    if (!color){
      const typing = document.activeElement, ok = await askErase({ book, chapter, verse });
      if (typing && typing.isConnected && typing.matches("textarea")) typing.focus(); // 쓰던 칸으로 커서를 돌려준다
      if (!ok) return;
    }
    setMark(book, chapter, verse, color);
    if (color && isNew && askFolderOn()) openFolders({ book, chapter, verse }); // 처음 칠할 때 담을 폴더를 바로 고른다 (설정에서 끌 수 있다)
  });
  const panel = document.getElementById("pilsa-panel");
  const verseAt = t => {
    const top = t.closest("#pilsa-panel__text .source-row"); if (top) return { el: top.querySelector(".source-row__text"), i: Number(top.dataset.sourceIdx) };
    const el = t.closest("#typing-area-list .verse-input-row__source"); return el && { el, i: [...document.querySelectorAll("#typing-area-list .verse-input-row__source")].indexOf(el) };
  };
  panel.addEventListener("click", e => {
    const hit = verseAt(e.target), v = hit && openAssignment && openAssignment.verses[hit.i]; if (!v) return;
    if (picking && picking.el === hit.el) closePick(); else openPick(hit.el, v.verse);
  });
  // 절이나 색을 눌러도 쓰던 입력칸의 커서(와 화면 키보드)가 그대로 있게
  panel.addEventListener("mousedown", e => { if (verseAt(e.target)) e.preventDefault(); });
  pick.addEventListener("mousedown", e => e.preventDefault());
  document.addEventListener("pointerdown", e => { if (picking && !pick.contains(e.target) && !(verseAt(e.target))) closePick(); }, true);
  document.addEventListener("scroll", e => { if (picking && e.target.contains && e.target.contains(picking.el)) closePick(); }, true);
  document.addEventListener("input", closePick, true);
  window.addEventListener("resize", closePick);

  /* ---------- 모아 보기 ---------- */
  document.body.insertAdjacentHTML("beforeend", `
    <div class="modal-overlay" id="hl-modal" hidden>
      <div class="modal-box modal-box--text hl-box" role="dialog" aria-modal="true" aria-labelledby="hl-title">
        <button type="button" class="modal-close" aria-label="닫기">✕</button>
        <h2 class="modal-box__title" id="hl-title">말씀 보관함 <small></small></h2>
        <div class="hl-tabs"></div>
        <div class="hl-filter"></div>
        <div class="hl-list"></div>
      </div>
    </div>
    <div class="modal-overlay" id="hl-folders" hidden>
      <form class="modal-box modal-box--text hl-box hl-put" role="dialog" aria-modal="true" aria-labelledby="hl-put-title" autocomplete="off">
        <button type="button" class="modal-close" aria-label="닫기">✕</button>
        <h2 class="modal-box__title" id="hl-put-title">폴더에 담기 <small></small></h2>
        <div class="hl-put__list"></div>
        <button type="button" class="hl-put__new" data-put-new aria-label="새 폴더" title="새 폴더">${FOLDER_NEW}</button>
        <div class="hl-name" hidden><input type="text" maxlength="20" placeholder="새 폴더 이름" aria-label="새 폴더 이름"><button type="button" class="btn" data-put-add>추가</button></div>
        <p class="form-error" role="alert"></p>
        <div class="modal-box__actions"><button type="submit" class="btn btn--primary">완료</button></div>
      </form>
    </div>`);

  /* ---------- 폴더에 담기 — 한 절을 여러 폴더에 함께 담을 수 있다 ---------- */
  const putEl = document.getElementById("hl-folders"), putList = putEl.querySelector(".hl-put__list"), putName = putEl.querySelector("input"), putErr = putEl.querySelector(".form-error"), putNew = putEl.querySelector("[data-put-new]");
  // 이름 칸은 "새 폴더"를 눌렀을 때만 그 자리에 나온다
  function showName(on){ putName.parentElement.hidden = !on; putNew.hidden = on; if (on) putName.focus(); else { putName.value = ""; putErr.textContent = ""; } }
  let putting = null; // { m, on: 고른 폴더 번호들, back: 돌려줄 커서, done: 저장한 뒤 할 일 }
  function drawPut(){
    putList.innerHTML = folders.map(f => `<label class="hl-put__row"><input type="checkbox" value="${f.id}"${putting.on.has(f.id) ? " checked" : ""}><span>${escapeHtml(f.name)}</span></label>`).join("");
  }
  async function openFolders(m, done){
    const my = putting = { m, on: new Set(), back: document.activeElement, done };
    putEl.querySelector("small").textContent = verseRef(m.book, m.chapter, m.verse);
    showName(false);
    putList.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
    putEl.hidden = false;
    putEl.querySelector("[type=submit]").focus();
    await load();
    if (putting !== my) return;
    my.on = new Set(inFolders.get(keyOf(m.book, m.chapter, m.verse)) || []);
    drawPut();
  }
  function closeFolders(){
    if (!putting) return;
    const { back } = putting; putting = null; putEl.hidden = true;
    if (back && back.isConnected && back !== document.body) back.focus(); // 쓰던 칸으로 커서를 돌려준다
  }
  const newFolder = async name => {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    folders = (await send({ action: "addFolder", id, name })).folders;
    return id;
  };
  // 적어 둔 이름으로 폴더를 만들고 바로 고른 것으로. 실패하면 false
  let putBusy = false;
  async function addTyped(){
    const my = putting, name = putName.value.trim(); if (!name) return true;
    putErr.textContent = "";
    try { const id = await newFolder(name); if (putting !== my) return false; my.on.add(id); showName(false); drawPut(); return true; }
    catch (err){ if (putting === my) putErr.textContent = err.message; return false; }
  }
  const once = async run => { if (putBusy) return; putBusy = true; try { await run(); } finally { putBusy = false; } };
  async function savePut(){
    const my = putting; if (!(await addTyped()) || putting !== my) return;
    const { m, done } = my, k = keyOf(m.book, m.chapter, m.verse), before = inFolders.get(k) || [], ids = folders.map(f => f.id).filter(id => my.on.has(id));
    closeFolders();
    if (ids.join() === before.join()){ if (done) done(ids); return; }
    inFolders.set(k, ids);
    folders.forEach(f => { if (before.includes(f.id) !== ids.includes(f.id)) f.order = [...f.order.filter(x => x !== k), ...(ids.includes(f.id) ? [k] : [])]; });
    if (done) done(ids);
    send({ action: "setFolders", book: m.book, chapter: m.chapter, verse: m.verse, folders: ids })
      .catch(err => { if (inFolders.get(k) === ids) inFolders.set(k, before); if (done) done(before); showAlertModal(`폴더에 담지 못했어요. ${err.message}`); });
  }
  putList.addEventListener("change", e => { if (e.target.checked) putting.on.add(e.target.value); else putting.on.delete(e.target.value); });
  putName.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); if (!e.isComposing) once(addTyped); } });
  putEl.addEventListener("submit", e => { e.preventDefault(); once(savePut); });
  putEl.addEventListener("click", e => {
    if (e.target === putEl || e.target.closest(".modal-close")) closeFolders();
    else if (e.target.closest("[data-put-new]")) showName(true);
    else if (e.target.closest("[data-put-add]")) once(async () => { if (!putName.value.trim()) putName.focus(); else await addTyped(); });
  });
  const modal = document.getElementById("hl-modal"), listEl = modal.querySelector(".hl-list"), filterEl = modal.querySelector(".hl-filter"), tabsEl = modal.querySelector(".hl-tabs"), searchEl = document.createElement("input"); // 폴더 줄은 다시 그려져도 검색 칸은 같은 것을 끼워 넣는다
  Object.assign(searchEl, { type: "search", className: "hl-search", autocomplete: "off" });
  searchEl.setAttribute("aria-label", "말씀 보관함에서 구절 찾기");
  let items = [], filter = "", openNo = 0;
  let folder = "", naming = ""; // 보는 폴더("" 전체, "-" 폴더 없음), 이름 적는 중("new" 새 폴더, 폴더 번호면 그 이름 바꾸기)
  let managing = false; // 폴더 설정을 펼쳤는지
  let searching = false, editing = false; // 돋보기를 눌러 검색 칸을 열었는지, 설정(톱니바퀴)을 눌러 폴더·지우기 단추를 꺼냈는지
  const inTab = (m, f) => !f || (f === "-" ? !m.folders.length : m.folders.includes(f));
  function closeList(){ drag = null; modal.hidden = true; openNo++; }
  async function openList(){
    closePick(); const no = ++openNo;
    filter = folder = naming = ""; managing = searching = editing = false; filterEl.hidden = true; searchEl.value = listEl.style.flexBasis = ""; tabsEl.innerHTML = ""; modal.querySelector("small").textContent = "";
    listEl.hidden = false; listEl.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
    modal.hidden = false;
    try {
      await queue; // 방금 칠한 것까지 저장된 뒤에
      const r = await api("/markers?text=1");
      if (no !== openNo) return;
      learnFolders(r);
      const order = new Map(BIBLE_BOOKS.map((b, i) => [b.book, i]));
      items = r.marks.sort((a, b) => order.get(a.book) - order.get(b.book) || a.chapter - b.chapter || a.verse - b.verse);
      renderList();
    } catch (err){ if (no === openNo) listEl.innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`; }
  }
  // 폴더 줄 — 전체 · 폴더들 · 폴더 없음 · 돋보기 · 설정. 새 폴더 · 폴더 설정은 설정을 눌렀을 때만. 이름 바꾸기·삭제는 폴더 설정 안에서만
  const LENS = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/></svg>`;
  const GEAR = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M10.1 5.3L10.4 2.7L13.6 2.7L13.9 5.3L15.5 5.9L17.4 4.3L19.7 6.6L18.1 8.5L18.7 10.1L21.3 10.4L21.3 13.6L18.7 13.9L18.1 15.5L19.7 17.4L17.4 19.7L15.5 18.1L13.9 18.7L13.6 21.3L10.4 21.3L10.1 18.7L8.5 18.1L6.6 19.7L4.3 17.4L5.9 15.5L5.3 13.9L2.7 13.6L2.7 10.4L5.3 10.1L5.9 8.5L4.3 6.6L6.6 4.3L8.5 5.9Z"/><circle cx="12" cy="12" r="2.8"/></svg>`;
  const TUNE = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/></svg>`;
  const nameForm = (name, ok) => `<form class="hl-name" autocomplete="off"><input type="text" maxlength="20" placeholder="폴더 이름" aria-label="폴더 이름" value="${escapeHtml(name).replace(/"/g, "&quot;")}"><button type="submit" class="btn btn--primary">${ok}</button><button type="button" class="btn" data-hl-name="">취소</button></form>`;
  function renderTabs(){
    const count = f => items.filter(m => inTab(m, f)).length, loose = folders.length && count("-"); // 폴더에 안 담긴 절이 있을 때만 "폴더 없음"을 보인다
    if (!folders.some(f => f.id === folder) && !(folder === "-" && loose)) folder = "";
    if (!folders.length) managing = false;
    modal.querySelector(".hl-box").classList.toggle("is-managing", managing); // 폴더 설정은 작은 창으로, 제목 자리에 "‹ 폴더 설정"
    if (managing){
      tabsEl.innerHTML = `<div class="hl-manage__head"><button type="button" class="hl-manage__back" data-hl-manage aria-label="돌아가기" title="돌아가기">‹</button><b>폴더 설정</b></div>`
        + folders.map(f => naming === f.id ? nameForm(f.name, "바꾸기")
          : `<div class="hl-manage__row"><span>${escapeHtml(f.name)} <small>${count(f.id)}절</small></span><button type="button" data-hl-name="${f.id}">이름 바꾸기</button><button type="button" class="is-del" data-hl-folder-del="${f.id}">삭제</button></div>`).join("");
      return;
    }
    const tab = (f, name) => `<button type="button" class="hl-tab${f === folder ? " is-on" : ""}" data-hl-tab="${f}" aria-pressed="${f === folder}">${escapeHtml(name)} <small>${count(f)}</small></button>`;
    tabsEl.innerHTML = `<div class="hl-tabs__row">${tab("", "전체")}${folders.map(f => tab(f.id, f.name)).join("")}${loose ? tab("-", "폴더 없음") : ""}${items.length ? `<button type="button" class="hl-tab hl-tab--set" data-hl-search aria-label="구절 찾기" aria-expanded="${searching}" title="구절 찾기">${LENS}</button>` : ""}${editing ? `<button type="button" class="hl-tab hl-tab--set" data-hl-name="new" aria-label="새 폴더" title="새 폴더">${FOLDER_NEW}</button>${folders.length ? `<button type="button" class="hl-tab hl-tab--set" data-hl-manage aria-label="폴더 설정" title="폴더 설정 (이름 바꾸기·삭제)">${TUNE}</button>` : ""}` : ""}<button type="button" class="hl-tab hl-tab--edit${editing ? "" : " hl-tab--set"}" data-hl-edit${editing ? "" : ` aria-label="설정" title="설정 (폴더 정리 · 형광펜 지우기 · 순서 바꾸기)"`}>${editing ? "완료" : GEAR}</button></div>`
      + (naming === "new" ? nameForm("", "만들기") : "");
    if (searching && items.length) tabsEl.querySelector("[data-hl-search]").after(searchEl);
  }
  tabsEl.addEventListener("submit", async e => {
    e.preventDefault();
    const name = e.target.querySelector("input").value.trim(), btn = e.target.querySelector("[type=submit]"), no = openNo; if (!name || btn.disabled) return;
    btn.disabled = true;
    try {
      if (managing) folders = (await send({ action: "renameFolder", id: naming, name })).folders;
      else { const id = await newFolder(name); if (no === openNo) folder = id; }
      if (no !== openNo) return;
      naming = ""; renderList();
    } catch (err){ btn.disabled = false; if (no === openNo) showAlertModal(err.message); }
  });
  tabsEl.addEventListener("click", async e => {
    const t = e.target.closest("[data-hl-tab]"), n = e.target.closest("[data-hl-name]"), d = e.target.closest("[data-hl-folder-del]"), no = openNo;
    if (t){ folder = t.dataset.hlTab; naming = ""; filter = ""; renderList(); listEl.scrollTop = 0; }
    else if (n){ naming = n.dataset.hlName; renderTabs(); const i = tabsEl.querySelector(".hl-name input"); if (i){ i.focus(); i.select(); } }
    else if (e.target.closest("[data-hl-search]")) setSearch(!searching);
    else if (e.target.closest("[data-hl-edit]")){ editing = !editing; naming = ""; renderList(); tabsEl.querySelector("[data-hl-edit]").focus(); }
    else if (e.target.closest("[data-hl-manage]")){ managing = !managing; naming = ""; renderList(); }
    else if (d){
      const f = folders.find(x => x.id === d.dataset.hlFolderDel);
      if (!(await showConfirmModal(`"${f.name}" 폴더를 삭제할까요? 안에 담긴 구절의 형광펜은 그대로 남아요.`, "삭제")) || no !== openNo) return;
      try {
        folders = (await send({ action: "deleteFolder", id: f.id })).folders;
        inFolders.forEach((ids, k) => inFolders.set(k, ids.filter(x => x !== f.id)));
        if (no !== openNo) return;
        items.forEach(m => { m.folders = m.folders.filter(x => x !== f.id); });
        renderList();
      } catch (err){ showAlertModal(`폴더를 삭제하지 못했어요. ${err.message}`); }
    }
  });
  // 전체는 성경 순서, 폴더 안은 담은 순서(끌어서 바꾼 순서)
  const keyM = m => keyOf(m.book, m.chapter, m.verse);
  function shownItems(){
    const list = items.filter(m => inTab(m, folder)), f = folders.find(x => x.id === folder); if (!f) return list;
    const at = new Map(f.order.map((k, i) => [k, i])), pos = m => at.has(keyM(m)) ? at.get(keyM(m)) : 1e9;
    return list.sort((a, b) => pos(a) - pos(b));
  }
  // 찾는 말이 본문이나 절 이름(마태복음 5장 20절 · 마태복음 5:20)에 있는지 — 띄어쓰기는 따지지 않는다
  const squash = t => t.replace(/\s+/g, "").normalize("NFC");
  const found = (m, q) => !q || [m.text || "", verseRef(m.book, m.chapter, m.verse), `${m.book}${m.chapter}:${m.verse}`].some(t => squash(t).includes(q));
  function setSearch(on){
    searching = on; if (!on) searchEl.value = listEl.style.flexBasis = "";
    renderList();
    if (on) searchEl.focus(); else tabsEl.querySelector("[data-hl-search]").focus();
  }
  searchEl.addEventListener("keydown", e => { if (e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); setSearch(false); } }); // 창은 두고 검색 칸만 닫는다
  searchEl.addEventListener("input", () => {
    if (!searchEl.value) listEl.style.flexBasis = ""; else if (!listEl.style.flexBasis) listEl.style.flexBasis = `${listEl.offsetHeight}px`; // 찾는 동안 창 크기가 들썩이지 않게
    renderItems(); listEl.scrollTop = 0; });
  function renderList(){
    renderTabs(); renderItems();
  }
  // 글자를 치는 동안에는 구절만 다시 그린다 (폴더 줄까지 그리면 커서가 풀린다)
  function renderItems(){
    listEl.hidden = managing; if (managing){ filterEl.hidden = true; return; }
    const shown = shownItems(), sortable = !!folder && folder !== "-";
    const used = COLORS.filter(([c]) => shown.some(m => m.color === c));
    if (filter && !used.some(([c]) => c === filter)) filter = "";
    modal.querySelector("small").textContent = items.length ? `${items.length}절` : "";
    filterEl.hidden = used.length < 2;
    filterEl.innerHTML = `<button type="button" class="hl-filter__all${filter ? "" : " is-on"}" data-hl-filter="">전체</button>`
      + used.map(([c, name]) => `<button type="button" class="hl-dot is-${c}${filter === c ? " is-on" : ""}" data-hl-filter="${c}" aria-label="${name}만 보기" title="${name}만 보기"></button>`).join("");
    const q = squash(searchEl.value), hits = shown.filter(m => (!filter || m.color === filter) && found(m, q)), canDrag = editing && sortable && hits.length > 1;
    listEl.innerHTML = hits.map(m => {
      const i = items.indexOf(m), ref = verseRef(m.book, m.chapter, m.verse);
      return `<div class="hl-item" data-hl-i="${i}">${canDrag ? `<button type="button" class="hl-item__grip" aria-label="${ref} 순서 바꾸기 (위·아래 화살표 키)" title="끌어서 순서 바꾸기">${GRIP}</button>` : ""}
        <div class="hl-item__body">
          <div class="hl-item__top"><b>${ref}</b>${editing ? `<button type="button" data-hl-put="${i}" aria-label="${ref} 폴더 고르기" title="폴더에 담기·빼기">폴더</button><button type="button" class="is-del" data-hl-del="${i}" aria-label="${ref} 형광펜 지우기" title="형광펜 지우기">지우기</button>` : ""}</div>
          <button type="button" class="hl-item__go" data-hl-go="${i}" title="이 장으로 가기"><mark class="hl is-${m.color}">${escapeHtml(m.text || "본문이 없어요")}</mark></button>
        </div></div>`;
    }).join("");
  }
  /* ---------- 폴더 안 순서 — 손잡이를 끌거나 위·아래 화살표 키 ---------- */
  const GRIP = `<svg viewBox="0 0 10 16" aria-hidden="true" fill="currentColor"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg>`;
  let drag = null;
  // 화면에 놓인 순서대로 저장한다. 색을 골라 일부만 보일 때는 보이는 것끼리만 자리를 바꾼다
  function saveOrder(){
    const f = folders.find(x => x.id === folder); if (!f) return;
    const all = shownItems().map(keyM), seen = [...listEl.querySelectorAll(".hl-item")].map(el => keyM(items[el.dataset.hlI])), set = new Set(seen);
    const before = f.order, order = all.map(k => set.has(k) ? seen.shift() : k);
    if (order.join() === all.join()) return;
    f.order = order;
    send({ action: "sortFolder", id: f.id, order }).catch(err => {
      if (f.order === order) f.order = before;
      if (!modal.hidden && folder === f.id) renderList();
      showAlertModal(`순서를 저장하지 못했어요. ${err.message}`);
    });
  }
  function moveDrag(){
    const { el, y0, top0, scroll0 } = drag, top = top0 + drag.y - y0 + listEl.scrollTop - scroll0, mid = top + el.offsetHeight / 2;
    // 끄는 줄은 그대로 두고 이웃을 옮긴다 (끄는 줄을 옮기면 손가락을 놓친다)
    for (let n; (n = el.nextElementSibling) && mid > n.offsetTop + n.offsetHeight / 2;) el.before(n);
    for (let p; (p = el.previousElementSibling) && mid < p.offsetTop + p.offsetHeight / 2;) el.after(p);
    el.style.transform = `translateY(${top - el.offsetTop}px)`;
  }
  function edgeScroll(){ // 목록 끝에 대고 있으면 저절로 굴린다
    if (!drag) return;
    const r = listEl.getBoundingClientRect(), step = drag.y < r.top + 36 ? -7 : drag.y > r.bottom - 36 ? 7 : 0;
    if (step){ const was = listEl.scrollTop; listEl.scrollTop += step; if (listEl.scrollTop !== was) moveDrag(); }
    requestAnimationFrame(edgeScroll);
  }
  function endDrag(save){
    if (!drag) return;
    const { el } = drag; drag = null;
    el.classList.remove("is-dragging"); el.style.transform = "";
    if (save) saveOrder(); else renderList();
  }
  listEl.addEventListener("pointerdown", e => {
    const grip = e.target.closest(".hl-item__grip"); if (!grip || e.button || drag) return;
    const el = grip.closest(".hl-item");
    grip.setPointerCapture(e.pointerId);
    drag = { el, id: e.pointerId, y: e.clientY, y0: e.clientY, top0: el.offsetTop, scroll0: listEl.scrollTop };
    el.classList.add("is-dragging");
    requestAnimationFrame(edgeScroll);
  });
  listEl.addEventListener("pointermove", e => { if (drag && e.pointerId === drag.id){ drag.y = e.clientY; moveDrag(); } });
  listEl.addEventListener("pointerup", e => { if (drag && e.pointerId === drag.id) endDrag(true); });
  listEl.addEventListener("pointercancel", e => { if (drag && e.pointerId === drag.id) endDrag(false); });
  listEl.addEventListener("keydown", e => {
    const grip = e.target.closest(".hl-item__grip"); if (!grip || drag || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const el = grip.closest(".hl-item"), to = e.key === "ArrowUp" ? el.previousElementSibling : el.nextElementSibling; if (!to) return;
    if (e.key === "ArrowUp") el.after(to); else el.before(to);
    el.scrollIntoView({ block: "nearest" }); saveOrder();
  });

  // 그 장을 펴고 그 절이 보이게
  async function goTo({ book, chapter, verse }){
    closeList();
    const a = openAssignment, here = !document.getElementById("view-bible").hidden && a && a.book === book && a.chapter === chapter;
    if (!here){
      openHomeSection(secOf(book), book);
      bibleOrigin = "home"; bibleBook = book; showView("view-bible");
      await openPilsaPanel(book, chapter);
    }
    const now = openAssignment; if (now.book !== book || now.chapter !== chapter) return;
    const i = now.verses.findIndex(v => v.verse === verse); if (i < 0) return;
    const ta = document.querySelectorAll("#typing-area-list .verse-input-row__textarea")[i];
    if (ta && !isPhoneLayout()) ta.focus();
    else if (ta) ta.closest(".verse-input-row").scrollIntoView({ block: "center" });
    else {
      showSourceVerse(i);
      const row = document.querySelector(`#pilsa-panel__text [data-source-idx="${i}"]`), box = document.getElementById("pilsa-panel__text");
      if (box.scrollHeight <= box.clientHeight + 1) row.scrollIntoView({ block: "center" });
    }
  }
  modal.addEventListener("click", async e => {
    if (e.target === modal || e.target.closest(".modal-close")){ closeList(); return; }
    const f = e.target.closest("[data-hl-filter]"), go = e.target.closest("[data-hl-go]"), del = e.target.closest("[data-hl-del]"), put = e.target.closest("[data-hl-put]");
    if (f){ filter = f.dataset.hlFilter; renderList(); listEl.scrollTop = 0; }
    else if (go) goTo(items[go.dataset.hlGo]);
    else if (put){ const m = items[put.dataset.hlPut]; openFolders(m, ids => { m.folders = ids; if (!modal.hidden) renderList(); }); }
    else if (del){
      const m = items[del.dataset.hlDel], no = openNo;
      if (!(await askErase(m)) || no !== openNo) return;
      items = items.filter(x => x !== m); renderList();
      marks.set(keyOf(m.book, m.chapter, m.verse), m.color); // 다른 기기에서 칠해 이 화면이 아직 모르던 것도 지워지게
      if (!(await setMark(m.book, m.chapter, m.verse, "")) && no === openNo) openList();
    }
  });
  document.addEventListener("click", e => { if (e.target.closest("[data-hl-open]")) openList(); });
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || document.querySelector("#confirm-modal:not([hidden]), #alert-modal:not([hidden])")) return; // 위에 뜬 안내창부터 닫는다
    if (putting){ closeFolders(); return; }
    closePick(); if (!modal.hidden) closeList();
  });

  return { load, reset, paint, closePick, openBtn, askFolderOn, setAskFolder };
})();
