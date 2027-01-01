// 오답노트 — 단원이 "오답" 책갈피에서 세부 항목마다 통과·불통과와 부족한 점을 직접 적는다.
// 관리자(또는 권한을 받은 사람 — data.js PERMS의 mistake.*)는 관리자 화면 "오답노트"에서 모든 단원의 기록을 단원과 똑같이 보고 적고 지울 수 있다.
// 관리자 화면은 단원을 고르기 전(seen 없음)에 전체 단원의 퍼센트를 보여 준다 (allView)
// 화면(pane): home 현황 → item 그 동작 하나만 적기 · days 날짜 목록 → day 그날 기록 모두 → edit 그날 기록 고치기 · write 작성
// 서버: netlify/functions/mistakes.js, 구간·항목 목록: data.js MISTAKE, 모양: css/mistake.css
// 화면은 통째로 다시 그린다 (draw). app.js의 api / showView / showAlertModal 등을 쓴다
const Mistake = (() => {
  // 화면에는 "불통"으로 줄여 쓴다 (시트에는 MISTAKE.ST 그대로 "불통과")
  const { DETAIL, SONG } = MISTAKE, ST = [["pass", "통과"], ["fail", "불통"]], PART = Object.keys(DETAIL), LABEL = Object.fromEntries(ST);
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const flip = (list, x) => list.includes(x) ? list.filter(y => y !== x) : [...list, x];
  const day = d => { const x = new Date(d + "T00:00"); return `${x.getMonth() + 1}월 ${x.getDate()}일 (${"일월화수목금토"[x.getDay()]})`; };

  /* ---------- 상태 ---------- */
  let users = [], songs = [];  // 승인된 회원 이름, 공연곡 [{ id, name }]
  let notes = {};              // 이름 → [{ date, items: { "구간|세부 항목": { st, memo } } }] (최근 날짜부터)
  let all = {};                // 관리자 전체 현황: 이름 → 기록 (부족한 점은 빠져 있다)
  let allY = [0, 0];           // 전체 현황에서 보던 자리 (단원을 열었다가 돌아올 때)
  let pane, seen, date, picked, drafts; // 보는 화면(맨 위 설명), 관리자가 고른 단원, 적는 평가 일자, 작성에서 고른 평가 일자, 쓰던 내용
  let renaming, songErr, asking; // 공연곡 설정
  let peekKey, peekDay, trail;          // 보고 있는 동작·날짜, 지나온 화면(뒤로가기)
  let busy = false, error = "", loadedAt = 0, turn = 0;
  function clear(){
    users = []; songs = []; notes = {}; all = {}; allY = [0, 0];
    pane = "home"; seen = ""; date = picked = toISODate(new Date()); drafts = {};
    renaming = ""; songErr = ""; asking = "";
    peekKey = peekDay = ""; trail = [];
    busy = false; error = ""; loadedAt = 0; turn++;
  }
  clear();
  const myName = () => (getCurrentUser() || {}).name || "";
  const adminOpen = () => !$("view-admin").hidden && !$("admin-mistakes").hidden, mineOpen = () => !$("view-mistake").hidden;
  const may = perm => mineOpen() || can(perm); // 내 기록은 늘, 다른 단원 것은 권한이 있을 때만
  const solo = () => pane === "edit" || pane === "item"; // 고른 것만 적는 화면 — 나가면 쓰던 내용을 비운다
  // 지금 적고 있는 화면·사람 — 단원 화면에서는 늘 본인
  const host = () => $(mineOpen() ? "view-mistake" : "admin-mistakes"), who = () => mineOpen() ? myName() : seen;
  const writing = () => (pane === "write" || solo()) && (mineOpen() || (adminOpen() && !!seen));

  /* ---------- 기록 읽기 ---------- */
  const detailsOf = part => part === SONG ? songs.map(s => s.id) : DETAIL[part];
  const nameOf = key => { const [part, d] = key.split("|"); return part === SONG ? (songs.find(s => s.id === d) || {}).name || "지운 곡" : d; };
  const keysOf = part => detailsOf(part).map(d => `${part}|${d}`);
  const allKeys = () => PART.flatMap(keysOf); // 늘 구간 → 세부 항목 차례, 지운 공연곡은 빠진다
  const daysOf = name => notes[name] || [];
  const savedOf = (name, dt) => daysOf(name).find(d => d.date === dt);
  // 그 항목을 마지막으로 적은 날 — 하루에는 고른 항목만 저장하므로 항목마다 날짜가 다르다. until: dt 그날까지 넣을지
  const lastOf = (name, dt, key, until = false) => {
    const d = daysOf(name).find(d => (until ? d.date <= dt : d.date < dt) && key in d.items);
    return d && { date: d.date, o: d.items[key] };
  };
  // 지난번 = 같은 구간을 바로 전에 적은 날 (그사이 다른 구간만 적은 날은 건너뛴다). 그날 그 항목을 안 적었으면 없는 것이다 (더 앞 날짜에서 가져오지 않는다)
  const prevDay = (name, dt, part) => daysOf(name).find(d => d.date < dt && keysOf(part).some(k => k in d.items));
  const itemsAt = (name, dt, keys) => keys.map(k => lastOf(name, dt, k, true)).filter(Boolean).map(x => x.o);
  const count = (list, st) => list.filter(o => o.st === st).length;

  /* ---------- 쓰던 내용 ----------
     구간을 고르면 세부 항목이 모두 펼쳐지고(공연동작만 한 곡씩), 그날 저장한 내용(없으면 지난 기록)을 가져온다. 저장은 바꾼 항목만.
     set: 통과·불통과를 직접 누른 항목(지난번과 같아도 오늘 기록으로 남긴다), shut: 바꾼 것이 있는데 닫아 둔 공연곡 */
  const draft = () => drafts[`${who()}/${date}`] = drafts[`${who()}/${date}`] || { items: {}, shut: [], part: "" };
  const before = key => lastOf(who(), date, key);
  // 통과·불통과는 지난 기록을 이어 받고, 부족한 점은 그날 적은 것만. 통과·불통과를 고르기 전에는 저장하지 않는다
  const today = key => (savedOf(who(), date) || { items: {} }).items[key];
  const base = key => ({ st: (today(key) || (before(key) || {}).o || { st: "" }).st, memo: (today(key) || { memo: "" }).memo });
  const touched = key => { const a = base(key), b = draft().items[key]; return a.st !== b.st || (!!b.set && !today(key)) || a.memo.trim() !== b.memo.trim(); };
  const dirty = (pre = "") => writing() && Object.keys(draft().items).some(k => k.startsWith(pre) && touched(k));
  function addItem(key){
    const d = draft();
    // 공연동작은 한 번에 한 곡만 — 다른 곡을 누르면 앞의 곡은 꺼진다
    if (key.startsWith(SONG + "|")) Object.keys(d.items).forEach(k => { if (k.startsWith(SONG + "|")) delete d.items[k]; });
    d.items[key] = base(key);
    tidy(); d.shut = d.shut.filter(k => k !== key);
  }
  function openPart(part){
    const d = draft(); d.part = part;
    if (part && part !== SONG) keysOf(part).forEach(k => { if (!(k in d.items)) d.items[k] = base(k); });
  }
  // 새로 받은 기록 — 펼쳐 두기만 하고 바꾸지 않은 항목은 새 기록으로 맞춘다
  function setNotes(name, days){
    const items = writing() && name === who() ? draft().items : {}, clean = Object.keys(items).filter(k => !touched(k));
    notes[name] = days; clean.forEach(k => { items[k] = base(k); });
  }
  function tidy(){ const d = draft(); d.shut = d.shut.filter(k => k in d.items); }

  /* ---------- 서버 ---------- */
  const post = body => api("/mistakes", { method: "POST", body });
  // 내 기록 — 처음 한 번, 그 뒤로는 화면을 옮길 때 5분이 지났으면 다시
  async function refresh(force = false){
    if (!AUTH.token || (!force && Date.now() - loadedAt < 5 * 60 * 1000)) return;
    const mine = turn, name = myName(); loadedAt = Date.now();
    try {
      const r = await api("/mistakes");
      if (mine !== turn) return;
      songs = r.songs; setNotes(name, r.days); error = "";
    } catch (err){ if (mine !== turn) return; loadedAt = 0; error = err.message; }
    renderTab();
    if (!$("view-mistake").hidden) draw();
  }
  const reset = () => { if (solo()) delete drafts[`${who()}/${date}`]; pane = "home"; peekKey = peekDay = ""; trail = []; };
  const goHome = () => { if (!dirty()) reset(); };
  // 관리자 화면은 들어올 때마다 단원 선택부터 (저장하지 않은 것이 남아 있으면 그대로 둔다)
  async function openAdmin(){
    if (!dirty()){ reset(); seen = ""; date = picked = toISODate(new Date()); renaming = songErr = asking = ""; }
    draw();
    await loadAll();
    if (seen) loadPerson(seen); // 그사이 단원이 적은 글까지
  }
  async function loadAll(){
    const mine = turn;
    try { const r = await api("/mistakes?admin=1"); if (mine !== turn) return; ({ users, songs, all } = r); error = ""; }
    catch (err){ if (mine !== turn) return; error = err.message; }
    draw(true);
  }
  async function loadPerson(name){
    const mine = turn;
    try { const r = await api(`/mistakes?name=${encodeURIComponent(name)}`); if (mine !== turn) return; setNotes(name, r.days); all[name] = r.days; error = ""; }
    catch (err){ if (mine !== turn) return; error = err.message; }
    if (seen === name) draw();
  }
  // 고른 항목을 그날 기록으로 저장한다 — 그날 기록이 이미 있으면 고른 항목만 바뀐다. 되면 true
  async function save(){
    if (busy) return false;
    const mine = turn, name = who(), dt = date, d = draft();
    const keys = Object.keys(d.items).filter(touched), none = keys.find(k => !d.items[k].st);
    if (none){ showAlertModal(`${nameOf(none)}의 통과·불통을 골라 주세요.`); toCard(none); return false; }
    if (!keys.length) return false;
    busy = true; markBusy();
    try {
      const r = await post({ action: "save", name, date: dt, items: Object.fromEntries(keys.map(k => { const { st, memo } = d.items[k]; return [k, memo.trim() === base(k).memo.trim() ? { st } : { st, memo }]; })) }); // 글은 고쳤을 때만 보낸다 (그사이 다른 사람이 적은 글을 덮지 않게)
      if (mine !== turn) return false;
      notes[name] = all[name] = r.days; if (name === myName()) renderTab();
      Object.keys(drafts).forEach(k => { if (k.startsWith(name + "/")) delete drafts[k]; });
      toast(`${whose()}${day(dt)} 기록을 ${r.updated ? "수정" : "저장"}했어요.`);
      return true;
    } catch (err){ if (mine === turn) showAlertModal(err.message); return false; }
    finally { if (mine === turn){ busy = false; markBusy(); } }
  }
  const whose = () => mineOpen() ? "" : `${seen} `;
  // 그날 기록을 모두 지우고 그날 화면에서 나온다
  async function wipe(dt){
    const mine = turn, name = who(), what = `${whose()}${day(dt)} 기록`;
    if (!(await showConfirmModal(`${what}을 지울까요?\n지우면 되돌릴 수 없어요.`, "지우기", "취소")) || busy || mine !== turn || name !== who()) return;
    busy = true;
    try {
      const r = await post({ action: "remove", name, date: dt });
      if (mine !== turn) return;
      Object.keys(drafts).forEach(k => { if (k.startsWith(name + "/")) delete drafts[k]; });
      notes[name] = all[name] = r.days; if (name === myName()) renderTab();
      if (pane === "day") pop();
      toast(`${what}을 지웠어요.`);
    } catch (err){ if (mine === turn) showAlertModal(err.message); }
    finally { if (mine === turn){ busy = false; draw(); } }
  }
  const markBusy = () => host().querySelectorAll("[data-a=save]").forEach(b => { b.disabled = busy; });
  async function songPost(body){
    if (busy) return false;
    const mine = turn; busy = true;
    try { const r = await post(body); if (mine !== turn) return false; songs = r.songs; songErr = ""; return true; }
    catch (err){ if (mine === turn) songErr = err.message; return false; }
    finally { if (mine === turn) busy = false; }
  }

  /* ---------- 저장하지 않고 넘어갈 때 ---------- */
  // 바꾼 것이 있으면 물어본 뒤에 go를 부른다. drop: 저장하지 않기로 했을 때 버리는 일
  function leave(go, isDirty = dirty(), drop = () => delete drafts[`${who()}/${date}`]){
    if (!isDirty){ go(); draw(); return; }
    askSave().then(async answer => {
      if (!answer || (answer === "save" && !(await save()))) return;
      if (answer === "drop") drop();
      go(); draw();
    });
  }
  function askSave(){
    const box = $("mn-ask"); box.hidden = false;
    box.querySelector("[data-answer=save]").focus();
    return new Promise(resolve => {
      const end = answer => { box.hidden = true; box.removeEventListener("click", onClick); document.removeEventListener("keydown", onKey); resolve(answer); };
      const onClick = e => { const b = e.target.closest("[data-answer]"); if (b || e.target === box) end(b ? b.dataset.answer : ""); };
      const onKey = e => { if (e.key === "Escape") end(""); };
      box.addEventListener("click", onClick); document.addEventListener("keydown", onKey);
    });
  }
  // 책갈피·다른 관리 메뉴처럼 이 화면 밖의 단추를 눌러 나갈 때도 먼저 묻고, 그 단추를 다시 눌러 준다
  document.addEventListener("click", e => {
    if (!dirty()) return;
    const go = e.target.closest("#bk-tabs button, [data-admin-tab], #admin-pick-list [data-pick], #btn-cover-pilsa, #btn-cover-memo");
    const here = go && (mineOpen() ? go.dataset.bkGo === "mistake" : go.dataset.bkSec === "settings" || go.dataset.adminTab === "mistakes" || go.dataset.pick === "mistakes");
    if (!go || here) return;
    e.preventDefault(); e.stopPropagation();
    leave(() => queueMicrotask(() => go.click()));
  }, true);
  window.addEventListener("beforeunload", e => { if (dirty()){ e.preventDefault(); e.returnValue = ""; } });

  let toastTimer;
  function toast(text){
    const el = $("mn-toast"); el.textContent = text; el.classList.add("is-on");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("is-on"), 3000);
  }

  /* ---------- 조각 ---------- */
  const attrs = (a, x, extra = "") => `type="button" data-a="${a}" data-x="${esc(x)}" ${extra}`;
  const pressed = on => `aria-pressed="${!!on}"`;
  const chip = (a, x, text, on, { cls = "", key = "", off = false } = {}) => `<button ${attrs(a, x, key && `data-key="${esc(key)}"`)} class="mn-chip ${cls}" ${pressed(on)}${off ? " disabled" : ""}>${esc(text)}</button>`;
  const group = (title, html, cls) => `<fieldset class="mn-g"><legend>${title}</legend><div class="${cls}">${html}</div></fieldset>`;
  const badge = (st, text = LABEL[st]) => `<span class="mn-st is-${st}">${text}</span>`;
  const empty = text => `<p class="mn-empty">${esc(text)}</p>`;
  const svg = (path, size = 22) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  // 제목 줄 (뒤로가기는 책 옆 ✕ 책갈피가 바뀌어 맡는다).
  const head = (title, side = "") => `<div class="mn-head"><h2>${title}</h2>${side}</div>`, titled = text => (mineOpen() ? "" : `${esc(seen)} `) + text; // 관리자 화면은 누구 것인지 이름을 붙인다

  /* ---------- 작성 (단원 화면과 관리자 화면이 함께 쓴다) ---------- */
  function card(key, i){
    const o = draft().items[key];
    return `<section class="mn-card" data-card="${esc(key)}">
      <div class="mn-card__top"><b class="mn-card__name">${esc(nameOf(key))}</b>
      <div class="mn-two" role="group" aria-label="개선 상태">${ST.map(([v, t]) => chip("st", v, t, o.st === v, { key, cls: `is-dot is-${v}` })).join("")}</div></div>
      <div class="mn-g"><textarea id="mn-memo-${i}" aria-label="${esc(nameOf(key))} 부족한 점" placeholder="부족한 점" data-memo="${esc(key)}" maxlength="500">${esc(o.memo)}</textarea></div>
    </section>`;
  }
  // 공연곡 타일 — 곡을 누르면 그 자리에서 이름을 바꾸거나 지우고, 마지막 타일로 새 곡을 넣는다 (renaming: 곡 id 또는 "add")
  const songForm = (kind, name, id) => `<form class="mn-songform" data-song="${kind}"><input name="song" maxlength="60" autocomplete="off" aria-label="공연곡 이름" placeholder="공연곡 이름" value="${esc(name)}">
    <div>${id ? `<button type="button" ${attrs("song-delete", id)} class="mn-del${asking === id ? " is-sure" : ""}">${asking === id ? "정말 삭제" : "삭제"}</button>` : ""}<button type="button" ${attrs("song-cancel", "")}>취소</button><button type="submit" class="mn-save">${id ? "저장" : "추가"}</button></div></form>`;
  const songPanel = () => `<div class="mn-songs">${songs.map(({ id, name }) => renaming === id ? songForm("rename", name, id)
    : `<button type="button" ${attrs("song-rename", id)} class="mn-songtile" aria-label="${esc(name)} 고치기">${esc(name)}</button>`).join("")}
    ${renaming === "add" ? songForm("add", "") : `<button type="button" ${attrs("song-rename", "add")} class="mn-songtile is-add">+ 곡 추가</button>`}</div>
    <p class="mn-err" role="alert">${esc(songErr)}</p>`;
  function writeView(){
    const d = draft(), part = d.part, isSong = part === SONG;
    const here = part ? keysOf(part).filter(k => k in d.items) : [], showing = here.length;
    const saveBtn = cls => `<button ${attrs("save", "")} class="mn-save ${cls}" aria-label="${esc(who())} ${day(date)} 기록 저장"${busy ? " disabled" : ""}${dirty() ? "" : " hidden"}>저장</button>`;
    // 공연동작만 한 곡씩 고른다. 다른 구간은 누르면 바로 세부 항목을 모두 적는다
    const details = !isSong ? "" : group(`${part} 세부 항목`, keysOf(part).map(k => chip("detail", k, nameOf(k), k in d.items && !d.shut.includes(k))).join(""), "mn-grid");
    return [group("평가 구간", PART.map(p => chip("part", p, p, part === p)).join(""), "mn-grid") + details,
      showing ? here.filter(k => !d.shut.includes(k)).map(card).join("") + `<div class="mn-savebar">${saveBtn("")}</div>` : "",
      head(titled("오답노트 작성"), showing ? saveBtn("mn-write is-head") : "")];
  }

  /* ---------- 전체 현황과 날짜별 기록 (단원 화면과 관리자 화면이 함께 쓴다) ---------- */
  const tally = list => ST.map(([v, t]) => `<span class="mn-st is-${v}">${t} ${count(list, v)}</span>`).join("");
  const END = "9999-12-31";
  const writeBtn = `<button ${attrs("write", "")} class="mn-save mn-write">작성</button>`;
  // 날짜별·작성 — 제목 줄 오른쪽. 넓은 화면은 날짜별 기록이 옆에 늘 보여 날짜별 단추를 CSS가 숨긴다
  const acts = name => (daysOf(name).length ? `<button ${attrs("days", "")} class="mn-days" ${pressed(pane !== "home" && !peekKey)}>날짜별</button>` : "") + (may("mistake.write") ? writeBtn : "");
  /* 퍼센트 (관리자 화면) — 통과율은 세부 항목마다 마지막 기록에서 통과 ÷ 적은 항목 */
  const latest = days => { const m = {}; days.forEach(d => { itemsOf(d).forEach(k => { m[k] = m[k] || d.items[k].st; }); }); return m; };
  const ratio = (a, b) => b ? Math.round(a / b * 100) : null, pct = r => r === null ? "–" : r + "%";
  const stsOf = (maps, pre = "") => maps.flatMap(m => Object.keys(m).filter(k => k.startsWith(pre)).map(k => m[k]));
  const passRate = (maps, pre) => { const list = stsOf(maps, pre); return ratio(list.filter(s => s === "pass").length, list.length); };
  const allMaps = () => users.map(u => latest(all[u] || []));
  // 단원을 고르기 전 — 전체 단원 표 (맨 윗줄: 단원 이름, 왼쪽: 세로로 쓴 구간 이름과 동작). 퍼센트는 그 아래에 따로 모은다
  function allView(){
    const maps = allMaps(), parts = PART.filter(p => keysOf(p).length), cls = p => `is-p${PART.indexOf(p)}`;
    const names = users.map(u => `<th scope="col"><button ${attrs("who", u)}>${esc(u)}</button></th>`).join("");
    const row = (k, i, keys) => `<tr>${i ? "" : `<th class="is-part${keys.length < 3 ? " is-short" : ""}" rowspan="${keys.length}" scope="rowgroup"><span>${k.split("|")[0]}</span></th>`}<th class="is-move" scope="row">${esc(nameOf(k))}</th>${maps.map(m => m[k] ? `<td class="is-${m[k]}">${m[k] === "pass" ? "O" : "X"}</td>` : "<td></td>").join("")}</tr>`;
    const rates = (label, pre) => `<tr><th scope="row">${label}</th><td class="is-sum">${pct(passRate(maps, pre))}</td>${maps.map(m => `<td>${pct(passRate([m], pre))}</td>`).join("")}</tr>`;
    return `<div class="mn-sheet is-moves"><table style="--n:${users.length}"><colgroup><col class="is-part"><col class="is-move"></colgroup><thead><tr><th colspan="2"></th>${names}</tr></thead>
      ${parts.map(p => `<tbody class="${cls(p)}"><tr class="is-line" aria-hidden="true"><td colspan="${users.length + 2}"></td></tr>${keysOf(p).map(row).join("")}</tbody>`).join("")}</table></div>
      <section class="mn-sec"><div class="mn-sec__top"><b>통과율</b></div>
      <div class="mn-sheet is-rates"><table style="--n:${users.length + 1}"><thead><tr><th scope="col">구간</th><th scope="col">전체</th>${names}</tr></thead>
      ${parts.map(p => `<tbody class="${cls(p)}">${rates(p, p + "|")}</tbody>`).join("")}<tbody class="is-total">${rates("전체", "")}</tbody></table></div></section>
      <section class="mn-sec"><div class="mn-sec__top"><b>동작별 통과율</b></div>
      <div class="mn-moves">${parts.map(p => { const keys = keysOf(p), n = keys.length; // 구간마다 한 줄 — 상자는 그 줄을 똑같이 나눠 채운다 (폰은 여섯 개부터 두 줄)
        return `<div class="${cls(p)}" style="--w:${Math.min(n, 10)};--m:${n > 5 ? 4 : n}">${keys.map(k => `<div><span>${esc(nameOf(k))}</span><b>${pct(passRate(maps, k))}</b></div>`).join("")}</div>`; }).join("")}</div></section>`;
  }

  // 구간마다 통과·불통 개수와, 세부 항목을 마지막 기록의 색으로.
  function board(name){
    const stateOf = k => (lastOf(name, END, k, true) || { o: {} }).o.st;
    return PART.map(p => {
      const keys = keysOf(p); if (!keys.length) return "";
      return `<section class="mn-sec"><div class="mn-sec__top"><b>${p}</b>${tally(itemsAt(name, END, keys))}</div>
        <div class="mn-tags">${keys.map(k => { const st = stateOf(k); return `<button ${attrs("item", k)} class="mn-tag ${st ? "is-" + st : ""}" ${pressed(peekKey === k)} title="${st ? LABEL[st] : "기록 없음"}">${esc(nameOf(k))}</button>`; }).join("")}</div></section>`;
    }).join("");
  }
  const go = `<span class="mn-go">${svg('<path d="M9 5l7 7-7 7"/>', 20)}</span>`;
  const itemsOf = d => allKeys().filter(k => k in d.items); // 그날 적은 항목 (지운 공연곡은 빠진다)
  // 그날 적은 구간마다 통과·불통과 개수
  const partTally = d => PART.map(p => {
    const list = itemsOf(d).filter(k => k.startsWith(p + "|")).map(k => d.items[k]); if (!list.length) return "";
    return `<span class="mn-tally"><span>${p}</span>${tally(list)}</span>`;
  }).join("");
  // 기록한 날짜 — 최근 날짜부터
  const daysView = name => head("날짜별 기록") + (!daysOf(name).length ? empty(NONE) : `<div class="mn-log is-days">${daysOf(name).map(d => `<button ${attrs("day", d.date)} class="mn-past"><b>${day(d.date)}</b>${go}<span class="mn-parts">${partTally(d)}</span></button>`).join("")}</div>`);
  // 그날 적은 것 모두 — 왼쪽 지난번(같은 구간을 바로 전에 적은 날), 오른쪽 이날. 지난번에 안 적었으면 안 적은 그대로 보인다. 고치기는 "수정"을 눌러서
  function dayView(name){
    const d = savedOf(name, peekDay) || { items: {} }, keys = itemsOf(d);
    const was = Object.fromEntries(PART.map(p => [p, prevDay(name, peekDay, p)])), parts = PART.filter(p => keys.some(k => k.startsWith(p + "|"))), same = parts.every(p => was[p] === was[parts[0]]);
    const dates = p => `<div class="mn-vs is-dates"><span>${was[p] ? day(was[p].date) : "지난 기록 없음"}</span><span>${day(peekDay)}</span></div>`; // 구간마다 지난번이 다르면 구간 위마다, 같으면 맨 위에 한 번
    const cell = (o, cls) => `<div class="mn-cell ${cls}">${o && o.memo.trim() ? `<p>${esc(o.memo.trim())}</p>` : ""}</div>`;
    // 이름 왼쪽에 지난번, 오른쪽에 이날의 통과·불통. 아래 칸에는 적은 글만
    const pair = k => { const old = (was[k.split("|")[0]] || { items: {} }).items[k], now = d.items[k];
      return `<div class="mn-pair"><div class="mn-pair__top"><span>${old ? badge(old.st) : ""}</span><b>${esc(nameOf(k))}</b><span>${badge(now.st)}</span></div><div class="mn-vs">${cell(old, "is-was")}${cell(now, "is-now")}</div></div>`; };
    return head(ownerDay(peekDay), !keys.length ? "" : (may("mistake.delete") ? `<button ${attrs("wipe", "")} class="mn-wipe">삭제</button>` : "") + (may("mistake.write") ? `<button ${attrs("edit", "")} class="mn-save mn-write">수정</button>` : "")) + (keys.length
      ? (same ? dates(parts[0]) : "") + byPart(keys, pair, same ? undefined : dates)
      : empty(NONE));
  }
  // 날짜를 연 화면(그날 기록·수정)의 제목 — 현황이 없으니 관리자에게는 누구 것인지 붙인다 (좁으면 CSS가 숨긴다)
  const ownerDay = dt => (mineOpen() ? "" : `<span class="mn-owner">${esc(seen)} </span>`) + day(dt);
  // 구간 제목 아래에 그 구간의 것만 (없는 구간은 빠진다)
  const byPart = (keys, html, top = () => "") => PART.map(p => { const own = keys.filter(k => k.startsWith(p + "|"));
    return own.length ? `<section class="mn-sec">${top(p)}<div class="mn-sec__top"><b>${p}</b></div><div class="mn-log">${own.map(html).join("")}</div></section>` : ""; }).join("");
  const saveOnly = cls => `<button ${attrs("save", "")} class="mn-save ${cls}"${busy ? " disabled" : ""}${dirty() ? "" : " hidden"}>저장</button>`, saveBar = () => `<div class="mn-savebar">${saveOnly("")}</div>`;
  function editView(){
    const keys = allKeys().filter(k => k in draft().items);
    return head(`${ownerDay(date)} 수정`, saveOnly("mn-write is-head")) + byPart(keys, k => card(k, keys.indexOf(k))) + saveBar();
  }
  const sideView = name => pane === "days" ? daysView(name) : itemView(name);
  // 고른 동작 하나만 적는다. 고른 것이 없으면 (넓은 화면의 첫 화면) 날짜별 기록
  // 보기만 하는 사람에게는 적는 칸 대신 그 동작을 적은 날들을 보여 준다
  const readItem = name => { const list = daysOf(name).filter(d => peekKey in d.items);
    return head(esc(nameOf(peekKey))) + (!list.length ? empty(NONE) : `<div class="mn-log">${list.map(d => { const o = d.items[peekKey], memo = (o.memo || "").trim();
      return `<div class="mn-pair"><div class="mn-pair__top"><span></span><b>${day(d.date)}</b><span>${badge(o.st)}</span></div>${memo ? `<div class="mn-cell"><p>${esc(memo)}</p></div>` : ""}</div>`; }).join("")}</div>`); };
  const itemView = name => !peekKey ? daysView(name) : !may("mistake.write") ? readItem(name) : head(titled("오답노트 작성"), saveOnly("mn-write is-head")) + dateRow() + card(peekKey, 0) + saveBar();
  const startItem = key => { drafts[`${who()}/${date}`] = { items: { [key]: base(key) }, shut: [], part: "" }; };

  /* ---------- 화면 ---------- */
  const NONE = "아직 기록이 없어요.", WAIT = "불러오는 중…";
  const dateInput = () => `<input type="date" data-f="date" aria-label="평가 일자" value="${date}">`, dateRow = () => `<div class="mn-row is-date"><span class="mn-lb">평가 일자</span>${dateInput()}</div>`;
  const only = (p = pane) => p === "day" || p === "edit";
  const layout = () => pane === "home" || pane === "write" ? "is-" + pane : only() ? "is-only" : "is-side"; // is-side: 현황 옆(폰은 새 쪽)에 여는 화면, is-only: 현황 없이 그날 기록만 한 칸으로 넓게
  // 한 사람의 화면 — 단원이 보는 것과 관리자가 표에서 이름을 눌러 보는 것이 같다.
  function personPages(name){
    if (!notes[name]) return [head(titled("오답노트")) + empty(error || WAIT), ""];
    if (pane === "write"){ const [left, right, top] = writeView(); return [top + dateRow() + left, right]; }
    if (only()) return [pane === "day" ? dayView(name) : editView(), ""];
    return [head(titled("오답노트"), acts(name)) + board(name), sideView(name)];
  }
  function adminHTML(){
    if (seen){ const [left, right] = personPages(seen); return `<div class="mn-desk ${notes[seen] ? layout() : ""}"><div class="mn-left">${left}</div><div class="mn-right">${right}</div></div>`; }
    if (error || !users.length) return empty(error || WAIT);
    // 단원을 고르기 전에는 전체 현황과 공연 이름 추가·변경·삭제
    return `<div class="mn-desk is-all">${allView()}${can("mistake.song") ? `<div class="mn-allsongs">${group(`${SONG} 이름`, songPanel(), "")}</div>` : ""}</div>`;
  }
  const memberHTML = () => `<div class="mn-spread ${notes[myName()] ? layout() : ""}">${personPages(myName()).map(p => `<div class="mn-page">${p}</div>`).join("")}</div>`;
  const SCROLLS = ".mn-left, .mn-right, .mn-page, .mn-desk.is-all, .mn-sheet";
  // quiet: 새로 불러온 뒤 — 내용이 그대로면 다시 그리지 않는다
  function paint(host, html, key, quiet){
    const same = host.dataset.key === key;
    if (quiet && same && host._html === html) return;
    const at = same ? [...host.querySelectorAll(SCROLLS)].map(e => [e.scrollTop, e.scrollLeft]) : [];
    const outer = $("bk-reader-scroll"), y = outer.scrollTop;
    host.innerHTML = html; host._html = html; host.dataset.key = key;
    if (at.some(([t, l]) => t || l)) host.querySelectorAll(SCROLLS).forEach((e, i) => { [e.scrollTop, e.scrollLeft] = at[i] || [0, 0]; }); // 새로 그린 칸은 이미 맨 위다
    if (y) outer.scrollTop = same ? y : 0;
  }
  function draw(quiet){
    if (!$("admin-mistakes").hidden) paint($("admin-mistakes"), adminHTML(), `${pane === "write"}/${seen}`, quiet === true);
    $("view-mistake").classList.toggle("is-one", only()); // 넓은 책도 두 쪽이 아니라 한 쪽으로 (style.css)
    if (!$("view-mistake").hidden) paint($("view-mistake"), memberHTML(), `${pane === "write"}`);
    queueGoback(); // app.js — ✕ 책갈피를 뒤로가기로
  }
  // 오답 책갈피의 숫자 (책갈피는 기록이 없어도 늘 보인다). 숫자 = 지금 불통과인 항목
  function renderTab(){
    const name = myName(), need = count(itemsAt(name, END, allKeys()), "fail");
    $("bk-badge-mistake").textContent = need; $("bk-badge-mistake").hidden = !need;
  }

  /* ---------- 누르기 ---------- */
  const sideBox = () => host().querySelector(".mn-right, .mn-page + .mn-page, .mn-desk.is-all"), leftBox = () => host().querySelector(".mn-left, .mn-page") || {};
  // 화면을 열고 닫을 때는 책장을 넘긴다 (app.js) — 화면을 바꾸기 바로 앞에 부르면 다 그린 뒤 넘어간다. back: 오른쪽으로
  function turnLeaf(back){
    const pre = canTurn() && !turnPending ? captureView() : null;
    if (pre) queueMicrotask(() => scheduleTurn(pre, back));
  }
  // 좁은 화면은 쪽 전체가 바뀌므로 늘, 넓은 화면은 날짜별 기록·작성만 (동작을 고르면 옆 칸만 바뀌어 넘기지 않는다)
  const turns = next => innerWidth < (mineOpen() ? 800 : 1000) || [next, pane, ...trail.map(t => t.pane)].some(p => p === "days" || p === "day" || p === "write");
  // 다른 화면으로. from: 지나온 화면 (현황에서 고르면 늘 현황으로 돌아간다)
  function open(next, { key = "", dt = "", fromHome = false } = {}){
    leave(() => {
      if (turns(next)) turnLeaf(false);
      const here = { pane, peekKey, peekDay, y: $("bk-reader-scroll").scrollTop, side: (sideBox() || {}).scrollTop || 0, left: leftBox().scrollTop || 0 }, home = pane === "home" ? here : trail[0];
      if (solo()) delete drafts[`${who()}/${date}`];
      trail = fromHome ? [home] : [...trail, here];
      pane = next; peekKey = key; peekDay = dt;
      if (next === "write"){ date = picked; if (key){ openPart(key.split("|")[0]); if (draft().part === SONG && !(key in draft().items)) addItem(key); } }
      if (next === "item"){ date = picked; startItem(key); }
      if (next === "edit"){ date = dt; const d = drafts[`${who()}/${date}`] = { items: {}, shut: [], part: "" }; itemsOf(savedOf(who(), dt)).forEach(k => { d.items[k] = base(k); }); }
      queueMicrotask(() => { $("bk-reader-scroll").scrollTop = 0; if (sideBox()) sideBox().scrollTop = 0; if (only(next)) leftBox().scrollTop = 0; if (next === "write" && key) toCard(key); });
    });
  }
  function pop(){
    if (turns()) turnLeaf(true);
    const to = trail.pop() || { pane: "home", peekKey: "", peekDay: "", y: 0, side: 0, left: 0 }, wasOnly = only();
    if (solo()) delete drafts[`${who()}/${date}`];
    ({ pane, peekKey, peekDay } = to);
    queueMicrotask(() => { $("bk-reader-scroll").scrollTop = to.y; if (sideBox()) sideBox().scrollTop = to.side; if (wasOnly) leftBox().scrollTop = to.left; });
  }
  const goBack = () => leave(pop);
  // 전체 현황에서 단원을 누르면 그 단원으로, 뒤로가기는 보던 자리로
  function toPerson(name){
    turnLeaf(false); allY = [$("bk-reader-scroll").scrollTop, (sideBox() || {}).scrollTop || 0];
    reset(); seen = name; renaming = songErr = asking = ""; draw(); loadPerson(name);
  }
  function toAll(){
    turnLeaf(true); reset(); seen = ""; draw(); loadAll();
    $("bk-reader-scroll").scrollTop = allY[0]; if (sideBox()) sideBox().scrollTop = allY[1];
  }
  // 그 항목의 카드로 — 넓은 화면은 오른쪽 칸만, 좁은 화면은 책 안쪽 전체가 움직인다
  function toCard(key){
    const c = [...host().querySelectorAll("[data-card]")].find(b => b.dataset.card === key), box = c && [c.parentElement, $("bk-reader-scroll")].find(b => b.scrollHeight > b.clientHeight && /auto|scroll/.test(getComputedStyle(b).overflowY));
    if (box) box.scrollTop += c.getBoundingClientRect().top - box.getBoundingClientRect().top - (box === c.parentElement ? 0 : 16);
  }
  const actions = {
    who: toPerson,
    // 현황에서 — 같은 것을 한 번 더 누르면 닫힌다
    item(key){ if (pane !== "home" && peekKey === key) leave(reset); else open("item", { key, fromHome: true }); },
    days(){ if (pane !== "home" && !peekKey) leave(() => { turnLeaf(true); reset(); }); else open("days", { fromHome: true }); },
    day(dt){ open("day", { dt }); },
    edit(){ open("edit", { dt: peekDay }); },
    write(key){ open("write", { key }); },
    // 구간을 접거나 옮길 때 — 바꾼 내용이 있을 때만 묻고, 보기만 했으면 선택을 풀고 넘어간다
    part(x){
      const now = draft().part;
      leave(() => {
        const d = draft();
        Object.keys(d.items).forEach(k => { if (now && k.startsWith(now + "|")) delete d.items[k]; });
        tidy(); openPart(x === now ? "" : x); renaming = songErr = asking = "";
      }, !!now && dirty(now + "|"), () => {});
    },
    detail(key){
      const d = draft();
      if (key in d.items){
        if (d.shut.includes(key)) d.shut = flip(d.shut, key);
        else if (touched(key)) d.shut.push(key); // 바꾼 내용이 있으면 닫아도 버리지 않는다 (저장 단추가 계속 나온다)
        else { delete d.items[key]; tidy(); }
        draw();
      } else if (dirty(SONG + "|")) leave(() => { draft().part = SONG; addItem(key); }, true, () => {});
      else { addItem(key); draw(); }
      toCard(key);
    },
    st(x, key){ Object.assign(draft().items[key], { st: x, set: true }); draw(); },
    async save(){ if (await save()){ pop(); draw(); } },
    wipe(){ wipe(peekDay); },
    "song-cancel"(){ const id = renaming; renaming = songErr = asking = ""; draw(); toTile(id); },
    "song-rename"(id){ renaming = id; songErr = asking = ""; draw(); const el = $("admin-mistakes").querySelector("[data-song] input"); el.focus({ preventScroll: true }); el.select(); },
    async "song-delete"(id){
      if (asking !== id){ asking = id; draw(); return; } // 한 번 더 누르면 지운다
      if (await songPost({ action: "deleteSong", id })){
        Object.values(drafts).forEach(d => { delete d.items[`${SONG}|${id}`]; });
        renaming = ""; renderTab();
      }
      asking = ""; draw();
    },
  };
  const toTile = id => { const el = [...$("admin-mistakes").querySelectorAll("[data-a=song-rename]")].find(b => b.dataset.x === id); if (el) el.focus({ preventScroll: true }); };
  function onClick(e){
    const b = e.target.closest("[data-a]"); if (!b || busy) return;
    const host = e.currentTarget, { a, x, key, t } = b.dataset;
    actions[a](x, key, t);
    if (host.contains(document.activeElement)) return;
    const again = [...host.querySelectorAll("[data-a]")].find(q => q.dataset.a === a && q.dataset.x === x && q.dataset.key === key && q.dataset.t === t);
    if (again && $("mn-ask").hidden) again.focus({ preventScroll: true });
  }
  function onChange(e){
    const f = e.target.dataset.f, v = e.target.value;
    if (f === "date" && v) { const part = draft().part; leave(() => { if (solo()) delete drafts[`${who()}/${date}`]; date = picked = v; if (pane === "item") startItem(peekKey); else openPart(part); }); }
    else return;
    if (!$("mn-ask").hidden) e.target.value = date; // 묻는 동안에는 원래 고른 것 그대로
    else { const el = e.currentTarget.querySelector(`[data-f=${f}]`); if (el) el.focus({ preventScroll: true }); }
  }
  async function onSubmit(e){
    e.preventDefault();
    const kind = e.target.dataset.song, name = e.target.elements.song.value.trim(), id = renaming;
    if (!name) return;
    const same = kind === "rename" && (songs.find(s => s.id === id) || {}).name === name;
    const ok = same || await songPost(kind === "add" ? { action: "addSong", name } : { action: "renameSong", id, name });
    if (ok) renaming = "";
    draw();
    if (ok) return toTile(id); // 고친 곡(또는 곡 추가) 타일로 돌아간다
    const input = $("admin-mistakes").querySelector("[data-song] input");
    if (input){ input.value = name; input.focus({ preventScroll: true }); }
  }
  ["admin-mistakes", "view-mistake"].forEach(id => { $(id).addEventListener("click", onClick); $(id).addEventListener("change", onChange); });
  $("admin-mistakes").addEventListener("submit", onSubmit);
  ["admin-mistakes", "view-mistake"].forEach(id => $(id).addEventListener("input", e => { const k = e.target.dataset.memo; if (k === undefined) return; draft().items[k].memo = e.target.value; host().querySelectorAll("[data-a=save]").forEach(b => { b.hidden = !dirty(); }); }));

  return {
    // 뒤로 갈 화면이 있으면 뒤로 가는 일을 돌려준다 (없으면 null → ✕ 책 덮기)
    back: () => pane !== "home" && (mineOpen() || adminOpen()) ? goBack : adminOpen() && !mineOpen() && seen ? toAll : null,
    openAdmin,
    open(){ goHome(); draw(); refresh(true); },  // 오답 책갈피를 열 때
    refresh,
    reset(){ clear(); renderTab(); $("admin-mistakes").innerHTML = $("view-mistake").innerHTML = ""; },
  };
})();
