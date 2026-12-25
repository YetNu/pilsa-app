// 오답노트 — 관리자가 단원의 실수를 적고(관리자 화면 "오답노트"), 단원은 자기 기록만 본다("오답" 책갈피).
// 서버: netlify/functions/mistakes.js, 구간·항목 목록: data.js MISTAKE, 모양: css/mistake.css
// 화면은 통째로 다시 그린다 (draw). app.js의 api / showView / showAlertModal 등을 쓴다
const Mistake = (() => {
  const { DETAIL, SONG, TYPE, LV, ST } = MISTAKE, PART = Object.keys(DETAIL), LABEL = Object.fromEntries(ST);
  const STATES = ["need", "doing", "done"], SHORT = { need: "필요", doing: "진행", done: "완료" };
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const copy = x => JSON.parse(JSON.stringify(x));
  const flip = (list, x) => list.includes(x) ? list.filter(y => y !== x) : [...list, x];
  const day = d => { const x = new Date(d + "T00:00"); return `${x.getMonth() + 1}월 ${x.getDate()}일 (${"일월화수목금토"[x.getDay()]})`; };

  /* ---------- 상태 ---------- */
  let users = [], songs = [];  // 승인된 회원 이름, 공연곡 [{ id, name }]
  let notes = {};              // 이름 → [{ date, items: { "구간|세부 항목": { type, lv, st, memo } } }] (최근 날짜부터)
  let tab, seen, date, drafts; // 관리자: 보는 칸(write·log·table), 고른 단원, 연습 일자, 쓰던 내용
  let setting, renaming, songErr, asking; // 공연곡 설정
  let mtab, peekDate, peekPart, peekKey, unfolded; // 보기: 단원 화면의 칸, 고른 날짜·구간·항목, 펼친 구간
  let busy = false, error = "", loadedAt = 0, turn = 0;
  function clear(){
    users = []; songs = []; notes = {};
    tab = "write"; seen = ""; date = toISODate(new Date()); drafts = {};
    setting = false; renaming = ""; songErr = ""; asking = "";
    mtab = "note"; peekDate = peekPart = peekKey = ""; unfolded = { now: [], flow: [] };
    busy = false; error = ""; loadedAt = 0; turn++;
  }
  clear();
  const myName = () => (getCurrentUser() || {}).name || "";
  const adminOpen = () => !$("view-admin").hidden && !$("admin-mistakes").hidden;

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
  const itemsAt = (name, dt, keys) => keys.map(k => lastOf(name, dt, k, true)).filter(Boolean).map(x => x.o);
  const count = (list, st) => list.filter(o => o.st === st).length;
  const lvText = o => o.lv && o.lv !== "적음" ? `실수 ${o.lv}` : "";
  const typeText = o => TYPE.filter(t => o.type.includes(t)).join(", ");
  // 두 기록에서 달라진 것의 이름
  const changed = (a, b) => [["type", typeText(a) !== typeText(b)], ["lv", a.lv !== b.lv], ["st", a.st !== b.st], ["memo", a.memo.trim() !== b.memo.trim()]].filter(x => x[1]).map(x => x[0]);

  /* ---------- 쓰던 내용 ----------
     늘 빈 채로 시작하고, 세부 항목을 고를 때 그날 저장한 내용(없으면 지난 기록)을 가져온다.
     shut: 바꾼 것이 있는데 닫아 둔 항목, fold: 카드를 접은 항목 */
  const draft = () => drafts[`${seen}/${date}`] = drafts[`${seen}/${date}`] || { items: {}, shut: [], fold: [], part: "" };
  const before = key => lastOf(seen, date, key);
  const base = key => (savedOf(seen, date) || { items: {} }).items[key] || (before(key) || {}).o;
  const blank = () => ({ type: [], lv: "", st: "need", memo: "" });
  const touched = key => changed(base(key) || blank(), draft().items[key]).length > 0;
  const dirty = (pre = "") => !!seen && tab === "write" && Object.keys(draft().items).some(k => k.startsWith(pre) && touched(k));
  function addItem(key){
    const d = draft();
    // 공연동작은 한 번에 한 곡만 — 다른 곡을 누르면 앞의 곡은 꺼진다
    if (key.startsWith(SONG + "|")) Object.keys(d.items).forEach(k => { if (k.startsWith(SONG + "|")) delete d.items[k]; });
    d.items[key] = copy(base(key) || blank());
    tidy(); d.shut = d.shut.filter(k => k !== key);
  }
  function tidy(){ const d = draft(); d.shut = d.shut.filter(k => k in d.items); d.fold = d.fold.filter(k => k in d.items); }

  /* ---------- 서버 ---------- */
  const post = body => api("/mistakes", { method: "POST", body });
  // 내 기록 — 처음 한 번, 그 뒤로는 화면을 옮길 때 5분이 지났으면 다시
  async function refresh(force = false){
    if (!AUTH.token || (!force && Date.now() - loadedAt < 5 * 60 * 1000)) return;
    const mine = turn, name = myName(); loadedAt = Date.now();
    try {
      const r = await api("/mistakes");
      if (mine !== turn) return;
      songs = r.songs; notes[name] = r.days; error = "";
    } catch (err){ if (mine !== turn) return; loadedAt = 0; error = err.message; }
    renderTab();
    if (!$("view-mistake").hidden) draw();
  }
  async function openAdmin(){
    draw();
    const mine = turn;
    try { const r = await api("/mistakes?admin=1"); if (mine !== turn) return; users = r.users; songs = r.songs; error = ""; }
    catch (err){ if (mine !== turn) return; error = err.message; }
    draw();
  }
  async function loadPerson(name){
    const mine = turn;
    try { const r = await api(`/mistakes?name=${encodeURIComponent(name)}`); if (mine !== turn) return; notes[name] = r.days; error = ""; }
    catch (err){ if (mine !== turn) return; error = err.message; }
    if (seen === name) draw();
  }
  // 고른 항목을 그날 기록으로 저장한다 — 그날 기록이 이미 있으면 고른 항목만 바뀐다. 되면 true
  async function save(){
    if (busy) return false;
    const mine = turn, name = seen, dt = date, d = draft();
    busy = true; markBusy();
    try {
      const r = await post({ action: "save", name, date: dt, items: d.items });
      if (mine !== turn) return false;
      notes[name] = r.days; if (name === myName()) renderTab();
      Object.keys(drafts).forEach(k => { if (k.startsWith(name + "/")) delete drafts[k]; });
      peekDate = dt; peekPart = d.part; peekKey = "";
      toast(`${name} ${day(dt)} 기록을 ${r.updated ? "수정" : "저장"}했어요.`);
      return true;
    } catch (err){ if (mine === turn) showAlertModal(err.message); return false; }
    finally { if (mine === turn){ busy = false; markBusy(); } }
  }
  const markBusy = () => $("admin-mistakes").querySelectorAll("[data-a=save]").forEach(b => { b.disabled = busy; });
  async function songPost(body){
    if (busy) return false;
    const mine = turn; busy = true;
    try { const r = await post(body); if (mine !== turn) return false; songs = r.songs; songErr = ""; return true; }
    catch (err){ if (mine === turn) songErr = err.message; return false; }
    finally { if (mine === turn) busy = false; }
  }

  /* ---------- 저장하지 않고 넘어갈 때 ---------- */
  // 바꾼 것이 있으면 물어본 뒤에 go를 부른다. drop: 저장하지 않기로 했을 때 버리는 일
  function leave(go, isDirty = dirty(), drop = () => delete drafts[`${seen}/${date}`]){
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
    if (!adminOpen() || !dirty()) return;
    const go = e.target.closest("#bk-tabs button, [data-admin-tab], #admin-pick-list [data-pick], #btn-cover-pilsa, #btn-cover-memo");
    if (!go || go.dataset.bkSec === "settings" || go.dataset.adminTab === "mistakes" || go.dataset.pick === "mistakes") return;
    e.preventDefault(); e.stopPropagation();
    leave(() => queueMicrotask(() => go.click()));
  }, true);
  window.addEventListener("beforeunload", e => { if (adminOpen() && dirty()){ e.preventDefault(); e.returnValue = ""; } });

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
  // 구간 단추 = 배터리. 칸마다 세부 항목 하나의 상태 색
  function partBtn(a, part, stateOf, on){
    const sts = keysOf(part).map(k => stateOf(k) || ""), done = sts.filter(s => s === "done").length;
    return `<button ${attrs(a, part)} class="mn-chip mn-part${sts.length && done === sts.length ? " is-full" : ""}" ${pressed(on)}><i class="mn-bat" role="img" aria-label="${sts.length}개 중 ${done}개 완료">${(sts.length ? sts : [""]).map(s => `<u class="${s && "is-" + s}"></u>`).join("")}</i><span>${part}</span></button>`;
  }
  const stateChip = (a, key, st, on, off = false) => chip(a, key, nameOf(key), on, { cls: st ? `is-mark is-${st}` : "", off });
  const switcher = (a, list, now) => `<div class="mn-sw">${list.map(([v, t]) => `<button ${attrs(a, v)} ${pressed(now === v)}>${t}</button>`).join("")}</div>`;
  const head = (title, side = "", tag = "h3") => `<div class="mn-head"><${tag}>${title}</${tag}>${side}</div>`;

  /* ---------- 관리자: 작성 ---------- */
  function card(key, i){
    const d = draft(), o = d.items[key], past = before(key), open = !d.fold.includes(key);
    const sum = [typeText(o), lvText(o), LABEL[o.st]].filter(Boolean).join(" · ");
    return `<section class="mn-card">
      <button ${attrs("fold", key)} class="mn-card__top" aria-expanded="${open}"><b>${key.split("|")[0]} · ${esc(nameOf(key))}</b><i>${svg(`<path stroke-width="2.5" d="${open ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"}"/>`, 24)}</i>${open ? "" : `<small>${esc(sum)}</small>`}</button>
      ${open ? `
      ${group("실수 유형", TYPE.map(t => chip("type", t, t, o.type.includes(t), { key })).join(""), "mn-types")}
      ${group("실수 강도", LV.map(t => chip("lv", t, t, o.lv === t, { key })).join(""), "mn-three")}
      ${group("개선 상태", ST.map(([v, t]) => chip("st", v, t, o.st === v, { key, cls: `is-dot is-${v}`, off: v === "done" && !mistakeCanDone(o) })).join(""), "mn-three")}
      <div class="mn-memos${past ? " is-pair" : ""}">
        ${past ? `<div class="mn-g"><span class="mn-lb">지난 특이사항 <small>${day(past.date)}</small></span><p class="mn-old">${past.o.memo ? esc(past.o.memo) : "적은 내용이 없어요."}</p></div>` : ""}
        <div class="mn-g"><label class="mn-lb" for="mn-memo-${i}">${past ? "이번 특이사항" : "특이사항"}</label><textarea id="mn-memo-${i}" data-memo="${esc(key)}" maxlength="500">${esc(o.memo)}</textarea></div>
      </div>` : ""}
    </section>`;
  }
  const songPanel = () => `<div class="mn-songs">${songs.map(({ id, name }) => { const n = esc(name); return renaming === id
    ? `<form class="mn-song" data-song="rename"><input name="song" maxlength="60" aria-label="새 이름" value="${n}">${iconBtn("ok", "저장")}${iconBtn("x", "취소", attrs("song-cancel", ""))}</form>`
    : `<div class="mn-song"><input class="is-locked" readonly tabindex="-1" aria-label="공연곡" value="${n}">${iconBtn("pen", `${name} 이름 변경`, attrs("song-rename", id))}${asking === id ? `<button ${attrs("song-delete", id)} class="mn-sure">삭제</button>` : iconBtn("bin", `${name} 삭제`, attrs("song-delete", id))}</div>`; }).join("")}
    <form class="mn-song" data-song="add"><input name="song" maxlength="60" aria-label="공연곡 추가" placeholder="공연곡 추가">${iconBtn("plus", "추가")}</form></div>
    <p class="mn-err" role="alert">${esc(songErr)}</p>`;
  function writeView(){
    const d = draft(), part = d.part, isSong = part === SONG, stateOf = k => (d.items[k] || base(k) || {}).st;
    const here = part ? keysOf(part).filter(k => k in d.items) : [], canSave = here.length && !(isSong && setting);
    const saveBtn = cls => `<button ${attrs("save", "")} class="mn-save ${cls}" aria-label="${esc(seen)} ${day(date)} 기록 저장"${busy ? " disabled" : ""}>저장</button>`;
    const details = !part ? "" : `<div class="mn-details${isSong ? " has-gear" : ""}">
      ${canSave ? saveBtn("is-top") : ""}${isSong ? iconBtn(setting ? "x" : "gear", setting ? "설정 닫기" : "공연곡 설정", attrs("song-set", "")) : ""}
      ${isSong && setting ? group(`${part} 세부 항목`, songPanel(), "")
        : group(`${part} 세부 항목`, keysOf(part).map(k => stateChip("detail", k, stateOf(k), k in d.items && !d.shut.includes(k))).join(""), "mn-grid")}</div>`;
    return [group("실수 발생 구간", PART.map(p => partBtn("part", p, stateOf, part === p)).join(""), "mn-grid") + details,
      canSave ? here.filter(k => !d.shut.includes(k)).map(card).join("") + `<div class="mn-savebar">${saveBtn("")}</div>` : ""];
  }

  /* ---------- 기록 보기 (단원 화면과 관리자 누적 기록이 함께 쓴다) ---------- */
  // 바로 전 기록(왼쪽)과 고른 날짜의 기록(오른쪽)을 나란히, 바뀐 것만 굵게
  function compare(name, dt, key){
    const o = savedOf(name, dt).items[key], was = lastOf(name, dt, key), diff = was ? changed(was.o, o) : [];
    const box = (d, q, now) => {
      const line = (k, text) => text ? `<p${now && diff.includes(k) ? ' class="is-new"' : ""}>${esc(text)}</p>` : "";
      return `<div class="${now ? "is-now" : "is-was"}"><div class="mn-when">${badge(q.st)}<small>${day(d)}</small></div>${line("type", typeText(q))}${line("lv", lvText(q))}${line("memo", q.memo.trim())}</div>`;
    };
    return `<div class="mn-cmp">${was ? box(was.date, was.o) : '<div class="is-was"><small>이전 기록 없음</small></div>'}${box(dt, o, true)}</div>`;
  }
  function peek(name){
    const list = daysOf(name); if (!list.length) return null;
    if (!savedOf(name, peekDate)) peekDate = list[0].date;
    const at = k => lastOf(name, peekDate, k, true), stateOf = k => (at(k) || { o: {} }).o.st, got = peekKey && at(peekKey), freq = {};
    list.filter(d => d.date <= peekDate).forEach(d => Object.values(d.items).forEach(o => o.type.forEach(t => { freq[t] = (freq[t] || 0) + 1; })));
    const top = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 3);
    return {
      dates: `<select data-f="peek" aria-label="연습 일자">${list.map(d => `<option value="${d.date}"${d.date === peekDate ? " selected" : ""}>${day(d.date)}</option>`).join("")}</select>`,
      parts: PART.map(p => partBtn("peek-part", p, stateOf, peekPart === p)).join(""),
      details: peekPart ? group(`${peekPart} 세부 항목`, keysOf(peekPart).map(k => stateChip("peek-key", k, stateOf(k), peekKey === k, !stateOf(k))).join(""), "mn-grid") : "",
      title: got ? esc(nameOf(peekKey)) : "자주 나온 실수", side: got ? `<small>${peekPart}</small>` : "",
      body: got ? compare(name, got.date, peekKey)
        : top.length ? `<div class="mn-g">${top.map(([t, n]) => `<div class="mn-bar"><span>${t}</span><i style="width:${n / top[0][1] * 100}%"></i><b>${n}번</b></div>`).join("")}</div>` : "",
    };
  }

  /* ---------- 한눈에 보기 ---------- */
  const tableHead = (title, t) => head(title, `<button ${attrs("unfold", "*", `data-t="${t}"`)} class="mn-text">${unfolded[t].length === PART.length ? "모두 접기" : "모두 펼치기"}</button>`);
  const partTh = (part, t) => { const open = unfolded[t].includes(part); return `<th scope="row"><button ${attrs("unfold", part, `data-t="${t}"`)} class="mn-unfold" aria-expanded="${open}">${svg(`<path stroke-width="2.5" d="${open ? "M6 9l6 6 6-6" : "M9 6l6 6-6 6"}"/>`, 16)}${part}</button></th>`; };
  const allTh = '<th scope="row">전체</th>', subTh = k => `<th scope="row">${esc(nameOf(k))}</th>`, num = (html, cls = "") => `<td class="is-num ${cls}">${html}</td>`;
  const table = (cls, th, body) => `<div class="mn-tw ${cls}"><table class="mn-tb">${th.length ? `<thead><tr>${th.map((t, i) => `<th scope="col"${i ? ' class="is-num"' : ""}>${t}</th>`).join("")}</tr></thead>` : ""}<tbody>${body}</tbody></table></div>`;
  const END = "9999-12-31";
  // 전체 표 — 누르지 않아도 모든 세부 항목이 상태 색으로
  const mapBox = name => `<div class="mn-g">${head("전체 표")}${table("is-map", [], PART.map(p => `<tr><th scope="row">${p}</th><td><div class="mn-cells">${keysOf(p).map(k => {
    const o = (lastOf(name, END, k, true) || {}).o; return `<span class="${o ? "is-" + o.st : ""}" title="${o ? LABEL[o.st] : "기록 없음"}">${esc(nameOf(k))}</span>`; }).join("")}</div></td></tr>`).join(""))}
    <div class="mn-key">${STATES.map(v => `<span><i class="is-${v}"></i>${LABEL[v]}</span>`).join("")}<span><i></i>기록 없음</span></div></div>`;
  // 상태 정리 — 구간마다 필요·진행·완료 개수
  function nowBox(name){
    const row = (th, keys, cls) => { const l = itemsAt(name, END, keys); return `<tr class="${cls}">${th}${STATES.map(v => num(`<b class="mn-cn ${count(l, v) ? "is-" + v : ""}">${count(l, v)}</b>`)).join("")}</tr>`; };
    const sub = k => { const o = (lastOf(name, END, k, true) || {}).o; return `<tr class="is-sub">${subTh(k)}${STATES.map(v => num(o && o.st === v ? badge(v, SHORT[v]) : "")).join("")}</tr>`; };
    return `<div class="mn-g">${tableHead("상태 정리", "now")}${table("", ["구간", ...STATES.map(v => SHORT[v])],
      row(allTh, allKeys(), "is-all") + PART.map(p => row(partTh(p, "now"), keysOf(p), "is-part") + (unfolded.now.includes(p) ? keysOf(p).map(sub).join("") : "")).join(""))}</div>`;
  }
  // 변화 — 날짜마다의 상태. 구간은 완료 개수가, 세부 항목은 상태가 첫 기록보다 어떻게 됐는지
  function flowBox(name){
    const dates = daysOf(name).map(d => d.date).reverse();
    const move = (n, text) => num(text, n > 0 ? "is-good" : n < 0 ? "is-bad" : "");
    const mix = l => `<i class="mn-mix">${STATES.map(v => count(l, v) ? `<u class="is-${v}" style="flex:${count(l, v)}"></u>` : "").join("")}</i>`;
    const row = (th, keys, cls) => {
      const ls = dates.map(d => itemsAt(name, d, keys)), w = ls.filter(l => l.length), n = w.length > 1 ? count(w.at(-1), "done") - count(w[0], "done") : null;
      return `<tr class="${cls}">${th}${ls.map(l => num(l.length ? mix(l) : "–")).join("")}${n === null ? move(0, "–") : move(n, n ? `완료 ${n > 0 ? "+" : "−"}${Math.abs(n)}` : "같음")}</tr>`;
    };
    const sub = k => {
      const os = dates.map(d => (lastOf(name, d, k, true) || {}).o), w = os.filter(Boolean), n = w.length > 1 ? STATES.indexOf(w.at(-1).st) - STATES.indexOf(w[0].st) : null;
      return `<tr class="is-sub">${subTh(k)}${os.map(o => num(o ? badge(o.st, SHORT[o.st]) : "–")).join("")}${n === null ? move(0, "–") : move(n, n > 0 ? "좋아짐" : n < 0 ? "나빠짐" : "같음")}</tr>`;
    };
    return `<div class="mn-g">${tableHead("변화", "flow")}${table("is-flow", ["구간", ...dates.map(d => `${+d.slice(5, 7)}/${+d.slice(8)}`), "변화"],
      row(allTh, allKeys(), "is-all") + PART.map(p => row(partTh(p, "flow"), keysOf(p), "is-part") + (unfolded.flow.includes(p) ? keysOf(p).map(sub).join("") : "")).join(""))}</div>`;
  }

  /* ---------- 화면 ---------- */
  const NONE = "아직 기록이 없어요.", WAIT = "불러오는 중…";
  function adminHTML(){
    const ready = seen && notes[seen], w = ready && tab === "log" ? peek(seen) : null;
    const field = (label, html) => `<label class="mn-g"><span class="mn-lb">${label}</span>${html}</label>`;
    const top = `${switcher("tab", [["write", "오답노트 작성"], ["log", "누적 기록"], ["table", "한눈에 보기"]], tab)}
      <div class="mn-pick">${field("단원 선택", `<select data-f="who"><option value="">선택하세요</option>${users.map(u => `<option${u === seen ? " selected" : ""}>${esc(u)}</option>`).join("")}</select>`)}
      ${tab === "write" ? field("연습 일자", `<input type="date" data-f="date" value="${date}">`) : w ? field("연습 일자", w.dates) : ""}</div>`;
    let left = "", right = "";
    if (error) right = empty(error);
    else if (seen && !ready) right = empty(WAIT);
    else if (ready && tab === "write") [left, right] = writeView();
    else if (w){ left = group("실수 발생 구간", w.parts, "mn-grid") + w.details; right = head(w.title, w.side) + w.body; }
    else if (ready) right = daysOf(seen).length ? mapBox(seen) + nowBox(seen) + flowBox(seen) : empty(NONE);
    return tab === "table" ? `<div class="mn-solo"><div class="mn-top">${top}</div>${right}</div>` : `<div class="mn-desk"><div class="mn-left">${top}${left}</div><div class="mn-right">${right}</div></div>`;
  }
  function memberHTML(){
    const name = myName(), w = peek(name);
    if (!w) return `<div class="mn-spread"><div class="mn-page">${head("오답노트", "", "h2")}${empty(error || (notes[name] ? NONE : WAIT))}</div></div>`;
    const top = head("오답노트", switcher("mtab", [["note", "내 기록"], ["table", "한눈에 보기"]], mtab), "h2");
    const pages = mtab === "table" ? [top + mapBox(name), nowBox(name) + flowBox(name)]
      : [`${top}<div class="mn-g" role="group" aria-label="실수 발생 구간"><div class="mn-row"><span class="mn-lb">실수 발생 구간</span>${w.dates}</div><div class="mn-grid">${w.parts}</div></div>${w.details}`, head(w.title, w.side, "h2") + w.body];
    return `<div class="mn-spread">${pages.map(p => `<div class="mn-page">${p}</div>`).join("")}</div>`;
  }
  const SCROLLS = ".mn-left, .mn-right, .mn-page";
  function paint(host, html, key){
    const same = host.dataset.key === key, at = same ? [...host.querySelectorAll(SCROLLS)].map(e => e.scrollTop) : [];
    const outer = $("bk-reader-scroll"), y = outer.scrollTop;
    host.innerHTML = html; host.dataset.key = key;
    host.querySelectorAll(SCROLLS).forEach((e, i) => { e.scrollTop = at[i] || 0; });
    outer.scrollTop = same ? y : 0;
    host.querySelectorAll(".is-flow").forEach(e => { e.scrollLeft = e.scrollWidth; }); // 최근 날짜부터 보이게
  }
  function draw(){
    if (!$("admin-mistakes").hidden) paint($("admin-mistakes"), adminHTML(), `${tab}/${seen}`);
    if (!$("view-mistake").hidden) paint($("view-mistake"), memberHTML(), mtab);
  }
  // 오답 책갈피의 숫자 (책갈피는 기록이 없어도 늘 보인다). 숫자 = 지금 교정 필요인 항목
  function renderTab(){
    const name = myName(), need = count(itemsAt(name, END, allKeys()), "need");
    $("bk-badge-mistake").textContent = need; $("bk-badge-mistake").hidden = !need;
  }

  /* ---------- 누르기 ---------- */
  const actions = {
    tab(x){ if (x !== tab) leave(() => { tab = x; setting = false; renaming = ""; }); },
    // 구간을 접거나 옮길 때 — 바꾼 내용이 있을 때만 묻고, 보기만 했으면 선택을 풀고 넘어간다
    part(x){
      const now = draft().part;
      leave(() => {
        const d = draft();
        Object.keys(d.items).forEach(k => { if (now && k.startsWith(now + "|")) delete d.items[k]; });
        tidy(); d.part = x === now ? "" : x; setting = false; renaming = songErr = asking = "";
      }, !!now && dirty(now + "|"), () => {});
    },
    detail(key){
      const d = draft();
      if (key in d.items){
        if (d.shut.includes(key)) d.shut = flip(d.shut, key);
        else if (touched(key)) d.shut.push(key); // 바꾼 내용이 있으면 닫아도 버리지 않는다 (저장 단추가 계속 나온다)
        else { delete d.items[key]; tidy(); }
        draw();
      } else if (key.startsWith(SONG + "|") && dirty(SONG + "|")) leave(() => { draft().part = SONG; addItem(key); }, true, () => {});
      else { addItem(key); draw(); }
      // 새로 켠 항목의 카드로 — 넓은 화면은 오른쪽 칸만 움직인다
      const box = $("admin-mistakes").querySelector(".mn-right"), top = box && [...box.querySelectorAll("[data-a=fold]")].find(b => b.dataset.x === key);
      if (top && box.scrollHeight > box.clientHeight) box.scrollTop += top.parentNode.getBoundingClientRect().top - box.getBoundingClientRect().top;
    },
    fold(key){ const d = draft(); d.fold = flip(d.fold, key); draw(); },
    type(x, key){ const o = draft().items[key]; o.type = flip(o.type, x); if (o.st === "done" && !mistakeCanDone(o)) o.st = "need"; draw(); },
    lv(x, key){ const o = draft().items[key]; o.lv = x; if (o.st === "done" && !mistakeCanDone(o)) o.st = "need"; draw(); },
    st(x, key){ draft().items[key].st = x; draw(); },
    async save(){ if (await save()){ tab = "log"; draw(); } },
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
    mtab(x){ mtab = x; draw(); },
    "peek-part"(x){ peekPart = peekPart === x ? "" : x; peekKey = ""; draw(); },
    "peek-key"(x){ peekKey = peekKey === x ? "" : x; draw(); },
    unfold(x, _, t){ unfolded[t] = x !== "*" ? flip(unfolded[t], x) : unfolded[t].length === PART.length ? [] : [...PART]; draw(); },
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
    if (f === "peek"){ peekDate = v; draw(); }
    else if (f === "who") leave(() => { seen = v; peekDate = peekPart = peekKey = ""; setting = false; renaming = songErr = asking = ""; if (v) loadPerson(v); });
    else if (f === "date" && v) leave(() => { date = v; });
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
    draw();
    const host = $("admin-mistakes"), input = host.querySelector(`[data-song=${kind}] input`);
    // 이름을 고치고 나면 추가 칸이 아니라 고친 곡의 연필로 돌아간다
    if (kind === "rename" && ok){ const pen = [...host.querySelectorAll("[data-a=song-rename]")].find(b => b.dataset.x === id); if (pen) pen.focus({ preventScroll: true }); return; }
    if (input){ if (!ok) input.value = name; input.focus({ preventScroll: true }); }
  }
  ["admin-mistakes", "view-mistake"].forEach(id => { $(id).addEventListener("click", onClick); $(id).addEventListener("change", onChange); });
  $("admin-mistakes").addEventListener("submit", onSubmit);
  $("admin-mistakes").addEventListener("input", e => { const k = e.target.dataset.memo; if (k !== undefined) draft().items[k].memo = e.target.value; });

  return {
    openAdmin,
    open(){ draw(); refresh(true); },  // 오답 책갈피를 열 때
    refresh,
    reset(){ clear(); renderTab(); $("admin-mistakes").innerHTML = $("view-mistake").innerHTML = ""; },
  };
})();
