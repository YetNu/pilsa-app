// 오답노트 — 단원이 "오답" 책갈피에서 세부 항목마다 통과·불통과와 부족한 점을 직접 적는다.
// 관리자는 관리자 화면 "오답노트"에서 모든 단원의 기록을 보고 통과·불통과를 적을 수 있다 (부족한 점은 보기만).
// 화면(pane): home 전체 현황 → item 그 동작의 이전 기록 · fails 불통과 항목(좁은 화면) · days 날짜 목록 → day 그날 기록 모두 → edit 그날 기록 고치기 · write 작성
// 서버: netlify/functions/mistakes.js, 구간·항목 목록: data.js MISTAKE, 모양: css/mistake.css
// 화면은 통째로 다시 그린다 (draw). app.js의 api / showView / showAlertModal 등을 쓴다
const Mistake = (() => {
  const { DETAIL, SONG, ST } = MISTAKE, PART = Object.keys(DETAIL), LABEL = Object.fromEntries(ST);
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const flip = (list, x) => list.includes(x) ? list.filter(y => y !== x) : [...list, x];
  const day = d => { const x = new Date(d + "T00:00"); return `${x.getMonth() + 1}월 ${x.getDate()}일 (${"일월화수목금토"[x.getDay()]})`; };

  /* ---------- 상태 ---------- */
  let users = [], songs = [];  // 승인된 회원 이름, 공연곡 [{ id, name }]
  let notes = {};              // 이름 → [{ date, items: { "구간|세부 항목": { st, memo } } }] (최근 날짜부터)
  let pane, seen, date, picked, drafts; // 보는 화면(맨 위 설명), 관리자가 고른 단원, 적는 연습 일자, 작성에서 고른 연습 일자, 쓰던 내용
  let setting, renaming, songErr, asking; // 공연곡 설정
  let peekKey, peekDay, trail;          // 보고 있는 동작·날짜, 지나온 화면(뒤로가기)
  let busy = false, error = "", loadedAt = 0, turn = 0;
  function clear(){
    users = []; songs = []; notes = {};
    pane = "home"; seen = ""; date = picked = toISODate(new Date()); drafts = {};
    setting = false; renaming = ""; songErr = ""; asking = "";
    peekKey = peekDay = ""; trail = [];
    busy = false; error = ""; loadedAt = 0; turn++;
  }
  clear();
  const myName = () => (getCurrentUser() || {}).name || "";
  const adminOpen = () => !$("view-admin").hidden && !$("admin-mistakes").hidden, mineOpen = () => !$("view-mistake").hidden;
  // 지금 적고 있는 화면·사람 — 단원 화면에서는 늘 본인
  const host = () => $(mineOpen() ? "view-mistake" : "admin-mistakes"), who = () => mineOpen() ? myName() : seen;
  const writing = () => (pane === "write" || pane === "edit") && (mineOpen() || (adminOpen() && !!seen));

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
  const reset = () => { if (pane === "edit") delete drafts[`${who()}/${date}`]; pane = "home"; peekKey = peekDay = ""; trail = []; };
  const goHome = () => { if (!dirty()) reset(); };
  // 관리자 화면은 들어올 때마다 단원 선택부터 (저장하지 않은 것이 남아 있으면 그대로 둔다)
  async function openAdmin(){
    if (!dirty()){ reset(); seen = ""; date = picked = toISODate(new Date()); setting = false; renaming = songErr = asking = ""; }
    draw();
    const mine = turn;
    try { const r = await api("/mistakes?admin=1"); if (mine !== turn) return; users = r.users; songs = r.songs; error = ""; }
    catch (err){ if (mine !== turn) return; error = err.message; }
    draw();
    if (seen) loadPerson(seen); // 그사이 단원이 적은 글까지
  }
  async function loadPerson(name){
    const mine = turn;
    try { const r = await api(`/mistakes?name=${encodeURIComponent(name)}`); if (mine !== turn) return; setNotes(name, r.days); error = ""; }
    catch (err){ if (mine !== turn) return; error = err.message; }
    if (seen === name) draw();
  }
  // 고른 항목을 그날 기록으로 저장한다 — 그날 기록이 이미 있으면 고른 항목만 바뀐다. 되면 true
  async function save(){
    if (busy) return false;
    const mine = turn, name = who(), dt = date, d = draft(), own = mineOpen();
    const keys = Object.keys(d.items).filter(touched), none = keys.find(k => !d.items[k].st);
    if (none){ showAlertModal(`${nameOf(none)}의 통과·불통과를 골라 주세요.`); toCard(none); return false; }
    if (!keys.length) return false;
    busy = true; markBusy();
    try {
      const r = await post({ action: "save", name, date: dt, items: Object.fromEntries(keys.map(k => [k, own ? { st: d.items[k].st, memo: d.items[k].memo } : { st: d.items[k].st }])) });
      if (mine !== turn) return false;
      notes[name] = r.days; if (name === myName()) renderTab();
      Object.keys(drafts).forEach(k => { if (k.startsWith(name + "/")) delete drafts[k]; });
      toast(`${own ? "" : name + " "}${day(dt)} 기록을 ${r.updated ? "수정" : "저장"}했어요.`);
      return true;
    } catch (err){ if (mine === turn) showAlertModal(err.message); return false; }
    finally { if (mine === turn){ busy = false; markBusy(); } }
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
  const ICON = {
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.8 1.17V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-2.9-1.08l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 3.09 14H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.18-2.8l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 2.8 1.18l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 20.91 10H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>', bin: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
  };
  const iconBtn = (icon, label, at = 'type="submit"') => `<button ${at} class="mn-icon" aria-label="${esc(label)}" title="${esc(label)}">${svg(ICON[icon])}</button>`;
  // 구간 단추 — 칸마다 세부 항목 하나의 상태 색
  function partBtn(a, part, stateOf, on){
    const sts = keysOf(part).map(k => stateOf(k) || ""), done = sts.filter(s => s === "pass").length;
    return `<button ${attrs(a, part)} class="mn-chip mn-part${sts.length && done === sts.length ? " is-full" : ""}" ${pressed(on)}><i class="mn-bat" role="img" aria-label="${sts.length}개 중 ${done}개 통과">${(sts.length ? sts : [""]).map(s => `<u class="${s && "is-" + s}"></u>`).join("")}</i><span>${part}</span></button>`;
  }
  const stateChip = (a, key, st, on, off = false) => chip(a, key, nameOf(key), on, { cls: st ? `is-mark is-${st}` : "", off });
  // 제목 줄 (뒤로가기는 책 옆 ✕ 책갈피가 바뀌어 맡는다). 단원 화면은 책 제목 글씨(h2), 관리자 화면은 작은 제목(h3)
  const head = (title, side = "") => { const tag = mineOpen() ? "h2" : "h3"; return `<div class="mn-head"><${tag}>${title}</${tag}>${side}</div>`; };

  /* ---------- 작성 (단원 화면과 관리자 화면이 함께 쓴다) ---------- */
  // 부족한 점은 본인만 적고, 관리자는 보기만 한다
  function card(key, i){
    const o = draft().items[key], past = prevDay(who(), date, key.split("|")[0]), old = past && ((past.items[key] || {}).memo || "").trim(), own = mineOpen(), now = today(key);
    const memo = (label, dt, text) => `<div class="mn-g"><span class="mn-lb">${label} <small>${day(dt)}</small></span><p class="mn-old${text ? "" : " is-none"}">${esc(text || "적은 내용이 없어요.")}</p></div>`;
    return `<section class="mn-card" data-card="${esc(key)}">
      <div class="mn-card__top"><b class="mn-card__name">${esc(nameOf(key))}</b>
      <div class="mn-two" role="group" aria-label="개선 상태">${ST.map(([v, t]) => chip("st", v, t, o.st === v, { key, cls: `is-dot is-${v}` })).join("")}</div></div>
      ${old ? memo("지난 부족한 점", past.date, old) : ""}${own ? `<div class="mn-g"><textarea id="mn-memo-${i}" aria-label="${esc(nameOf(key))} 부족한 점" placeholder="부족한 점" data-memo="${esc(key)}" maxlength="500">${esc(o.memo)}</textarea></div>` : memo("부족한 점", date, now && now.memo.trim())}
    </section>`;
  }
  const songPanel = () => `<div class="mn-songs">${songs.map(({ id, name }) => { const n = esc(name); return renaming === id
    ? `<form class="mn-song" data-song="rename"><input name="song" maxlength="60" aria-label="새 이름" value="${n}">${iconBtn("ok", "저장")}${iconBtn("x", "취소", attrs("song-cancel", ""))}</form>`
    : `<div class="mn-song"><input class="is-locked" readonly tabindex="-1" aria-label="공연곡" value="${n}">${iconBtn("pen", `${name} 이름 변경`, attrs("song-rename", id))}${asking === id ? `<button ${attrs("song-delete", id)} class="mn-sure">삭제</button>` : iconBtn("bin", `${name} 삭제`, attrs("song-delete", id))}</div>`; }).join("")}
    <form class="mn-song" data-song="add"><input name="song" maxlength="60" aria-label="공연곡 추가" placeholder="공연곡 추가">${iconBtn("plus", "추가")}</form></div>
    <p class="mn-err" role="alert">${esc(songErr)}</p>`;
  function writeView(){
    const d = draft(), part = d.part, isSong = part === SONG, stateOf = k => (d.items[k] || base(k)).st;
    const here = part ? keysOf(part).filter(k => k in d.items) : [], showing = here.length && !(isSong && setting), canSave = showing;
    const saveBtn = cls => `<button ${attrs("save", "")} class="mn-save ${cls}" aria-label="${esc(who())} ${day(date)} 기록 저장"${busy ? " disabled" : ""}${dirty() ? "" : " hidden"}>저장</button>`;
    const details = !part ? "" : `<div class="mn-details${isSong && !mineOpen() ? " has-gear" : ""}">
      ${canSave ? saveBtn("is-top") : ""}${isSong && !mineOpen() ? iconBtn(setting ? "x" : "gear", setting ? "설정 닫기" : "공연곡 설정", attrs("song-set", "")) : ""}
      ${isSong && setting ? group(`${part} 세부 항목`, songPanel(), "")
        : group(`${part} ${isSong ? "세부 항목" : "세부항목 바로가기"}`, keysOf(part).map(k => stateChip("detail", k, stateOf(k), isSong && k in d.items && !d.shut.includes(k))).join(""), isSong ? "mn-grid" : "mn-grid is-jump")}</div>`;
    return [group("실수 발생 구간", PART.map(p => partBtn("part", p, stateOf, part === p)).join(""), "mn-grid") + details,
      showing ? here.filter(k => !d.shut.includes(k)).map(card).join("") + (canSave ? `<div class="mn-savebar">${saveBtn("")}</div>` : "") : ""];
  }

  /* ---------- 전체 현황과 이전 기록 (단원 화면과 관리자 화면이 함께 쓴다) ---------- */
  const tally = list => ST.map(([v, t]) => `<span class="mn-st is-${v}">${t} ${count(list, v)}</span>`).join("");
  const END = "9999-12-31";
  const writeBtn = `<button ${attrs("write", "")} class="mn-save mn-write">작성</button>`;
  // 좁은 화면은 불통과 항목이 옆에 안 보이므로 단추로 연다 (넓은 화면은 CSS가 숨긴다)
  const failBtn = name => count(itemsAt(name, END, allKeys()), "fail") ? `<button ${attrs("fails", "")} class="mn-failbtn">불통과 항목</button>` : "";
  // 날짜별·작성 — 단원 화면은 제목 줄 오른쪽(수정 단추와 같은 줄), 제목이 없는 관리자 화면은 개수 줄 오른쪽
  const acts = name => (daysOf(name).length ? `<button ${attrs("days", "")} class="mn-days" ${pressed(pane !== "home" && pane !== "fails" && !peekKey)}>날짜별</button>` : "") + writeBtn;
  // 구간마다 통과 개수와, 세부 항목을 마지막 기록의 색으로
  function board(name, side = ""){
    const now = itemsAt(name, END, allKeys()), stateOf = k => (lastOf(name, END, k, true) || { o: {} }).o.st;
    return `<div class="mn-sum">${tally(now)}${failBtn(name)}${side}</div>` + PART.map(p => {
      const keys = keysOf(p); if (!keys.length) return "";
      return `<section class="mn-sec"><div class="mn-sec__top"><b>${p}</b><small>${count(itemsAt(name, END, keys), "pass")} / ${keys.length}</small></div>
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
  const daysView = name => head("날짜별 기록") + `<div class="mn-log is-days">${daysOf(name).map(d => `<button ${attrs("day", d.date)} class="mn-past"><b>${day(d.date)}</b>${go}<span class="mn-parts">${partTally(d)}</span></button>`).join("")}</div>`;
  // 그날 적은 것 모두 — 왼쪽 지난번(같은 구간을 바로 전에 적은 날), 오른쪽 이날. 지난번에 안 적었으면 안 적은 그대로 보인다. 고치기는 "수정"을 눌러서
  function dayView(name){
    const d = savedOf(name, peekDay) || { items: {} }, keys = itemsOf(d);
    const was = Object.fromEntries(PART.map(p => [p, prevDay(name, peekDay, p)])), parts = PART.filter(p => keys.some(k => k.startsWith(p + "|"))), same = parts.every(p => was[p] === was[parts[0]]);
    const dates = p => `<div class="mn-vs is-dates"><span>${was[p] ? day(was[p].date) : "지난 기록 없음"}</span><span>${day(peekDay)}</span></div>`; // 구간마다 지난번이 다르면 구간 위마다, 같으면 맨 위에 한 번
    const cell = (o, cls) => `<div class="mn-cell ${cls}">${o ? badge(o.st) + (o.memo.trim() ? `<p>${esc(o.memo.trim())}</p>` : "") : "<small>기록 없음</small>"}</div>`;
    return head(day(peekDay), keys.length ? `<button ${attrs("edit", "")} class="mn-save mn-write">수정</button>` : "") + (keys.length
      ? (same ? dates(parts[0]) : "")
        + byPart(keys, k => k, k => `<div class="mn-pair"><b>${esc(nameOf(k))}</b><div class="mn-vs">${cell((was[k.split("|")[0]] || { items: {} }).items[k], "is-was")}${cell(d.items[k], "is-now")}</div></div>`, "mn-log", same ? undefined : dates)
      : empty(NONE));
  }
  // 구간 제목 아래에 그 구간의 것만 (없는 구간은 빠진다)
  const byPart = (list, keyOf, html, cls, top = () => "") => PART.map(p => { const mine = list.filter(x => keyOf(x).startsWith(p + "|"));
    return mine.length ? `<section class="mn-sec">${top(p)}<div class="mn-sec__top"><b>${p}</b></div><div class="${cls}">${mine.map(html).join("")}</div></section>` : ""; }).join("");
  function editView(){
    const keys = allKeys().filter(k => k in draft().items);
    const save = cls => `<button ${attrs("save", "")} class="mn-save ${cls}"${busy ? " disabled" : ""}${dirty() ? "" : " hidden"}>저장</button>`;
    return head(`${day(date)} 수정`, save("mn-write is-head")) + byPart(keys, k => k, k => card(k, keys.indexOf(k)), "mn-log") + `<div class="mn-savebar">${save("")}</div>`;
  }
  const sideView = name => pane === "days" ? daysView(name) : pane === "day" ? dayView(name) : pane === "edit" ? editView() : itemView(name);
  // 고른 동작의 이전 기록. 고른 것이 없으면 (넓은 화면의 첫 화면, 좁은 화면의 fails) 불통과 항목과 거기 적은 부족한 점
  function itemView(name){
    if (!peekKey){
      const fails = allKeys().map(k => [k, (lastOf(name, END, k, true) || {}).o]).filter(([, o]) => o && o.st === "fail");
      return head("불통과 항목") + (fails.length ? byPart(fails, x => x[0], ([k, o]) => `<button ${attrs("item", k)} class="mn-fail"><b>${esc(nameOf(k))}</b>${o.memo.trim() ? `<span>${esc(o.memo.trim())}</span>` : ""}</button>`, "mn-fails") : empty("불통과 항목이 없어요."));
    }
    const days = daysOf(name).filter(d => peekKey in d.items); // 최근 날짜부터
    return head(esc(nameOf(peekKey))) + (days.length
      ? `<div class="mn-log">${days.map(d => { const o = d.items[peekKey], memo = o.memo.trim(); return `<button ${attrs("day", d.date)} class="mn-past"><span class="mn-when">${badge(o.st)}<b>${day(d.date)}</b></span>${go}${memo ? `<p>${esc(memo)}</p>` : ""}</button>`; }).join("")}</div>`
      : empty(NONE));
  }

  /* ---------- 화면 ---------- */
  const NONE = "아직 기록이 없어요.", WAIT = "불러오는 중…";
  const field = (label, html) => `<label class="mn-g"><span class="mn-lb">${label}</span>${html}</label>`, dateInput = () => `<input type="date" data-f="date" aria-label="연습 일자" value="${date}">`;
  const layout = () => pane === "home" || pane === "write" ? "is-" + pane : "is-side"; // is-side: 현황 옆(폰은 새 쪽)에 여는 화면
  function adminHTML(){
    const ready = !error && seen && notes[seen], write = ready && pane === "write";
    const pick = `<div class="mn-pick${write ? "" : " is-one"}">${field("단원 선택", `<select data-f="who"><option value="">선택하세요</option>${users.map(u => `<option${u === seen ? " selected" : ""}>${esc(u)}</option>`).join("")}</select>`)}
      ${write ? field("연습 일자", dateInput()) : ""}</div>`;
    const [left, right] = write ? writeView() : ready ? [board(seen, acts(seen)), sideView(seen)] : [seen || error || !users.length ? "" : group(`${SONG} 이름`, songPanel(), ""), error ? empty(error) : seen ? empty(WAIT) : ""]; // 단원을 고르기 전에는 공연 이름 추가·변경·삭제
    return `<div class="mn-desk ${ready ? layout() : ""}"><div class="mn-left">${write ? head("오답노트 작성") : ""}${pick}${left}</div><div class="mn-right">${right}</div></div>`;
  }
  function memberHTML(){
    const name = myName();
    let pages;
    if (!notes[name]) pages = [head("오답노트") + empty(error || WAIT)];
    else if (pane === "write"){ const [left, right] = writeView(); pages = [`${head("오답노트 작성")}<div class="mn-row is-date"><span class="mn-lb">연습 일자</span>${dateInput()}</div>${left}`, right]; }
    else pages = [head("오답노트", `<div class="mn-sum">${tally(itemsAt(name, END, allKeys()))}</div>${failBtn(name)}${acts(name)}`) + board(name), sideView(name)];
    return `<div class="mn-spread ${notes[name] ? layout() : ""}">${pages.map(p => `<div class="mn-page">${p}</div>`).join("")}</div>`;
  }
  const SCROLLS = ".mn-left, .mn-right, .mn-page";
  function paint(host, html, key){
    const same = host.dataset.key === key, at = same ? [...host.querySelectorAll(SCROLLS)].map(e => e.scrollTop) : [];
    const outer = $("bk-reader-scroll"), y = outer.scrollTop;
    host.innerHTML = html; host.dataset.key = key;
    host.querySelectorAll(SCROLLS).forEach((e, i) => { e.scrollTop = at[i] || 0; });
    outer.scrollTop = same ? y : 0;
  }
  function draw(){
    if (!$("admin-mistakes").hidden) paint($("admin-mistakes"), adminHTML(), `${pane === "write"}/${seen}`);
    if (!$("view-mistake").hidden) paint($("view-mistake"), memberHTML(), `${pane === "write"}`);
    queueMicrotask(updateGoback); // app.js — ✕ 책갈피를 뒤로가기로
  }
  // 오답 책갈피의 숫자 (책갈피는 기록이 없어도 늘 보인다). 숫자 = 지금 불통과인 항목
  function renderTab(){
    const name = myName(), need = count(itemsAt(name, END, allKeys()), "fail");
    $("bk-badge-mistake").textContent = need; $("bk-badge-mistake").hidden = !need;
  }

  /* ---------- 누르기 ---------- */
  const sideBox = () => host().querySelector(".mn-right, .mn-page + .mn-page");
  // 화면을 열고 닫을 때는 책장을 넘긴다 (app.js) — 화면을 바꾸기 바로 앞에 부르면 다 그린 뒤 넘어간다. back: 오른쪽으로
  function turnLeaf(back){
    const pre = canTurn() && !turnPending ? captureView() : null;
    if (pre) queueMicrotask(() => scheduleTurn(pre, back));
  }
  // 좁은 화면은 쪽 전체가 바뀌므로 늘, 넓은 화면은 날짜별·작성만 (동작을 고르면 옆 칸만 바뀌어 넘기지 않는다)
  const turns = next => innerWidth < (mineOpen() ? 800 : 1000) || [next, pane, ...trail.map(t => t.pane)].some(p => p === "days" || p === "write");
  // 다른 화면으로. from: 지나온 화면 (현황에서 고르면 늘 현황으로 돌아간다)
  function open(next, { key = "", dt = "", fromHome = false } = {}){
    leave(() => {
      if (turns(next)) turnLeaf(false);
      const here = { pane, peekKey, peekDay, y: $("bk-reader-scroll").scrollTop, side: (sideBox() || {}).scrollTop || 0 }, home = pane === "home" ? here : trail[0];
      if (pane === "edit") delete drafts[`${who()}/${date}`];
      trail = fromHome ? [home] : [...trail, here];
      pane = next; peekKey = key; peekDay = dt;
      if (next === "write"){ date = picked; if (key){ openPart(key.split("|")[0]); if (draft().part === SONG && !(key in draft().items)) addItem(key); } }
      if (next === "edit"){ date = dt; const d = drafts[`${who()}/${date}`] = { items: {}, shut: [], part: "" }; itemsOf(savedOf(who(), dt)).forEach(k => { d.items[k] = base(k); }); }
      queueMicrotask(() => { $("bk-reader-scroll").scrollTop = 0; if (sideBox()) sideBox().scrollTop = 0; if (next === "write" && key) toCard(key); });
    });
  }
  function pop(){
    if (turns()) turnLeaf(true);
    const to = trail.pop() || { pane: "home", peekKey: "", peekDay: "", y: 0, side: 0 };
    if (pane === "edit") delete drafts[`${who()}/${date}`];
    ({ pane, peekKey, peekDay } = to);
    queueMicrotask(() => { $("bk-reader-scroll").scrollTop = to.y; if (sideBox()) sideBox().scrollTop = to.side; });
  }
  const goBack = () => leave(pop);
  // 그 항목의 카드로 — 넓은 화면은 오른쪽 칸만, 좁은 화면은 책 안쪽 전체가 움직인다
  function toCard(key){
    const c = [...host().querySelectorAll("[data-card]")].find(b => b.dataset.card === key), box = c && [c.parentElement, $("bk-reader-scroll")].find(b => b.scrollHeight > b.clientHeight && /auto|scroll/.test(getComputedStyle(b).overflowY));
    if (box) box.scrollTop += c.getBoundingClientRect().top - box.getBoundingClientRect().top - (box === c.parentElement ? 0 : 16);
  }
  const actions = {
    // 현황에서 — 같은 것을 한 번 더 누르면 닫힌다
    item(key){ if (pane !== "home" && peekKey === key) leave(reset); else open("item", { key, fromHome: pane !== "fails" }); },
    fails(){ open("fails", { fromHome: true }); },
    days(){ if (pane !== "home" && pane !== "fails" && !peekKey) leave(() => { turnLeaf(true); reset(); }); else open("days", { fromHome: true }); },
    day(dt){ open("day", { key: peekKey, dt }); },
    edit(){ open("edit", { key: peekKey, dt: peekDay }); },
    write(key){ open("write", { key }); },
    // 구간을 접거나 옮길 때 — 바꾼 내용이 있을 때만 묻고, 보기만 했으면 선택을 풀고 넘어간다
    part(x){
      const now = draft().part;
      leave(() => {
        const d = draft();
        Object.keys(d.items).forEach(k => { if (now && k.startsWith(now + "|")) delete d.items[k]; });
        tidy(); openPart(x === now ? "" : x); setting = false; renaming = songErr = asking = "";
      }, !!now && dirty(now + "|"), () => {});
    },
    detail(key){
      if (!key.startsWith(SONG + "|")) return toCard(key);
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
    "song-set"(){ setting = !setting; renaming = songErr = asking = ""; draw(); },
    "song-cancel"(){ renaming = songErr = ""; draw(); },
    "song-rename"(id){ renaming = id; songErr = asking = ""; draw(); $("admin-mistakes").querySelector("[data-song=rename] input").focus({ preventScroll: true }); },
    async "song-delete"(id){
      if (asking !== id){ asking = id; draw(); return; } // 한 번 더 누르면 지운다
      if (await songPost({ action: "deleteSong", id })){
        Object.values(drafts).forEach(d => { delete d.items[`${SONG}|${id}`]; });
        renderTab();
      }
      asking = ""; draw();
    },
  };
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
    if (f === "who") leave(() => { const stay = pane === "write"; reset(); if (stay) pane = "write"; seen = v; setting = false; renaming = songErr = asking = ""; if (v) loadPerson(v); });
    else if (f === "date" && v) { const part = draft().part; leave(() => { date = picked = v; openPart(part); }); }
    else return;
    if (!$("mn-ask").hidden) e.target.value = f === "who" ? seen : date; // 묻는 동안에는 원래 고른 것 그대로
    else { const el = e.currentTarget.querySelector(`[data-f=${f}]`); if (el) el.focus({ preventScroll: true }); }
  }
  async function onSubmit(e){
    e.preventDefault();
    const kind = e.target.dataset.song, name = e.target.elements.song.value.trim(), id = renaming;
    if (!name) return;
    const same = kind === "rename" && (songs.find(s => s.id === id) || {}).name === name;
    const ok = same || await songPost(kind === "add" ? { action: "addSong", name } : { action: "renameSong", id, name });
    if (ok) renaming = "";
    if (ok && kind === "add") setting = false; // 추가하면 설정을 닫아 새 공연 단추가 바로 보이게
    draw();
    const host = $("admin-mistakes"), input = host.querySelector(`[data-song=${kind}] input`);
    // 이름을 고치고 나면 추가 칸이 아니라 고친 곡의 연필로 돌아간다
    if (kind === "rename" && ok){ const pen = [...host.querySelectorAll("[data-a=song-rename]")].find(b => b.dataset.x === id); if (pen) pen.focus({ preventScroll: true }); return; }
    if (input){ if (!ok) input.value = name; input.focus({ preventScroll: true }); }
  }
  ["admin-mistakes", "view-mistake"].forEach(id => { $(id).addEventListener("click", onClick); $(id).addEventListener("change", onChange); });
  $("admin-mistakes").addEventListener("submit", onSubmit);
  $("view-mistake").addEventListener("input", e => { const k = e.target.dataset.memo; if (k === undefined) return; draft().items[k].memo = e.target.value; host().querySelectorAll("[data-a=save]").forEach(b => { b.hidden = !dirty(); }); });

  return {
    // 뒤로 갈 화면이 있으면 뒤로 가는 일을 돌려준다 (없으면 null → ✕ 책 덮기)
    back: () => pane !== "home" && (mineOpen() || adminOpen()) ? goBack : null,
    openAdmin,
    open(){ goHome(); draw(); refresh(true); },  // 오답 책갈피를 열 때
    refresh,
    reset(){ clear(); renderTab(); $("admin-mistakes").innerHTML = $("view-mistake").innerHTML = ""; },
  };
})();
