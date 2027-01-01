/* ===========================================================
   백엔드 연동 (Netlify Functions → /api/*)
   로그인 세션은 JWT 토큰을 localStorage에 저장해 유지한다.
   (그 외 데이터는 전부 서버에서 매번 새로 조회 — 클라이언트에 진행상황을 저장하지 않음)
   =========================================================== */
const AUTH = {
  get token(){ return localStorage.getItem("pilsa_token") || ""; },
  set token(v){ v ? localStorage.setItem("pilsa_token", v) : localStorage.removeItem("pilsa_token"); },
  get user(){
    try { return JSON.parse(localStorage.getItem("pilsa_user") || "null"); }
    catch { return null; }
  },
  set user(v){ v ? localStorage.setItem("pilsa_user", JSON.stringify(v)) : localStorage.removeItem("pilsa_user"); },
};

function getCurrentUser(){ return AUTH.user; }
const can = (...perms) => hasPerm(getCurrentUser(), ...perms); // 내가 할 수 있는 관리 일 (data.js PERMS). 막는 것은 서버가 한다

// 같은 GET을 동시에 여러 곳에서 부르면(첫 화면에서 /memorize 등) 서버에는 한 번만 보낸다 — 시트 읽기 한도를 아끼려고.
// 받은 값은 부른 곳마다 따로 복사해 준다 (한 곳에서 고쳐도 다른 곳 값은 그대로)
const apiInflight = new Map();
function api(path, opts = {}){
  if ((opts.method || "GET") !== "GET") return apiCall(path, opts);
  const key = path + "|" + (AUTH.token || "");
  let p = apiInflight.get(key);
  if (!p){
    p = apiCall(path, opts).finally(() => apiInflight.delete(key));
    apiInflight.set(key, p);
  }
  return p.then(d => (typeof structuredClone === "function" ? structuredClone(d) : JSON.parse(JSON.stringify(d))));
}
async function apiCall(path, { method = "GET", body } = {}){
  const headers = { "Content-Type": "application/json" };
  if (AUTH.token) headers.Authorization = `Bearer ${AUTH.token}`;

  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error("서버에 연결할 수 없어요. 네트워크 상태를 확인해주세요.");
  }

  let data = {};
  try { data = await res.json(); } catch { /* 응답 본문이 없을 수 있음 */ }

  if (res.status === 401){
    logout();
    throw new Error(data.error || "세션이 만료됐어요. 다시 로그인해주세요.");
  }
  // 구글 시트 사용량 한도(1분당 읽기·쓰기 횟수)에 걸리면 영어 오류가 그대로 오므로 알아보기 쉬운 말로 바꾼다
  if (!res.ok && /quota|rate limit|too many requests/i.test(data.error || "")) throw new Error("잠깐 사용하는 사람이 많아요. 1분쯤 뒤에 다시 해 주세요.");
  if (!res.ok) throw new Error(data.error || "요청 처리 중 오류가 발생했어요.");
  if (data.pilsaOverrides) setPilsaOverrides(data.pilsaOverrides);
  if (data.memoOverrides) setMemoOverrides(data.memoOverrides);
  if (data.memoTitles) memoTitles = normalizeMemoTitles(data.memoTitles);
  if (data.me) updateMyPerms(data.me);
  return data;
}

function logout(){
  AUTH.token = null;
  AUTH.user = null;
  // 같은 기기에서 다른 사람이 이어서 로그인해도 앞사람 것이 보이지 않게
  bibleData = null; homeData = null; memoData = null; stopLive(); adminOpened = false;
  Marker.reset(); Mistake.reset(); resetPerms();
  showView("view-auth");
}

let memoTitles = {};         // 계시록 장 제목 { [장]: [{ from, to, text }] } — 제목마다 절 범위. 관리자가 넣는다 (서버 응답에 함께 온다)
function memoTitlesOf(chapter){ return memoTitles[chapter] || []; }
let openAssignment = null;   // 지금 펼쳐진 필사 장 { book, chapter, verses, done }

/* ---------- 화면 전환 ---------- */
const views = ["view-auth", "view-home", "view-bible", "view-memo", "view-board", "view-mistake", "view-gacha", "view-admin"];
// 로그인은 닫힌 성경책 표지 위에서 — 로그인 카드를 표지 앞면으로 옮겨 둔다
document.querySelector("#bk-cover .bk__front").appendChild(document.querySelector("#view-auth .auth-card"));
function showView(id){
  MemoAudio.stopAll(); // 다른 화면으로 가면 듣던 음성은 멈춘다
  if (id === "view-auth" && typeof designPreview !== "undefined" && designPreview) setDesignPreview(null); // 로그아웃하면 미리 보기도 끝
  // 뽑기 화면에 새로 들어올 때는 setGachaViewActive가 남은 기회를 직접 확인한다 (아래에서 한 번 더 부르지 않게)
  const enteringGacha = id === "view-gacha" && document.getElementById("view-gacha").hidden;
  // 필사·암기는 홈 성경책 안(크게 펼친 한 쪽)에서 한다 — 홈 화면은 그대로 두고 책만 "읽는 중"으로
  // 필사·암기·뽑기·관리자는 모두 성경책 안에서 — 홈(책)은 그대로 두고 책을 "읽는 중"으로
  const inBook = id === "view-bible" || id === "view-memo" || id === "view-board" || id === "view-mistake" || id === "view-gacha" || id === "view-admin";
  // 책이 덮여 있으면 펼쳐서 그 안에서 연다 (돌아올 때 다시 덮는다)
  let openedNow = false;
  if (inBook && !homeSec && document.getElementById("view-auth").hidden){ bookOpenedFor = true; openedNow = true; openHomeSection(homeBookBySec.nt ? "nt" : "ot"); }
  // 책장 넘기기 — 바꾸기 전 두 쪽 모습을 떠 둔다 (바꾼 뒤 넘기는 한 장의 앞·뒷면으로 쓴다)
  const wasReadingBefore = document.getElementById("bk").classList.contains("is-reading");
  // 방금 덮인 책을 펼쳤으면(이 함수 안이든, 계시록 책갈피처럼 바로 앞에서든) 표지가 넘어가는 중이다
  const opening = openedNow || performance.now() - bkOpenedAt < 900;
  const turnSnap = (inBook || (wasReadingBefore && id === "view-home")) && !turnPending && !opening ? captureView() : null; // 표지가 넘어가는 중이면 책장은 넘기지 않는다
  const onCover = id === "view-auth"; // 로그인 = 덮인 책 표지
  if (onCover){ if (homeSec) closeHomeBook(); }
  const boardWasHidden = document.getElementById("view-board").hidden;
  views.forEach(v => document.getElementById(v).hidden = !(v === id || ((inBook || onCover) && v === "view-home")));
  // 나눔을 열면 바로(책장을 넘길 모습을 뜨기 전에) 맨 아래 최신 글로 — 늦게 내리면 넘기는 종이와 밑의 쪽이 서로 다른 글을 보여 깨져 보였다
  document.getElementById("bk").classList.toggle("bk--auth", onCover);
  const bkEl = document.getElementById("bk");
  // 필사·암기는 펼친 책의 오른쪽 쪽에서 — 암기 첫 화면은 그 쪽 자리 그대로,
  // 장·테스트·필사는 책이 왼쪽으로 밀리며 오른쪽 쪽이 커진다 (돌아갈 때는 거꾸로)
  const wasReading = bkEl.classList.contains("is-reading");
  if (inBook && !wasReading) enterReader(!!turnSnap); // 책장을 넘기면 폰의 커지는 움직임은 하지 않는다
  else if (!inBook && wasReading) leaveReader();
  // (책이 읽는 모양이 된 뒤에 — 그 전엔 목록 높이가 0이라 내려가지 않는다)
  if (id === "view-board" && boardWasHidden){ boardStick = true; const l = document.getElementById("board-list"); l.scrollTop = l.scrollHeight; }
  // 덮인 책을 지금 펼쳤으면 — 표지가 다 넘어가 두 쪽이 자리 잡은 뒤에 그 위에 내용을 놓는다.
  // 폰은 읽는 중이면 책장(표지)을 숨기고 한 쪽만 보이므로 기다릴 것이 없다 — 기다리면 그동안 책장도 읽는 쪽도 숨어 책이 통째로 사라져 보였다
  if (opening && inBook && isPhoneBook()) phoneOpenOver(bkEl);
  else if (opening && inBook){
    bkEl.classList.add("is-reader-wait");
    closeGhosts.forEach(g => g.remove()); closeGhosts = [];
    const body = document.getElementById("bk-body");
    let placed = false, ghosts = [];
    // 펼치는 동안에도 열 화면이 책장 위에 바로 보이게 — 지금 모습을 본떠 책장 안에 붙여 둔다
    // (책장과 함께 움직이고, 넘어가는 표지 밑에 깔린다). 한 쪽 화면(계시록 첫 화면 등)은 오른쪽 책장에,
    // 두 쪽을 합친 화면(뽑기·관리자 등)은 왼쪽 반을 넘어가는 표지 안쪽(목차 쪽)에, 오른쪽 반을 오른쪽 책장에
    if (!isPhoneBook()) queueMicrotask(() => {
      if (placed) return;
      const rp = elOf("bk-reader-page");
      ghosts = readerGhosts(readerWide()); attachGhosts(ghosts);
      // 뽑기 기계의 공처럼 움직이는 그림은 펼치는 동안에도 계속 옮겨 그린다
      const sync = () => {
        if (placed) return;
        const src = [...rp.querySelectorAll("canvas")];
        ghosts.forEach(g => { const dst = [...g.querySelectorAll("canvas")]; src.forEach((sc, i) => {
          const d = dst[i]; if (!d || !sc.width || !sc.height) return;
          if (d.width !== sc.width) d.width = sc.width; if (d.height !== sc.height) d.height = sc.height;
          try { const c = d.getContext("2d"); c.clearRect(0, 0, d.width, d.height); c.drawImage(sc, 0, 0); } catch {}
        }); });
        requestAnimationFrame(sync);
      };
      requestAnimationFrame(sync);
      // 펼치는 동안 내용이 바뀌면(본문을 다 받아 왔을 때 등) 떠 둔 그림도 새로 뜬다 — 예전엔 "불러오는 중…"이 그대로 남았다
      let again = 0;
      const mo = new MutationObserver(() => {
        if (placed){ mo.disconnect(); return; }
        cancelAnimationFrame(again);
        again = requestAnimationFrame(() => {
          if (placed) return;
          ghosts.forEach(g => g.remove());
          ghosts = readerGhosts(readerWide()); attachGhosts(ghosts);
        });
      });
      mo.observe(rp, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden"] }); // (class는 뽑기 기계처럼 계속 바뀌는 것이 있어 뺀다)
      setTimeout(() => mo.disconnect(), 2500);
    });
    const place = () => {
      if (placed) return; placed = true;
      try { updateReader(); }
      finally { bkEl.classList.remove("is-reader-wait"); ghosts.forEach(g => g.remove()); ghosts = []; }
      // 안전장치 — 펼치는 동안 붙였던 본뜬 쪽이 어쩌다 남으면(빨리 연달아 누른 경우 등) 실제 쪽을 가려 반쪽이 깨져 보였다
      setTimeout(() => { if (!bkEl.classList.contains("is-reader-wait")) document.querySelectorAll(".bk__open-ghost").forEach(g => g.remove()); }, 400);
    };
    // 다 펼쳐진 순간 자리를 다시 잡는다 — 화면이 느려 1.6초 안전장치가 먼저 놓았더라도 마지막 크기에 맞춘다
    const onEnd = e => { if (e.target !== body || e.propertyName !== "width") return; body.removeEventListener("transitionend", onEnd); if (placed) updateReader(); else place(); };
    body.addEventListener("transitionend", onEnd);
    // 끝 알림이 안 와도 펼친 지 1.6초 뒤엔 놓는다 (화면이 느려 넘김이 늦게 시작해도 다 펼쳐진 뒤에)
    setTimeout(place, Math.max(0, 1600 - (performance.now() - bkOpenedAt)));
  }
  document.body.classList.toggle("is-home", id === "view-home" || inBook || onCover);
  // 책갈피 표시 — 뽑기·오답은 제 책갈피(data-bk-go), 관리자는 설정 책갈피
  if (id === "view-gacha" || id === "view-mistake" || id === "view-admin")
    document.querySelectorAll(".bk__tab").forEach(t => t.classList.toggle("is-on", id === "view-admin" ? t.dataset.bkSec === "settings" : `view-${t.dataset.bkGo}` === id));
  else if (homeSec) document.querySelectorAll(".bk__tab").forEach(t => t.classList.toggle("is-on", t.dataset.bkSec === homeSec)); // 홈(성경책)은 화면을 꽉 채운다
  window.scrollTo({ top: 0 });
  if (inBook) document.getElementById("bk-reader-scroll").scrollTop = 0; // 책 안 화면이 바뀌면 맨 위부터
  if (id === "view-home") renderHome();
  viewSwitching = true; // 화면을 그리는 동안 암기 쪽에서 따로 넘기지 않게 (넘김은 아래에서 한 번)
  try {
    if (id === "view-bible") renderBible();
    if (id === "view-memo") renderMemo();
  } finally { viewSwitching = false; }
  if (id === "view-admin"){ applyPerms(); renderAdmin(); openFirstAdminTab(); }
  if (id === "view-mistake") Mistake.open(); else Mistake.refresh(); // mistake.js — 오답 책갈피와 숫자
  if (inBook) updateReader();
  // 들어갈 때는 앞으로, 책(장 목록)으로 돌아갈 때는 뒤로 넘긴다
  if (turnSnap) scheduleTurn(turnSnap, turnDirOverride ?? !inBook); // 책갈피를 눌렀으면 책갈피 순서대로
  // gacha.js — 뽑기 화면에 들어오면 기계를 돌리고, 나가면 멈춘다
  if (typeof setGachaViewActive === "function") setGachaViewActive(id === "view-gacha");
  // gacha.js — 화면을 옮길 때마다 남은 뽑기 기회를 다시 확인 (첫 화면은 gacha.js가 읽힌 뒤 직접 확인)
  if (typeof refreshGachaChip === "function" && !enteringGacha) refreshGachaChip();
}

// 크게 펼친 쪽(bk-reader)을 오른쪽 쪽(bk-page) 자리에서 가운데 제자리로 — 화면 위치를 재서 움직인다
let readerLeaving = false, turnToken = 0, turnPending = false, viewSwitching = false;
let bookOpenedFor = false;
let bkOpenedAt = -1e9; // 덮인 책을 마지막으로 펼친 때 (performance.now)
let turnDirOverride = null; // 책갈피를 눌러 넘길 때의 방향 (true = 거꾸로). 그 한 번만 쓰고 지운다 // 덮인 책을 뽑기·관리자 때문에 펼쳤는지 — 홈으로 돌아가면 다시 덮는다
const elOf = id => document.getElementById(id);
// 두 쪽을 합쳐 펼칠지 — 필사, 그리고 암기(첫 화면 장 목록·절·테스트·결과). 암기 장 안(절 목록)만 오른쪽 쪽에 — 왼쪽 쪽엔 그 장 퍼즐
function readerWide(){ return !elOf("view-bible").hidden || !elOf("view-board").hidden || !elOf("view-mistake").hidden || !elOf("view-gacha").hidden || !elOf("view-admin").hidden || (!elOf("view-memo").hidden && elOf("memo-chapter").hidden); }
function offsetIn(el, anc){ let x = 0, y = 0; while (el && el !== anc){ x += el.offsetLeft; y += el.offsetTop; el = el.offsetParent; } return { x, y }; }
// 읽는 쪽 자리 잡기 (넓은 화면). wide = 책을 왼쪽으로 밀고 오른쪽 쪽을 키운다, 아니면 오른쪽 쪽 자리 그대로
function placeReader(wide){
  const bk = elOf("bk"), body = elOf("bk-body"), tabs = elOf("bk-tabs"), reader = elOf("bk-reader"), page = elOf("bk-page");
  if (isPhoneBook()){ body.style.transform = tabs.style.transform = ""; reader.removeAttribute("style"); bk.classList.remove("is-wide"); elOf("bk-reader-page").classList.remove("is-wide-page");
    bk.style.setProperty("--rd-w", bk.clientWidth - parseFloat(getComputedStyle(bk).paddingLeft) * 2 + "px"); return; } // 스크롤바가 있든 없든 내용 폭이 같게 (style.css 제목 줄)
  const p = offsetIn(page, bk), pw = page.offsetWidth, ph = page.offsetHeight;
  // wide = 왼쪽·오른쪽 두 쪽을 합친 한 장 (책 크기 그대로, 가운데 책등 그늘만 남는다)
  bk.classList.toggle("is-wide", wide);
  // 읽는 쪽 자체에도 표시 — 넘기는 종이에 본뜬 조각(복사본)은 책이 이미 한 쪽으로 바뀐 뒤에도 두 쪽 모양 그대로 보이게
  elOf("bk-reader-page").classList.toggle("is-wide-page", wide);
  body.style.transform = tabs.style.transform = "";
  Object.assign(reader.style, { left: p.x - (wide ? pw : 0) + "px", top: p.y + "px", width: pw * (wide ? 2 : 1) + "px" });
  bk.style.setProperty("--rd-h", ph + "px"); // 책(위쪽)에 두어 넘기는 종이에 본뜬 내용도 같은 높이 기준을 쓰게
}
// 넓은 화면 뽑기 두 쪽의 제목 줄을 다른 쪽(목차 쪽) 제목과 같은 높이에 — 읽기 쪽 위 여백은 화면 높이를,
// 목차 쪽 여백은 너비를 따라가서 CSS만으로는 맞지 않는다. 목차 쪽 글 시작선과의 차이를 재서 --gc-head-fix로 준다
function alignGachaHead(){
  const spread = document.querySelector("#bk-reader-page #view-gacha .gacha-spread");
  const head = spread && spread.querySelector(".gacha-spread__head");
  const back = document.querySelector(".bk__back");
  if (!head || !back || !head.offsetHeight || getComputedStyle(head).display === "none") return;
  const cur = parseFloat(spread.style.getPropertyValue("--gc-head-fix")) || 0;
  const want = back.getBoundingClientRect().top + parseFloat(getComputedStyle(back).paddingTop);
  const fix = cur + want - head.getBoundingClientRect().top;
  if (Math.abs(fix - cur) > .5) spread.style.setProperty("--gc-head-fix", fix.toFixed(1) + "px");
}
{ const v = document.getElementById("view-gacha");
  if (v) new ResizeObserver(() => requestAnimationFrame(alignGachaHead)).observe(v);
  window.addEventListener("resize", () => requestAnimationFrame(alignGachaHead)); }
// 책이 다 펼쳐지기 전에 자리를 잡았으면 옆으로 치우친 채 굳는다 — 책 폭이 바뀌는 대로 다시 맞춘다
if (window.ResizeObserver) new ResizeObserver(() => { const bk = elOf("bk"); if (bk.classList.contains("is-reading") && !isPhoneBook()) placeReader(bk.classList.contains("is-wide")); }).observe(elOf("bk-body"));
function updateReader(){ if (elOf("bk").classList.contains("is-reading")) placeReader(readerWide()); requestAnimationFrame(alignGachaHead); }

/* 책장 넘기기 — 실제 책처럼 한 장이 책등을 축으로 넘어간다.
   앞으로: 앞면 = 지금 오른쪽 쪽, 뒷면 = 새 왼쪽 쪽. 넘기는 동안 왼쪽엔 지금 왼쪽 쪽이 그대로 깔려 있다.
   뒤로:   뒷면 = 지금 왼쪽 쪽, 앞면 = 새 오른쪽 쪽. 넘기는 동안 오른쪽엔 지금 오른쪽 쪽이 그대로 깔려 있다.
   새 화면은 처음부터 마지막 배치로 그려 두고 그 위를 덮었다 걷는 것이라, 다 넘긴 뒤 배치가 바뀌거나 튀지 않는다 */
// 폰(한 쪽만 보일 때)도 넘긴다 — 앞으로 = 지금 쪽이 왼쪽으로 넘어가며 새 쪽이 드러나고,
// 뒤로 = 새 쪽이 왼쪽에서 넘어와 지금 쪽을 덮는다 (runPhoneTurn)
function canTurn(){
  return elOf("bk").classList.contains("is-open") && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
// 폰에서 지금 보이는 한 쪽 — 필사·암기 중이면 크게 펼친 쪽, 아니면 책장(목차·장)
function phonePageEl(){ return elOf("bk").classList.contains("is-reading") ? elOf("bk-reader-page") : elOf("bk-page"); }
function capturePhone(){
  const el = phonePageEl(); if (!el.offsetWidth) return null;
  const r = el.getBoundingClientRect(), b = elOf("bk").getBoundingClientRect();
  const part = pagePart(el, 0);
  // 목차/장 중 어느 칸이 보이는지는 책의 상태(.is-step-ch)로 정해지므로, 본뜬 쪽에는 지금 모습을 못 박는다
  const src = el.querySelectorAll(".bk__pane"), dst = part.querySelectorAll(".bk__pane");
  src.forEach((s, i) => dst[i] && dst[i].style.setProperty("display", getComputedStyle(s).display, "important"));
  part._rect = { x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height };
  return { phone: part };
}
function runPhoneTurn(before, reverse){
  const after = captureView();
  const leafPart = reverse ? after && after.phone : before.phone;
  if (!leafPart) return;
  const bk = elOf("bk");
  const place = (el, r) => { Object.assign(el.style, { left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px" }); bk.appendChild(el); };
  // 뒤로 넘길 때는 넘어오는 새 쪽 밑에 예전 쪽을 깔아 둔다 (앞으로 넘길 때는 밑에 실제 새 쪽이 있다)
  if (reverse){ before.phone.classList.add("bk__under"); place(before.phone, before.phone._rect); before.phone._applyScroll(); }
  const leaf = document.createElement("div"); leaf.className = "bk__leaf bk__leaf--phone"; leaf.setAttribute("aria-hidden", "true");
  leafPart.classList.add("bk__leaf-front"); leaf.appendChild(leafPart);
  const shade = document.createElement("i"); shade.className = "bk__leaf-shade"; leaf.appendChild(shade);
  place(leaf, leafPart._rect); leaf.style.transformOrigin = "0 50%"; leafPart._applyScroll();
  // 책등(왼쪽 끝)을 축으로 — 앞으로는 눕혀 있던 쪽이 일어서며 왼쪽으로 사라지고, 뒤로는 그 반대
  const frames = [{ transform: "perspective(4000px) rotateY(0deg)" }, { transform: "perspective(4000px) rotateY(-92deg)" }];
  const opt = { duration: 480, easing: reverse ? "cubic-bezier(.25,.6,.35,1)" : "cubic-bezier(.55,0,.75,.45)", fill: "forwards" };
  const anim = leaf.animate(reverse ? frames.slice().reverse() : frames, opt);
  shade.animate(reverse ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: 1 }], opt);
  const token = turnToken;
  let ended = false;
  const done = () => { if (ended) return; ended = true; if (token === turnToken) stopTurn(); };
  anim.finished.then(done, done); setTimeout(done, 600);
}
// 한 쪽 크기의 본뜬 조각 — el을 복사해 shift만큼 옮겨 담는다 (두 쪽짜리 화면은 왼쪽 반 / 오른쪽 반)
// 책 안 화면(읽는 쪽)의 지금 모습을 책장에 붙일 조각으로 본뜬다 — 표지를 펼치거나 덮는 동안 그 화면이 그대로 보이게.
// 두 쪽을 합친 화면은 왼쪽 반 → 왼쪽 쪽(표지 안쪽), 오른쪽 반 → 오른쪽 쪽, 한 쪽 화면은 오른쪽 쪽에만
function readerGhosts(wide){
  const rp = elOf("bk-reader-page"), pw = elOf("bk-page").offsetWidth;
  const make = (hostId, shift) => { const g = pagePart(rp, shift); g.classList.add("bk__open-ghost"); g._host = hostId; return g; };
  return wide ? [make("bk-toc", 0), make("bk-page", -pw)] : [make("bk-page", 0)];
}
let closeGhosts = []; // 책을 덮는 동안 붙여 둔 조각 — 다 덮이기 전에 다시 펼치면 바로 뗀다
function attachGhosts(gs){ gs.forEach(g => { elOf(g._host).appendChild(g); g._applyScroll(); }); }
function pagePart(el, shift){
  const box = document.createElement("div"); box.className = "bk__part";
  // id는 그대로 둔다 — id로 꾸민 모양(글자 크기·여백)이 빠지면 넘기는 동안 배치가 달라 보인다
  // (본뜬 조각은 원래 것보다 뒤에 붙어서 getElementById는 원래 것을 찾는다)
  const c = el.cloneNode(true);
  c.querySelectorAll("[name]").forEach(e => e.removeAttribute("name")); // 라디오 묶음이 원래 것과 섞이지 않게
  c.classList.add("bk__part-in"); c.hidden = false;
  // 책 상태(두 쪽 합침 등)에 따라 바뀌는 바탕·여백·글자 크기를 지금 값으로 못 박는다
  const cs = getComputedStyle(el);
  ["padding-top", "padding-right", "padding-bottom", "padding-left", "font-size", "color",
   "background-color", "background-image", "background-size", "background-position", "background-repeat",
   "border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius",
   "box-sizing", "display", "flex-direction", "gap"].forEach(k => c.style.setProperty(k, cs.getPropertyValue(k), "important"));
  // 소수점 크기까지 그대로 (반올림하면 1px 차이로 줄바꿈이 달라질 수 있다)
  const rect = el.getBoundingClientRect();
  ["width", "height"].forEach(k => c.style.setProperty(k, rect[k] + "px", "important"));
  c.style.setProperty("left", shift + "px", "important");
  // 스크롤되는 안쪽 칸도 — 여백·높이가 책의 "읽는 중" 상태(.is-reading)에 달려 있어, 뽑기·암기에서 설정·구약으로 갈 때
  // 넘어가는 종이의 양옆 여백이 사라져 내용이 갑자기 넓어졌다
  const sc = el.querySelector(":scope > .bk__reader-scroll"), scCopy = c.querySelector(":scope > .bk__reader-scroll");
  if (sc && scCopy){
    const ss = getComputedStyle(sc);
    ["padding-top", "padding-right", "padding-bottom", "padding-left", "overflow-x", "overflow-y", "scrollbar-gutter"].forEach(k => scCopy.style.setProperty(k, ss.getPropertyValue(k), "important"));
    scCopy.style.setProperty("box-sizing", "border-box", "important");
    scCopy.style.setProperty("flex", "none", "important");
    ["width", "height"].forEach(k => scCopy.style.setProperty(k, sc.getBoundingClientRect()[k] + "px", "important"));
  }
  // 입력한 글자·스크롤 위치도 그대로
  const src = [el, ...el.querySelectorAll("*")], dst = [c, ...c.querySelectorAll("*")];
  const scrolls = [];
  src.forEach((s, i) => {
    if ((s.tagName === "TEXTAREA" || s.tagName === "INPUT") && dst[i]) dst[i].value = s.value;
    // 캔버스(뽑기 기계의 공 등)는 복사하면 비므로 지금 그림을 옮겨 그린다
    if (s.tagName === "CANVAS" && dst[i] && s.width && s.height){
      try { dst[i].width = s.width; dst[i].height = s.height; dst[i].getContext("2d").drawImage(s, 0, 0); } catch {}
    }
    if (s.scrollTop && dst[i]) scrolls.push([dst[i], s.scrollTop]);
  });
  box._applyScroll = () => scrolls.forEach(([d, t]) => { d.scrollTop = t; });
  // 숨긴 화면(다른 view 등)은 어차피 안 보이므로 속을 비운다 — 넘기는 동안 꾸밈 계산할 양이 크게 준다.
  // 껍데기는 남긴다 — 숨긴 단추가 있느냐로 여백을 정하는 곳이 있어, 통째로 빼면 본뜬 쪽만 자리가 밀려 반쪽이 어긋나 보였다
  c.querySelectorAll("[hidden], .admin-fold:not(.is-open)").forEach(e => e.replaceChildren());
  box.appendChild(c);
  // 책 안 화면은 금빛 테두리가 따로 있으니 본뜬 조각에도 같은 자리에 그려 준다
  if (el.id === "bk-reader-page"){
    // 지금 테두리와 똑같은 자리·크기로 (테두리 여백은 CSS가 책장 크기 비율로 정한다)
    const live = document.querySelector("#bk-reader > .bk__reader-frame"), fr = live.getBoundingClientRect(), pr = el.getBoundingClientRect();
    const f = document.createElement("div"); f.className = "bk__reader-frame is-copy";
    if (getComputedStyle(live, "::after").content !== "none") f.classList.add("is-split"); // 두 쪽에 따로 그린 테두리(뽑기)
    Object.assign(f.style, { inset: "auto", left: shift + fr.left - pr.left + "px", top: fr.top - pr.top + "px", width: fr.width + "px", height: fr.height + "px" });
    box.appendChild(f);
  }
  return box;
}
// 지금 보이는 두 쪽 { left, right }
// side = "left" | "right" 이면 그 쪽만 본뜬다 (넘기는 도중 새 면만 다시 뜰 때 — 반대쪽까지 뜨면 두 배로 느리다)
function captureView(side){
  if (!canTurn()) return null;
  if (isPhoneBook()) return capturePhone();
  const bk = elOf("bk"), pw = elOf("bk-page").offsetWidth;
  if (!pw) return null;
  const reading = bk.classList.contains("is-reading"), wide = reading && bk.classList.contains("is-wide");
  const rp = elOf("bk-reader-page");
  const left = () => wide ? pagePart(rp, 0) : pagePart(elOf("bk-toc"), 0);
  const right = () => wide ? pagePart(rp, -pw) : pagePart(reading ? rp : elOf("bk-page"), 0);
  return { left: side === "right" ? null : left(), right: side === "left" ? null : right() };
}
// 넘기는 동안 바뀐 것이 화면에 보이는 것인지 — 숨긴 화면(뽑기 기회 새로 고침 등) 안의 변화로 다시 뜨면 넘김이 중간에 끊긴다
function visibleMutation(r){
  const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
  if (!el || !el.isConnected) return false;
  const from = r.attributeName === "hidden" ? el.parentElement : el; // 막 숨겨진 것도 보이던 것이 바뀐 것
  return !(from && from.closest("[hidden], .admin-fold:not(.is-open)"));
}
let turnObserver = null;
// 책장이 다 넘어갈 때까지 기다린다 — 넘기는 도중에 내용이 바뀌지 않게
async function turnSettled(){ while (elOf("bk").querySelector(".bk__leaf")) await new Promise(r => setTimeout(r, 30)); }
function stopTurn(){
  turnToken++;
  if (turnObserver){ turnObserver.disconnect(); turnObserver = null; }
  elOf("bk").querySelectorAll(".bk__leaf, .bk__under").forEach(l => l.remove());
}
// 바꾼 뒤(같은 차례의 일이 다 끝난 뒤) 넘긴다 — 한 번에 하나만
// 뒤로가기 책갈피를 눌렀을 때 — 그다음 넘김은 무조건 왼쪽 쪽이 오른쪽으로 넘어간다 (한 번 쓰면 지운다)
let backTurnUntil = 0;
function scheduleTurn(before, reverse){
  if (!before || turnPending) return;
  if (performance.now() < backTurnUntil){ reverse = true; backTurnUntil = 0; }
  turnPending = true;
  queueMicrotask(() => { turnPending = false; runTurn(before, reverse); });
}
function runTurn(before, reverse){
  stopTurn();
  if (before && before.phone){ runPhoneTurn(before, reverse); return; }
  const after = captureView(reverse ? "right" : "left"); // 새 화면은 넘기는 종이에 그릴 한 쪽만 있으면 된다
  if (!before || !after) return;
  const bk = elOf("bk"), page = elOf("bk-page"), p = offsetIn(page, bk), pw = page.offsetWidth, ph = page.offsetHeight;
  const put = (el, x) => { Object.assign(el.style, { left: x + "px", top: p.y + "px", width: pw + "px", height: ph + "px" }); bk.appendChild(el); };
  // 넘기는 동안 덮이지 않은 쪽에 남아 있을 예전 모습
  const under = reverse ? before.right : before.left;
  under.classList.add("bk__under"); put(under, reverse ? p.x : p.x - pw);
  // (책등 메움 띠는 뺐다 — 넘기는 동안 가운데에 띠가 보였다. 틈이 생겨도 그 밑엔 실제 종이가 깔려 있다)
  const leaf = document.createElement("div"); leaf.className = "bk__leaf"; leaf.setAttribute("aria-hidden", "true");
  const front = reverse ? after.right : before.right, back = reverse ? before.left : after.left;
  front.classList.add("bk__leaf-front"); back.classList.add("bk__leaf-back");
  leaf.append(front, back); put(leaf, p.x);
  // 넘기는 종이만 책등 너머로 OV px 더 넓게 — 소수점 위치·가장자리 흐림 때문에 생기는
  // 1~2px 틈으로 밑이 줄처럼 비치지 않게 (늘어난 자리에는 이어지는 같은 그림이 그려진다.
  // 남은 쪽은 늘리지 않는다 — 늘리면 반대쪽 새 화면 위로 삐져나와 오히려 줄이 생긴다)
  const OV = 2;
  const nudge = (part, dx) => part.querySelectorAll(":scope > *").forEach(ch => {
    const pr = ch.style.getPropertyPriority("left");
    ch.style.setProperty("left", (parseFloat(ch.style.left) || 0) + dx + "px", pr);
  });
  Object.assign(leaf.style, { left: p.x - OV + "px", width: pw + OV + "px", transformOrigin: OV + "px 50%" });
  nudge(front, OV); // 앞면은 그대로 보이므로 내용을 OV만큼 오른쪽으로 (뒷면은 뒤집혀 보여서 늘어난 몫이 책등 너머로 간다)
  [under, front, back].forEach(x => x._applyScroll());
  // 넘기는 동안 새 화면 내용이 바뀌면(불러오기가 끝나는 등) 새 쪽을 그린 면도 바로 다시 떠서 맞춘다
  let liveFace = reverse ? front : back, refreshing = false;
  turnObserver = new MutationObserver(records => {
    if (refreshing || !records.some(visibleMutation)) return;
    refreshing = true;
    queueMicrotask(() => {
      refreshing = false;
      if (!liveFace.isConnected) return;
      const v = captureView(reverse ? "right" : "left"); if (!v) return;
      const fresh = reverse ? v.right : v.left;
      fresh.className = liveFace.className;
      liveFace.replaceWith(fresh); fresh._applyScroll(); liveFace = fresh;
      fresh.animate(edgeHide, { duration: 720, easing: "cubic-bezier(.5,.05,.3,1)", delay: -(anim.currentTime || 0) }); // 새로 뜬 면도 옆으로 선 순간엔 투명하게
    });
  });
  ["bk-reader-page", "bk-page", "bk-toc"].forEach(id => turnObserver.observe(elOf(id), { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "hidden", "style", "disabled"] }));
  const shade = document.createElement("i"); shade.className = "bk__leaf-shade"; leaf.appendChild(shade);
  const token = turnToken;
  // 새 화면에 움직이는 그림(뽑기 기계의 공 등 캔버스)이 있으면 넘기는 동안에도 매 순간 옮겨 그린다 —
  // 처음 본뜬 한 장면에 멈춰 있으면, 반은 넘기는 종이(멈춘 그림)·반은 실제 화면(움직이는 그림)이라 이음매가 어긋나 보인다
  const syncCanvas = () => {
    if (token !== turnToken) return;
    const src = elOf("bk").classList.contains("is-reading") ? [...elOf("bk-reader-page").querySelectorAll("canvas")] : [];
    if (src.length && liveFace.isConnected){
      const dst = [...liveFace.querySelectorAll("canvas")];
      src.forEach((sc, i) => {
        const d = dst[i]; if (!d || !sc.width || !sc.height) return;
        if (d.width !== sc.width) d.width = sc.width;
        if (d.height !== sc.height) d.height = sc.height;
        try { const g = d.getContext("2d"); g.clearRect(0, 0, d.width, d.height); g.drawImage(sc, 0, 0); } catch {}
      });
    }
    requestAnimationFrame(syncCanvas);
  };
  requestAnimationFrame(syncCanvas);
  // perspective()를 transform 안에 — 원근의 중심이 책등(회전축)이라 넘기는 내내 종이 가장자리가 책등에 붙은 채로 들려 올라간다.
  // 원근은 멀게(12000px) — 가까우면 세워진 종이가 책 위아래로 크게 튀어나와 흰 판이 번쩍 보였다 사라진다
  const frames = [{ transform: "perspective(12000px) rotateY(0deg)" }, { transform: "perspective(12000px) rotateY(-180deg)" }];
  const anim = leaf.animate(reverse ? frames.reverse() : frames, { duration: 720, easing: "cubic-bezier(.5,.05,.3,1)", fill: "forwards" });
  // 종이가 옆으로 선 순간(80°~100°)에는 종이 옆면이 가운데 흰 줄로 보이므로 잠깐 투명하게 — 앞·뒷면에 따로 준다
  // (넘기는 종이 자체에 opacity를 주면 3D가 납작해져 뒷면이 안 보인다)
  const edgeHide = [{ opacity: 1 }, { opacity: 1, offset: .44 }, { opacity: 0, offset: .5 }, { opacity: 1, offset: .56 }, { opacity: 1 }];
  [front, back].forEach(f => f.animate(edgeHide, { duration: 720, easing: "cubic-bezier(.5,.05,.3,1)" }));
  // 넘어가는 동안 종이에 드리우는 그늘 (세워질수록 진하게)
  shade.animate([{ opacity: 0 }, { opacity: 1, offset: .42 }, { opacity: 0, offset: .5 }, { opacity: 1, offset: .58 }, { opacity: 0 }], { duration: 720, easing: "cubic-bezier(.5,.05,.3,1)" });
  let ended = false;
  const done = () => { if (ended) return; ended = true; if (token === turnToken) stopTurn(); };
  anim.finished.then(done, done); setTimeout(done, 820); // 화면이 안 그려져 멈춰 있어도 0.8초 뒤엔 마친다
}

function enterReader(turning){
  const bk = elOf("bk");
  readerLeaving = false;
  placeReader(readerWide()); bk.classList.add("is-reading");
  // 폰도 다른 화면과 같은 방식 — 책장 넘김만 쓴다 (예전엔 넘기면서 책 전체가 흐려졌다 커지는 효과가 겹쳐 책이 사라졌다 생기는 듯 보였다)
}
function leaveReader(){
  const bk = elOf("bk");
  bk.classList.remove("is-reading", "is-wide"); elOf("bk-reader-page").classList.remove("is-wide-page"); elOf("bk-reader").removeAttribute("style");
  elOf("bk-body").style.transform = elOf("bk-tabs").style.transform = "";
  readerLeaving = false;
}
// 표지의 산 그림이 늘 표지 아래 끝까지 — 좁고 긴 표지(가장 좁은 폰)에서는 그림이 표지 끝에 못 미쳐 아래에 종이색 띠가 보였다.
// 모자랄 때만 그림 상자를 그만큼 길게 한다 (그림은 위 가운데 기준으로 커지므로 산 꼭대기는 십자가 발에 그대로)
function fitCoverMount(){
  const front = document.querySelector(".bk__front"), mount = front && front.querySelector(".bk__mount");
  const emblem = mount && mount.parentElement;
  if (!mount || !front.offsetWidth || !emblem.offsetWidth) return;
  // 표지가 펼쳐져 돌아가 있어도 맞게 — 화면 위치(getBoundingClientRect) 대신 돌지 않은 크기(offset)로 잰다
  const pageTop = n => { let t = 0; for (let el = n; el; el = el.offsetParent) t += el.offsetTop; return t; };
  const top = pageTop(emblem) - pageTop(front) - front.clientTop; // 표지 안쪽 위에서 십자가 상자까지
  const foot = top + emblem.offsetHeight * .95;              // 산 꼭대기 = 십자가 발 (CSS top:95%)
  const base = emblem.offsetWidth * 3.72;                    // CSS height:372% (상자 폭 기준 — 정사각형 상자)
  const need = front.clientHeight - foot + 2;
  mount.style.height = need > base ? need + "px" : "";
}
{
  const front = document.querySelector(".bk__front");
  // 크기가 바뀔 때마다 바로 맞춘다 (산 그림 상자 높이만 바꾸므로 표지 크기는 그대로 — 되풀이되지 않는다)
  if (front && window.ResizeObserver){ const ro = new ResizeObserver(() => fitCoverMount()); ro.observe(front); ro.observe(front.querySelector(".bk__emblem")); }
  window.addEventListener("resize", fitCoverMount);
  window.addEventListener("load", fitCoverMount);
  fitCoverMount();
}
// 표지 그림 확대 — 관리자가 맞춘 확대(--bk-cover-zoom)가 1보다 크면, 표지를 꽉 채우는 크기(cover)의 그만큼 배로 그린다.
// (CSS만으로는 "cover의 1.3배"를 쓸 수 없어서 그림 크기를 알아 와 px로 정한다). 자리(--bk-cover-pos)는 CSS가 바로 쓴다
const coverImgSize = {};
function coverFitSize(iw, ih, W, H, z){ const k = Math.max(W / iw, H / ih) * z; return [iw * k, ih * k]; }
function fitCoverArt(){
  if (window.bookThemeFitCover()) return;
  // 그림 크기를 아직 모르면(처음 보는 그림) 받아서 기억해 두고 다시 맞춘다
  const url = window.bookCoverArtUrl(); if (!url || coverImgSize[url]) return;
  coverImgSize[url] = true;
  const img = new Image();
  img.onload = () => { window.bookCoverDimsSet(url, img.naturalWidth, img.naturalHeight); window.bookThemeFitCover(); };
  img.src = url;
}
window.addEventListener("bk-cover-pos", () => requestAnimationFrame(fitCoverArt));
{ const front = document.querySelector(".bk__front"); if (front && window.ResizeObserver) new ResizeObserver(() => fitCoverArt()).observe(front); }
// 디자인 도안(css)이 늦게 와서 그림 주소가 나중에 바뀌어도 맞춘다
new MutationObserver(() => requestAnimationFrame(fitCoverArt)).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
// 폰 — 덮인 책에서 바로 암기·뽑기 등을 열 때: 읽는 쪽을 먼저 제자리에 깔고, 그 위에서 표지만 넘어가게 한다.
// (읽는 중이면 책장(표지 포함)을 숨기므로 그냥 두면 넘김이 안 보이고, 표지가 다 넘어갈 때까지 쪽을 숨기면 책이 통째로 사라져 보였다)
let phoneOpenTimer = 0;
function phoneOpenOver(bkEl){
  bkEl.classList.remove("is-reader-wait");
  closeGhosts.forEach(g => g.remove()); closeGhosts = [];
  const body = elOf("bk-body"), rd = elOf("bk-reader");
  const done = () => { clearTimeout(phoneOpenTimer); bkEl.classList.remove("is-phone-open"); body.style.left = body.style.top = body.style.width = body.style.height = ""; };
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return done();
  bkEl.classList.add("is-phone-open");
  // 책장(표지)을 읽는 쪽 자리에 그대로 겹친다
  body.style.left = rd.offsetLeft + "px"; body.style.top = rd.offsetTop + "px";
  body.style.width = rd.offsetWidth + "px"; body.style.height = rd.offsetHeight + "px";
  clearTimeout(phoneOpenTimer);
  phoneOpenTimer = setTimeout(done, 800); // 폰 표지 넘김 .7초
}
// 창 크기·화면 확대(줌)가 바뀌면 책 폭이 0.7초 동안 천천히 바뀐다 — 그동안 매 프레임 읽는 쪽 자리를 다시 맞춰야
// 다 바뀐 뒤 책과 읽는 쪽이 어긋나지 않는다
let readerFollowUntil = 0;
window.addEventListener("resize", () => {
  if (!elOf("bk").classList.contains("is-reading")) return;
  stopTurn(); updateReader();
  const running = performance.now() < readerFollowUntil;
  readerFollowUntil = performance.now() + 900;
  if (running) return;
  const follow = () => { updateReader(); if (performance.now() < readerFollowUntil) requestAnimationFrame(follow); };
  requestAnimationFrame(follow);
});

/* ---------- 회원가입 모달 ---------- */
function openSignupModal(){
  document.getElementById("form-signup").reset();
  document.getElementById("signup-error").textContent = "";
  document.getElementById("signup-overlay").hidden = false;
  document.getElementById("signup-name").focus();
}
function closeSignupModal(){
  document.getElementById("signup-overlay").hidden = true;
}
document.getElementById("btn-open-signup").addEventListener("click", openSignupModal);
document.getElementById("btn-close-signup").addEventListener("click", closeSignupModal);
document.getElementById("signup-overlay").addEventListener("click", e => {
  if (e.target.id === "signup-overlay") closeSignupModal();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !document.getElementById("signup-overlay").hidden) closeSignupModal();
});

/* ---------- 알림 모달 (제출 결과 등) ---------- */
function showAlertModal(message){
  document.getElementById("alert-modal-message").textContent = message;
  document.getElementById("alert-modal").hidden = false;
}
function closeAlertModal(){
  document.getElementById("alert-modal").hidden = true;
}
document.getElementById("btn-alert-confirm").addEventListener("click", closeAlertModal);
document.getElementById("alert-modal").addEventListener("click", e => {
  if (e.target.id === "alert-modal") closeAlertModal();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !document.getElementById("alert-modal").hidden) closeAlertModal();
});

/* ---------- 확인 모달 ("정말 …할까요?") — 확인을 누르면 true, 취소/바깥/Esc면 false ---------- */
function showConfirmModal(message, okLabel = "확인", cancelLabel = "취소"){
  const modal = document.getElementById("confirm-modal");
  document.getElementById("confirm-modal-message").textContent = message;
  document.getElementById("btn-confirm-ok").textContent = okLabel;
  document.getElementById("btn-confirm-cancel").textContent = cancelLabel;
  modal.hidden = false;
  return new Promise(resolve => {
    const close = result => {
      modal.hidden = true;
      okBtn.removeEventListener("click", onOk); cancelBtn.removeEventListener("click", onCancel);
      modal.removeEventListener("click", onBackdrop); document.removeEventListener("keydown", onKey);
      resolve(result);
    };
    const okBtn = document.getElementById("btn-confirm-ok"), cancelBtn = document.getElementById("btn-confirm-cancel");
    const onOk = () => close(true), onCancel = () => close(false);
    const onBackdrop = e => { if (e.target === modal) close(false); };
    const onKey = e => { if (e.key === "Escape") close(false); };
    okBtn.addEventListener("click", onOk); cancelBtn.addEventListener("click", onCancel);
    modal.addEventListener("click", onBackdrop); document.addEventListener("keydown", onKey);
    okBtn.focus();
  });
}

/* ---------- 로그인 ---------- */
document.getElementById("form-login").addEventListener("submit", async e => {
  e.preventDefault();
  const name = document.getElementById("login-name").value.trim();
  const pw = document.getElementById("login-pw").value;
  const errEl = document.getElementById("login-error");
  const btn = e.target.querySelector("button[type=submit]");

  errEl.textContent = "";
  btn.disabled = true;
  try {
    const data = await api("/login", { method: "POST", body: { name, password: pw } });
    AUTH.token = data.token;
    AUTH.user = { name: data.name, nickname: data.nickname, role: data.role, perms: data.perms || [] };
    document.getElementById("form-login").reset();
    showView("view-home"); // 로그인 기본 화면 = 홈
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

/* ---------- 회원가입 ---------- */
document.getElementById("form-signup").addEventListener("submit", async e => {
  e.preventDefault();
  const name = document.getElementById("signup-name").value.trim();
  const pw = document.getElementById("signup-pw").value;
  const pw2 = document.getElementById("signup-pw2").value;
  const errEl = document.getElementById("signup-error");
  const btn = e.target.querySelector("button[type=submit]");

  errEl.textContent = "";
  btn.disabled = true;
  try {
    await api("/signup", { method: "POST", body: { name, password: pw, passwordConfirm: pw2 } });
    showAlertModal("가입 신청이 완료됐어요. 관리자 승인 후 로그인할 수 있어요.");
    closeSignupModal();
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

/* ---------- 다크 모드 (설정) — 기본은 밝은 화면, 바꾸면 이 기기에 기억 ---------- */
function applyTheme(dark){
  if (dark) document.documentElement.dataset.theme = "dark"; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem("pilsa_theme", dark ? "dark" : "light"); } catch { /* 기억 못 해도 지금 화면은 바뀐다 */ }
}

/* ===========================================================
   성경 — 66권 목록(책마다 몇 장 했는지) → 한 권의 장 상자 → 한 장 필사
   66권 모두 날짜와 상관없이 아무 장이나 필사할 수 있다. 계시록 암기는 목록 맨 아래 "암기"에 따로 있다.
   이번 주에 배정된 장(관리자 배정 달력 그대로)은 맨 위 "이번 주 필사"에 요일 구분 없이 모아 보여준다.
   =========================================================== */
let bibleData = null;   // 마지막으로 불러온 /status 응답 { done: ["책|장"], startDate }
let bibleDone = new Set();
let bibleBook = null;   // 지금 보고 있는 책 이름

function getWeekDates(offset){
  // 이번 주 일요일부터 토요일까지 7일 (offset주 이동)
  const now = new Date();
  const day = now.getDay(); // 0=일
  const sunday = new Date(now); sunday.setDate(now.getDate() - day + offset * 7);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(sunday); d.setDate(sunday.getDate() + i);
    return toISODate(d);
  });
}

// 이번 주(일~토)에 배정된 장 [{ book, chapter }] — 요일은 나누지 않는다
function thisWeekChapters(startDate){
  if (!startDate) return [];
  return getWeekDates(0).flatMap(d => dateToDayIndices(d, startDate)).map(i => getAssignmentForDayIndex(i)[0]).filter(Boolean);
}
const chapterKey = (book, chapter) => `${book}|${chapter}`;
const bookDoneCount = book => { const b = BIBLE_BOOKS.find(x => x.book === book); let n = 0; for (let c = 1; c <= b.chapters; c++) if (bibleDone.has(chapterKey(book, c))) n++; return n; };

async function loadBibleData(){
  bibleData = await api("/status");
  bibleDone = new Set(bibleData.done || []);
  Marker.load();
  renderTabBadges();
  return bibleData;
}

function showBibleSection(name){
  ["home", "book", "chapter"].forEach(s => document.getElementById(`bible-${s}`).hidden = s !== name);
}

async function renderBible(){
  showBibleSection("home");
  const list = document.getElementById("bible-list");
  if (!bibleData) list.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
  else renderBibleHome(); // 지난번 것으로 먼저 그려 두고 새로 받아 다시 그린다
  try {
    await Promise.all([loadBibleData(), memoData ? null : api("/memorize").then(d => { memoData = d; }).catch(() => {})]);
  } catch (err){ list.innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`; return; }
  if (!document.getElementById("bible-home").hidden) renderBibleHome();
}

function renderBibleHome(){
  showBibleSection("home");
  // 이번 주 필사
  const week = thisWeekChapters(bibleData.startDate);
  const weekBox = document.getElementById("bible-week");
  weekBox.hidden = !week.length;
  if (week.length){
    const dates = getWeekDates(0);
    const short = d => d.slice(5).replace("-", ".");
    document.getElementById("bible-week-range").textContent = `${short(dates[0])} ~ ${short(dates[6])}`;
    const n = week.filter(a => bibleDone.has(chapterKey(a.book, a.chapter))).length;
    document.getElementById("bible-week-count").innerHTML = `<b>${n}</b> / ${week.length}장`;
    document.getElementById("bible-week-chips").innerHTML = week.map(a => {
      const done = bibleDone.has(chapterKey(a.book, a.chapter));
      return `<button type="button" class="bible-chip${done ? " is-done" : ""}" data-book="${escapeHtml(a.book)}" data-chapter="${a.chapter}">
        ${done ? `<span class="bible-chip__check" aria-label="완료">✓</span>` : ""}${escapeHtml(a.book)} ${a.chapter}장</button>`;
    }).join("");
  }

  const totalCh = BIBLE_BOOKS.reduce((t, b) => t + b.chapters, 0);
  const doneCh = BIBLE_BOOKS.reduce((t, b) => t + bookDoneCount(b.book), 0);
  document.getElementById("bible-total").innerHTML =
    `전체 필사 <span class="status-week-avg__num">${doneCh}</span> / ${totalCh}장`;

  const bookHTML = b => {
    const done = bookDoneCount(b.book), total = b.chapters;
    const pct = Math.round((done / total) * 100);
    return `
      <button type="button" class="bible-book${done === total ? " is-complete" : ""}${done ? " is-started" : ""}" data-book="${escapeHtml(b.book)}">
        <span class="bible-book__name">${escapeHtml(b.book)}</span>
        <span class="bible-book__count">${done} / ${total}장</span>
        <span class="memo-chapter-box__bar bible-book__bar"><i style="width:${pct}%"></i></span>
      </button>`;
  };
  // 구약 39권 / 신약 27권으로 나눠서 — 제목 옆에 그 묶음에서 필사한 장 수
  const groupHTML = (title, books) => {
    const d = books.reduce((t, b) => t + bookDoneCount(b.book), 0), all = books.reduce((t, b) => t + b.chapters, 0);
    return `
      <section class="bible-group">
        <h3 class="bible-group__title">${title}<small>${books.length}권</small><span class="bible-group__count">${d} / ${all}장</span></h3>
        <div class="bible-list__grid">${books.map(bookHTML).join("")}</div>
      </section>`;
  };
  // 맨 아래 "암기" — 요한계시록 암기 (필사용 요한계시록과 따로). 누르면 계시록 암기 화면
  const memoDone = memoData && memoData.checks ? memoChecksOf(getCurrentUser().name).size : null;
  const memoPct = Math.round(((memoDone || 0) / REVELATION_TOTAL_VERSES) * 100);
  const memoHTML = `
      <section class="bible-group">
        <h3 class="bible-group__title">암기</h3>
        <div class="bible-list__grid">
          <button type="button" class="bible-book is-memo${memoDone ? " is-started" : ""}${memoDone === REVELATION_TOTAL_VERSES ? " is-complete" : ""}" data-memo>
            <span class="bible-book__name">${REVELATION.book}<small class="bible-book__tag">암기</small></span>
            <span class="bible-book__count">${memoDone === null ? "" : `${memoDone} / ${REVELATION_TOTAL_VERSES}절`}</span>
            <span class="memo-chapter-box__bar bible-book__bar"><i style="width:${memoPct}%"></i></span>
          </button>
        </div>
      </section>`;
  const ot = BIBLE_BOOKS.slice(0, OLD_TESTAMENT.length), nt = BIBLE_BOOKS.slice(OLD_TESTAMENT.length);
  document.getElementById("bible-list").innerHTML = groupHTML("구약", ot) + groupHTML("신약", nt) + memoHTML;
}

document.getElementById("bible-list").addEventListener("click", e => {
  if (e.target.closest("[data-memo]")){ showView("view-memo"); return; }
  const b = e.target.closest("[data-book]"); if (!b) return;
  bibleOrigin = "list";
  openBibleBook(b.dataset.book);
});
document.getElementById("bible-week-chips").addEventListener("click", e => {
  const b = e.target.closest("[data-book]"); if (!b) return;
  bibleBook = b.dataset.book; bibleOrigin = "list";
  openPilsaPanel(b.dataset.book, Number(b.dataset.chapter));
});

function openBibleBook(book){
  bibleBook = book;
  showBibleSection("book");
  const meta = BIBLE_BOOKS.find(x => x.book === book);
  document.getElementById("bible-book-title").textContent = book;
  document.getElementById("bible-book-count").textContent = `${bookDoneCount(book)} / ${meta.chapters}장`;
  const week = new Set(thisWeekChapters(bibleData && bibleData.startDate).map(a => chapterKey(a.book, a.chapter)));
  document.getElementById("bible-chapter-grid").innerHTML = Array.from({ length: meta.chapters }, (_, i) => {
    const c = i + 1, done = bibleDone.has(chapterKey(book, c)), thisWeek = week.has(chapterKey(book, c));
    return `
      <div class="memo-chapter-box bible-ch${done ? " is-complete" : ""}${thisWeek ? " is-week" : ""}">
        <button type="button" class="memo-chapter-box__main" data-chapter="${c}">
          <span class="memo-chapter-box__num">${c}장</span>
          <span class="bible-ch__state">${done ? "✓ 완료" : ""}</span>
        </button>
      </div>`;
  }).join("");
  window.scrollTo({ top: 0 });
}
document.getElementById("bible-chapter-grid").addEventListener("click", e => {
  const b = e.target.closest("[data-chapter]"); if (b) openPilsaPanel(bibleBook, Number(b.dataset.chapter));
});
document.getElementById("btn-bible-back-home").addEventListener("click", () => backToHomeBook(bibleBook || BIBLE_BOOKS[0].book, "pilsa"));
// 뽑기·관리자 화면의 "‹ 홈" — 펼쳐 두었던 책갈피 그대로 홈으로
// 뽑기·관리자의 "‹ 홈" — 책으로 돌아간다 (덮여 있던 책이었으면 다시 덮는다)
document.querySelectorAll("[data-go-home]").forEach(b => b.addEventListener("click", () => {
  const close = bookOpenedFor; bookOpenedFor = false;
  showView("view-home");
  if (close) closeHomeBook();
}));
document.getElementById("btn-bible-back-book").addEventListener("click", () => leavePilsaChapter());
// 한 장 필사에서 나갈 때 — 홈 성경책에서 왔으면 그 책을 펼친 홈으로, 성경 목록에서 왔으면 장 상자로
function leavePilsaChapter(){
  const book = bibleBook || (openAssignment && openAssignment.book);
  if (bibleOrigin === "home") backToHomeBook(book, "pilsa"); else openBibleBook(book);
}
// 암기 첫 화면의 "‹ 닫기" — 암기는 책갈피에서 바로 이 화면이 열리므로, 돌아가면 책을 덮는다
document.getElementById("btn-memo-back-bible").addEventListener("click", () => { homeSec = null; showView("view-home"); });

// 앞·뒤 장 (책 끝에서는 다음 책으로 — 창세기 1장 ~ 요한계시록 22장)
function neighborChapter(book, chapter, delta){
  const i = BIBLE_BOOKS.findIndex(b => b.book === book);
  let c = chapter + delta, j = i;
  if (c < 1){ j = i - 1; if (j < 0) return null; c = BIBLE_BOOKS[j].chapters; }
  else if (c > BIBLE_BOOKS[i].chapters){ j = i + 1; if (j >= BIBLE_BOOKS.length) return null; c = 1; }
  return { book: BIBLE_BOOKS[j].book, chapter: c };
}
function updateBibleNav(){
  const { book, chapter } = openAssignment;
  document.getElementById("btn-bible-prev").disabled = !neighborChapter(book, chapter, -1);
  document.getElementById("btn-bible-next").disabled = !neighborChapter(book, chapter, 1);
}
["prev", "next"].forEach((k, i) => document.getElementById(`btn-bible-${k}`).addEventListener("click", () => {
  const n = openAssignment && neighborChapter(openAssignment.book, openAssignment.chapter, i ? 1 : -1);
  if (!n) return;
  const snap = elOf("bk").classList.contains("is-reading") && !turnPending ? captureView() : null;
  bibleBook = n.book; openPilsaPanel(n.book, n.chapter);
  if (snap) scheduleTurn(snap, !i); // 다음 장 = 앞으로, 앞 장 = 뒤로 넘김
}));

/* ---------- 필사 패널 (본문 + 타이핑) ---------- */
// 필사 본문 — 한 번 받은 장은 기억해 둔다
const chapterCache = new Map();
async function fetchChapter(book, chapter){
  const k = chapterKey(book, chapter);
  if (chapterCache.has(k)) return chapterCache.get(k);
  const r = await api(`/chapters?book=${encodeURIComponent(book)}&chapter=${chapter}`);
  if (r && Array.isArray(r.verses) && r.verses.length) chapterCache.set(k, r);
  return r;
}
async function openPilsaPanel(book, chapter){
  const done = bibleDone.has(chapterKey(book, chapter));
  openAssignment = { book, chapter, verses: [], done };
  Marker.closePick(); Marker.load();
  showBibleSection("chapter");
  updateBibleNav();

  document.getElementById("pilsa-panel__title").innerHTML =
    `${escapeHtml(book)} ${chapter}장${done ? ` <small class="pilsa-panel__done">✓ 완료</small>` : ""}`;
  document.getElementById("pilsa-panel__text").innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
  document.getElementById("typing-area").hidden = true;
  document.getElementById("pilsa-panel").classList.remove("is-typing");
  document.getElementById("pilsa-panel").classList.toggle("is-done", done); // 다 쓴 장은 입력칸이 없으니 본문 상자가 쪽 전체를 쓴다
  document.getElementById("typing-area-list").innerHTML = "";
  document.getElementById("typing-area-list").classList.remove("is-engaged");
  document.getElementById("btn-submit").hidden = done;
  document.getElementById("btn-submit").disabled = true;
  window.scrollTo({ top: 0 });

  let verses;
  try {
    // 받아 둔 장이면 기다리지 않고 바로 (책장을 넘기는 동안 배치가 바뀌지 않게)
    const r = chapterCache.get(chapterKey(book, chapter)) || await fetchChapter(book, chapter);
    verses = r.verses.map(v => ({ ...v, book, chapter }));
    // 앞뒤 장도 미리 받아 둔다
    [-1, 1].forEach(d => { const n = neighborChapter(book, chapter, d); if (n) fetchChapter(n.book, n.chapter).catch(() => {}); });
  } catch (err) {
    document.getElementById("pilsa-panel__text").innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`;
    return;
  }
  if (openAssignment.book !== book || openAssignment.chapter !== chapter) return; // 그사이 다른 장을 열었다

  if (!verses.length){
    document.getElementById("pilsa-panel__text").innerHTML =
      `<p class="form-note">아직 관리자가 이 장의 본문을 등록하지 않았어요.</p>`;
    return;
  }

  // 맨 끝의 빈 칸(spacer)은 마지막 절도 원문 칸의 맨 위까지 올라올 수 있게 하는 여백 — showSourceVerse 참고
  document.getElementById("pilsa-panel__text").innerHTML =
    // 아래 입력칸(verse-input-row)과 똑같은 배치: 왼쪽에 "N절", 오른쪽에 같은 폭·같은 글자 크기의 본문
    // — 원문과 내가 쓰는 글이 같은 자리에서 시작하고 같은 곳에서 줄이 바뀐다
    verses.map((v, i) => `
      <div class="source-row" data-source-idx="${i}">
        <span class="verse-input-row__num">${v.verse}절</span>
        <div class="source-row__text">${escapeHtml(v.text)}</div>
      </div>`).join("") +
    `<div class="pilsa-panel__text-spacer" aria-hidden="true"></div>`;

  openAssignment.verses = verses;
  if (!openAssignment.done){
    document.getElementById("typing-area").hidden = false;
    document.getElementById("pilsa-panel").classList.add("is-typing"); // 폰에서는 이때 원문 박스를 숨기고 절마다 원문을 입력칸 위에 보여준다
    document.getElementById("btn-submit").disabled = false;
    buildTypingArea();
  }
  Marker.paint(); // 형광펜으로 칠해 둔 절
}


// 모바일에서는 새로고침/이탈 경고창(beforeunload)이 거의 안 뜨기 때문에(특히 iOS Safari는
// 아예 지원 안 함), 실수로 새로고침하거나 나가도 입력 중이던 내용을 잃지 않도록 타이핑하는
// 동안 계속 localStorage에 절 단위로 임시 저장해두고, 같은 날짜를 다시 열면 자동으로 복원한다.
// 제출에 성공하면 그때만 지운다 (닫기/다른 화면 이동 시에는 나중에 이어 쓸 수 있게 남겨둠).
// 임시저장 열쇠는 "책_장" — 예전(날짜별 배정 화면)에는 배정 순서 번호(dayIndex)로 저장했으므로, 그 장에 예전 임시저장이 있으면 그것도 읽는다
function draftKey(a){
  const me = getCurrentUser();
  return `pilsa_draft_${me ? me.name : "anon"}_${a.book}_${a.chapter}`;
}
function loadDraft(a){
  try {
    const cur = localStorage.getItem(draftKey(a));
    if (cur) return JSON.parse(cur);
    const idx = chapterSequenceIndex(a.book, a.chapter);
    const me = getCurrentUser();
    return idx === -1 ? {} : JSON.parse(localStorage.getItem(`pilsa_draft_${me ? me.name : "anon"}_${idx}`) || "{}");
  }
  catch { return {}; }
}
function saveDraftVerse(a, verse, text){
  const draft = loadDraft(a);
  if (text) draft[verse] = text; else delete draft[verse];
  if (Object.keys(draft).length) localStorage.setItem(draftKey(a), JSON.stringify(draft));
  else localStorage.removeItem(draftKey(a));
}
function clearDraft(a){
  localStorage.removeItem(draftKey(a));
  const idx = chapterSequenceIndex(a.book, a.chapter), me = getCurrentUser();
  if (idx !== -1) localStorage.removeItem(`pilsa_draft_${me ? me.name : "anon"}_${idx}`);
}

// 지금 입력하려는 절이 위쪽 원문 칸의 맨 윗줄에 오도록 원문을 스크롤한다
// (1절 칸을 누르면 원문도 1절부터, 10절 칸을 누르면 10절부터 보이게)
function showSourceVerse(index){
  const box = document.getElementById("pilsa-panel__text");
  const target = box.querySelector(`[data-source-idx="${index}"]`);
  if (!target) return;

  box.querySelectorAll(".is-current").forEach(el => el.classList.remove("is-current"));
  target.classList.add("is-current");

  // 뒤쪽 절은 그 아래 남은 원문이 칸 높이보다 짧아서 맨 위까지 못 올라오므로, 모자란 만큼 끝에 여백을 둔다
  const spacer = box.querySelector(".pilsa-panel__text-spacer");
  const last = spacer.previousElementSibling;
  spacer.style.height = Math.max(0, box.clientHeight - last.offsetHeight) + "px";

  // 그 절의 첫 줄을 칸의 맨 위에 정확히 맞춘다. 칸 높이와 모든 절의 높이가 줄 높이의 배수라서(style.css 참고)
  // 이렇게 맞추면 칸 맨 아래도 줄 경계에서 끊겨, 위아래 어디에도 반쯤 잘린 글자가 보이지 않는다
  const top = target.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
  box.scrollTo({ top, behavior: "smooth" });
}

// 폰/태블릿 배치인지 (style.css의 같은 조건과 짝) — 이 배치에서는 위쪽 원문 박스 대신
// 절마다 "원문 → 바로 아래 입력칸"으로 붙여서 보여준다
const PHONE_LAYOUT_QUERY = "(max-width: 600px), (hover: none) and (pointer: coarse)";
// 절 입력칸의 주황 테두리 — 화면을 열 때 첫 칸에 저절로 커서가 가도 테두리는 아직 없다.
// 직접 칸을 누르거나 글자를 치기 시작한 뒤부터(그 목록 전체에서) 지금 쓰는 칸에 테두리를 띄운다
["pointerdown", "keydown", "input"].forEach(evt => document.addEventListener(evt, e => {
  const ta = e.target.closest && e.target.closest(".verse-input-row__textarea, .verse-input-row__box");
  if (!ta) return;
  const list = ta.closest("#typing-area-list, #memo-range-list");
  if (list) list.classList.add("is-engaged");
}, true));
function isPhoneLayout(){ return window.matchMedia(PHONE_LAYOUT_QUERY).matches; }

// 폰에서 입력칸을 누르면, 그 절의 원문과 입력칸이 키보드 위 남은 화면에 함께 들어오도록 화면을 옮긴다.
// 브라우저가 알아서 해주는 스크롤은 입력칸만 겨우 보이게 맞추는 데다, iOS는 키보드가 올라와도
// 페이지 높이가 그대로라서 실제로 보이는 영역(visualViewport) 기준으로 직접 계산해야 한다.
//
// 화면이 여러 번 출렁이지 않도록: 키보드가 올라오는 중에는 건드리지 않고 다 올라온 뒤 딱 한 번만,
// 그것도 원문이나 입력칸이 실제로 가려져 있을 때만 움직인다 (예전에는 누르자마자 한 번, 조금 뒤
// 또 한 번 움직여서 브라우저 자체 스크롤·키보드 애니메이션과 겹쳐 꿀렁거렸다)
let revealTimer = null;
let lastVerseBlurAt = 0; // 방금 다른 절 입력칸에 있었는지(= 키보드가 이미 올라와 있는지) 판단용
// pin=true(암기 시험): 보이든 말든 지금 쓰는 칸을 늘 화면 위쪽 같은 자리에 둔다 — 칸을 넘길 때마다 한 줄씩만
// 일정하게 올라가서, 칸이 키보드 쪽으로 점점 내려가다 한꺼번에 튀어 오르는 일이 없다
function revealTypingRow(row, pin){
  if (!isPhoneLayout()) return;
  const TOP_MARGIN = 72; // 인앱 브라우저가 화면 위에 띄우는 주소창 등에 가리지 않을 만큼의 여유
  const move = () => {
    const vv = window.visualViewport;
    const viewTop = vv ? vv.offsetTop : 0;
    const viewHeight = vv ? vv.height : window.innerHeight;
    const sc = scrollBoxOf(row), br = sc === window ? null : sc.getBoundingClientRect();
    // 책 안에서 스크롤되는 칸이면 그 칸의 보이는 범위 안으로 맞춘다
    const topLimit = br ? Math.max(viewTop + 8, br.top + 8) : viewTop + TOP_MARGIN;
    const bottomLimit = br ? Math.min(viewTop + viewHeight - 10, br.bottom - 8) : viewTop + viewHeight - 10;
    const rect = row.getBoundingClientRect();
    if (!pin && rect.top >= topLimit - 4 && rect.bottom <= bottomLimit) return; // 이미 다 보이면 그대로 둔다

    let delta = rect.top - topLimit;
    // 절이 길어서 원문+입력칸이 한 화면에 다 안 들어가면 입력칸 아래쪽이 보이는 쪽을 우선한다
    const hiddenBelow = (rect.bottom - delta) - bottomLimit;
    if (hiddenBelow > 0) delta += hiddenBelow;
    if (Math.abs(delta) < 6) return;
    sc.scrollBy({ top: delta, behavior: "smooth" });
  };
  clearTimeout(revealTimer);
  if (revealStop) revealStop();
  const keyboardAlreadyUp = Date.now() - lastVerseBlurAt < 200; // Enter 등으로 절에서 절로 바로 넘어온 경우
  // 그 칸에 아직 커서가 있을 때만 (다른 칸으로 옮겨 갔으면 그쪽이 알아서 맞춘다)
  const moveIfFocused = () => { if (row.contains(document.activeElement)) move(); };
  revealTimer = setTimeout(moveIfFocused, keyboardAlreadyUp ? 0 : 450);
  // 키보드가 450ms보다 늦게 올라오면(폰마다, 전체화면일 때 등) 위 한 번으로는 아직 안 가려진 상태라
  // 입력칸이 키보드 밑에 묻혔다. 보이는 영역 크기가 바뀌면(= 키보드가 다 올라오면) 한 번 더 확인한다.
  // 이미 다 보이면 움직이지 않으니 화면이 출렁이지 않는다
  const vv = window.visualViewport;
  if (!vv) return;
  let settle = null;
  const onResize = () => { clearTimeout(settle); settle = setTimeout(moveIfFocused, 120); };
  vv.addEventListener("resize", onResize);
  const stopAt = setTimeout(() => revealStop && revealStop(), 1600);
  revealStop = () => { vv.removeEventListener("resize", onResize); clearTimeout(settle); clearTimeout(stopAt); revealStop = null; };
}
let revealStop = null; // 직전 칸의 키보드 대기를 끝내는 함수

// PC 배치: 입력칸들은 자기 박스(#typing-area) 안에서 따로 스크롤된다. Enter로 다음 절로 넘어가거나
// 글이 길어져 입력칸이 아래로 커질 때, 지금 쓰는 칸이 박스 아래(또는 위)로 잘려 보이지 않도록
// 박스 안 스크롤을 필요한 만큼만 옮긴다
function keepTypingRowInBox(row, smooth){
  if (isPhoneLayout()) return;
  const container = document.getElementById("typing-area");
  const box = row.querySelector(".verse-input-row__box");
  const MARGIN = 10; // 칸 테두리가 박스 가장자리에 딱 붙지 않게
  const c = container.getBoundingClientRect();
  const r = box.getBoundingClientRect();
  let delta = 0;
  if (r.bottom > c.bottom - MARGIN) delta = r.bottom - (c.bottom - MARGIN);
  // 칸이 박스보다 클 정도로 길면 아래쪽(지금 쓰고 있는 줄)을 우선하고, 아니면 위가 잘리지 않게
  if (r.top - delta < c.top + MARGIN && r.height + MARGIN * 2 <= c.height) delta = r.top - (c.top + MARGIN);

  // 창이 작으면(작은 창에서 브라우저 배율을 줄였을 때 등) 입력 박스 자체가 창 밖으로 나가 있어서, 박스 안만 옮기면
  // 지금 쓰는 칸이 창 아래에 가려진다. 이때는 칸을 박스 맨 위로 올리고, 모자란 만큼 바깥(책 쪽 → 창)도 옮긴다
  const sc = scrollBoxOf(row), page = sc === window ? null : sc.getBoundingClientRect();
  const viewTop = Math.max(0, page ? page.top : 0);
  const viewBottom = Math.min(window.innerHeight, page ? page.bottom : Infinity);
  const sourceTop = document.getElementById("pilsa-panel__text").getBoundingClientRect().top;
  const cramped = c.bottom - sourceTop > viewBottom - viewTop;
  if (cramped && r.height + MARGIN * 2 <= c.height) delta = r.top - (c.top + MARGIN);
  // 마지막 절들도 박스 맨 위까지 올라오게, 이때만 목록 끝에 여백을 둔다 (원문 칸의 끝 여백과 같은 이유)
  const list = document.getElementById("typing-area-list");
  if (!cramped) list.style.paddingBottom = "";
  else if (container.scrollHeight > container.clientHeight) list.style.paddingBottom = Math.max(0, container.clientHeight - r.height - MARGIN * 2) + "px";

  const maxTop = container.scrollHeight - container.clientHeight;
  const moved = Math.min(maxTop, Math.max(0, container.scrollTop + delta)) - container.scrollTop; // 끝에 닿으면 덜 움직인다
  if (Math.abs(moved) >= 1) container.scrollBy({ top: moved, behavior: smooth ? "smooth" : "auto" });

  const hiddenBelow = r.bottom - moved + MARGIN - viewBottom;
  if (hiddenBelow > 0) scrollOuterBy(sc, hiddenBelow, smooth);
  // 칸을 옮겨 왔는데 위쪽 원문이 가려져 있으면, 지금 칸이 잘리지 않는 만큼만 되돌려 원문도 보이게
  else if (smooth && sourceTop < viewTop) scrollOuterBy(sc, -Math.min(viewTop - sourceTop, -hiddenBelow), smooth);
}
// 책 안 쪽(.bk__reader-scroll)을 먼저 옮기고, 끝까지 가도 모자라면 나머지는 창 전체를 옮긴다
function scrollOuterBy(sc, delta, smooth){
  const behavior = smooth ? "smooth" : "auto";
  let rest = delta;
  if (sc !== window){
    const to = Math.min(sc.scrollHeight - sc.clientHeight, Math.max(0, sc.scrollTop + delta));
    rest = delta - (to - sc.scrollTop);
    sc.scrollTo({ top: to, behavior });
  }
  if (Math.abs(rest) >= 1) window.scrollBy({ top: rest, behavior });
}

// 복사·붙여넣기 금지 — 절 입력칸이 장을 열 때마다 새로 만들어지므로 만들어질 때마다 걸어준다.
// paste/drop 이벤트만으로는 모바일(키보드 위 "붙여넣기" 추천 칩 등)에서 안 막히는 경우가 있어서,
// 실제로 삽입되는 내용의 종류를 알려주는 beforeinput의 inputType으로 한 번 더 확실히 막는다
function preventPasteOn(textarea){
  ["paste", "drop"].forEach(evt => textarea.addEventListener(evt, e => e.preventDefault()));
  textarea.addEventListener("beforeinput", e => {
    const blocked = ["insertFromPaste", "insertFromPasteAsQuotation", "insertFromDrop", "insertReplacementText"];
    if (blocked.includes(e.inputType)) { e.preventDefault(); return; }
    // 일부 모바일 키보드(삼성 키보드 클립보드 패널 등)는 붙여넣기를 일반 입력처럼 보고해서
    // 위 분류로 안 걸러지는 경우가 있음 — 한 번에 여러 글자가 통째로 들어오면(정상 타이핑은
    // 보통 한 글자~한 음절씩 들어옴) 붙여넣기로 간주하고 막는다
    if (typeof e.data === "string" && e.data.length > 10) e.preventDefault();
  });
}

// 속성 값("…") 안에도 넣으므로 따옴표까지 바꾼다
const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function escapeHtml(s){
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => HTML_ESCAPES[c]);
}

// 오타 판정 기준은 문장 전체가 아니라 "띄어쓰기 전까지"(어절) 단위 — 한 단어를 다 쓰고
// 스페이스를 누른 시점에 그 단어가 원문과 다르면 빨간 글씨로 표시한다. 타이핑 중(finalize
// 안 함)에는 지금 쓰고 있는 마지막 단어가 미완성일 수 있으니 색을 매기지 않지만,
// finalize=true로 부르면(칸을 벗어날 때 등) 스페이스 없이 끝난 마지막 단어도 확정해서 검사한다
// — 그렇지 않으면 절의 맨 끝 단어를 스페이스 없이 쓰고 바로 Enter로 다음 절로 넘어갔을 때
// 그 단어가 틀려도 절대 빨간 글씨로 안 뜨는 오류가 있었다.
function renderVerseOverlay(overlayEl, typed, sourceText, finalize){
  const sourceWords = normalizeVerseText(sourceText).split(" ").filter(Boolean);
  let html = "";
  let wordStart = 0;
  let wordIndex = 0;
  for (let i = 0; i <= typed.length; i++){
    const atEnd = i === typed.length;
    const isSpace = !atEnd && typed[i] === " ";
    if (isSpace || atEnd){
      const word = typed.slice(wordStart, i);
      if (word.length){
        const confirmed = isSpace || (atEnd && finalize);
        if (confirmed){
          const correct = sourceWords[wordIndex] === word;
          html += `<span class="${correct ? "" : "is-wrong"}">${escapeHtml(word)}</span>`;
          wordIndex++;
        } else {
          html += `<span>${escapeHtml(word)}</span>`;
        }
      }
      if (isSpace) html += " ";
      wordStart = i + 1;
    }
  }
  overlayEl.innerHTML = html;
}

// 입력칸 높이를 글 양에 맞춘다. 높이를 재려고 잠깐 "auto"로 줄이는 순간 페이지(또는 입력 박스)가 짧아져
// 브라우저가 스크롤 위치를 당겨버리는데, 글자 하나 칠 때마다 이게 반복되면 화면이 위아래로 출렁인다 —
// 그래서 재기 전 스크롤 위치를 기억했다가 그대로 되돌린다. 반환: 칸이 커졌는지(true/false)
function resizeTextareaKeepingScroll(textarea){
  const before = textarea.offsetHeight;
  const len = textarea.value.length, shorter = len < (textarea._len || 0);
  textarea._len = len;
  // 글이 늘기만 했으면 줄이지 않고 필요한 만큼만 키운다 — 이때는 페이지 높이가 잠깐도 줄지 않아 화면이 흔들릴 일이 없다
  // (처음 잴 때와 글을 지웠을 때만 아래처럼 "auto"로 줄였다가 다시 잰다)
  if (textarea.style.height && !shorter){
    if (textarea.scrollHeight > textarea.clientHeight) textarea.style.height = textarea.scrollHeight + "px";
    return textarea.offsetHeight > before;
  }
  const box = document.getElementById("typing-area");
  const sc = scrollBoxOf(textarea), scTop = sc === window ? 0 : sc.scrollTop;
  const pageY = window.scrollY, boxTop = box.scrollTop;
  textarea.style.height = "auto";
  textarea.style.height = textarea.scrollHeight + "px";
  if (window.scrollY !== pageY) window.scrollTo(0, pageY);
  if (sc !== window && sc.scrollTop !== scTop) sc.scrollTop = scTop;
  if (box.scrollTop !== boxTop) box.scrollTop = boxTop;
  return textarea.offsetHeight > before;
}

function autoResizeVerseInput(textarea, overlay){
  const grew = resizeTextareaKeepingScroll(textarea);
  overlay.style.minHeight = textarea.offsetHeight + "px";
  return grew;
}

// 폰에서 타이핑하다 줄이 늘어 입력칸이 키보드 밑으로 내려가면, 내려간 만큼만 화면을 올린다.
// (예전에는 글자를 칠 때마다 그 절을 화면 위쪽으로 다시 맞추려 해서, 브라우저가 커서를 따라가는
//  스크롤과 부딪쳐 화면이 왔다 갔다 했다 — 이제는 칸이 실제로 커졌을 때만, 필요한 만큼만 움직인다)
function keepGrowingInputVisible(textarea){
  if (!isPhoneLayout()) return;
  const vv = window.visualViewport;
  const sc = scrollBoxOf(textarea);
  let viewBottom = (vv ? vv.offsetTop + vv.height : window.innerHeight) - 10;
  if (sc !== window) viewBottom = Math.min(viewBottom, sc.getBoundingClientRect().bottom - 8);
  const hidden = textarea.getBoundingClientRect().bottom - viewBottom;
  if (hidden > 0) sc.scrollBy(0, hidden);
}
// 이 요소를 실제로 스크롤하는 곳 — 책 안 화면은 금빛 테두리 안쪽 칸(.bk__reader-scroll), 아니면 창 전체
function scrollBoxOf(el){
  const s = el.closest && el.closest(".bk__reader-scroll");
  return s && /(auto|scroll)/.test(getComputedStyle(s).overflowY) ? s : window;
}

// 필사 입력칸을 절마다 하나씩 만든다. Enter를 누르면 다음 절 칸으로 넘어가고,
// 입력할 때마다 원문과 비교해 틀린 단어를 실시간으로 빨간 글씨로 보여준다.
function buildTypingArea(){
  const container = document.getElementById("typing-area-list");
  container.innerHTML = "";
  if (!openAssignment || openAssignment.done) return;

  const draft = loadDraft(openAssignment);
  const textareas = [];

  openAssignment.verses.forEach((v, i) => {
    const row = document.createElement("div");
    row.className = "verse-input-row";
    row.innerHTML = `
      <span class="verse-input-row__num">${v.verse}절</span>
      <div class="verse-input-row__main">
        <div class="verse-input-row__source">${escapeHtml(v.text)}</div>
        <div class="verse-input-row__box">
          <div class="verse-input-row__overlay" aria-hidden="true"></div>
          <textarea class="verse-input-row__textarea" rows="1" data-verse="${v.verse}"
            spellcheck="false" autocorrect="off" autocapitalize="off" autocomplete="off"></textarea>
        </div>
      </div>`;
    container.appendChild(row);

    const textarea = row.querySelector(".verse-input-row__textarea");
    const overlay = row.querySelector(".verse-input-row__overlay");
    textarea.value = draft[v.verse] || "";
    renderVerseOverlay(overlay, textarea.value, v.text, true); // 복원된 임시저장 내용은 이미 다 쓴 것으로 취급
    autoResizeVerseInput(textarea, overlay);
    preventPasteOn(textarea);

    textarea.addEventListener("input", () => {
      renderVerseOverlay(overlay, textarea.value, v.text);
      // 줄이 늘어나 칸이 커졌을 때만 잘리지 않게 따라간다 (폰: 화면 / PC: 입력 박스 안 스크롤)
      if (autoResizeVerseInput(textarea, overlay)){
        keepGrowingInputVisible(textarea);
        keepTypingRowInBox(row, false);
      }
      saveDraftVerse(openAssignment, v.verse, textarea.value);
    });

    textarea.addEventListener("focus", () => {
      showSourceVerse(i);
      revealTypingRow(row);
      // 브라우저가 커서를 따라 스스로 옮기는 스크롤이 끝난 다음에 잰다
      requestAnimationFrame(() => { if (document.activeElement === textarea) keepTypingRowInBox(row, true); });
    });

    // 칸을 벗어날 때(Enter로 다음 절 이동, 다른 곳 클릭, 제출 버튼 클릭 등)는 스페이스 없이
    // 끝난 마지막 단어도 확정해서 검사한다
    textarea.addEventListener("blur", () => {
      lastVerseBlurAt = Date.now();
      renderVerseOverlay(overlay, textarea.value, v.text, true);
    });

    textarea.addEventListener("keydown", e => {
      // 빈 칸에서 Backspace를 누르면 앞 절 칸 맨 끝으로 돌아가 이어서 지울 수 있게
      if (e.key === "Backspace" && textarea.value === "" && i > 0 && !e.isComposing){
        e.preventDefault();
        const prev = textareas[i - 1];
        prev.focus();
        prev.setSelectionRange(prev.value.length, prev.value.length);
        return;
      }
      if (e.key !== "Enter") return;
      e.preventDefault();
      const next = textareas[i + 1];
      if (next) next.focus(); else textarea.blur();
    });

    textareas.push(textarea);
  });

  if (textareas[0]) textareas[0].focus();
}

// 원문처럼 한 줄에 "절번호 내용"을 이어서 입력한 텍스트를 [{ verse, content }] 배열로 변환
// (관리자가 본문을 등록할 때 쓰는 형식 — 회원 필사 입력은 절마다 따로 입력하므로 여기엔 안 쓰임)
function parseTypedRows(text){
  return text.split("\n")
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => {
      const m = line.match(/^(\d+)\s*(.*)$/);
      return m ? { verse: Number(m[1]), content: m[2].trim() } : null;
    })
    .filter(Boolean);
}

document.getElementById("btn-submit").addEventListener("click", async () => {
  const rows = Array.from(document.querySelectorAll("#typing-area-list .verse-input-row__textarea"))
    .map(t => ({ verse: Number(t.dataset.verse), content: t.value.trim() }));
  const btn = document.getElementById("btn-submit");

  btn.disabled = true;
  try {
    const { book, chapter } = openAssignment;
    const data = await api("/submit", { method: "POST", body: { book, chapter, rows } });
    if (!data.ok){
      showAlertModal(data.message || "가감하였습니다.");
      return;
    }
    clearDraft(openAssignment);
    bibleDone.add(chapterKey(book, chapter));
    if (bibleData) bibleData.done = [...bibleDone];
    leavePilsaChapter();
    showDoneModal(`${book} ${chapter}장 필사 완료!`);
  } catch (err) {
    showAlertModal(err.message);
  } finally {
    btn.disabled = false;
  }
});

/* ===========================================================
   계시록 암기
   화면은 3단계: 전체 장(1~22장 박스) → 한 장의 절 목록(체크박스) → 한 절 보기/테스트
   =========================================================== */
let memoData = null;          // 마지막으로 불러온 /memorize 응답 { checks, startDate, startChapter, myTests … }
let memoChapterNum = null;    // 지금 열려 있는 장
let memoOpen = null;          // 지금 열려 있는 절 { chapter, verse, text }
const memoTextCache = {};     // { [장]: [{ verse, text }] } — 한 번 불러온 본문은 다시 안 부른다

function memoKey(chapter, verse){ return `${chapter}:${verse}`; }
function memoChecksOf(name){ return new Set((memoData && memoData.checks[name]) || []); }

// 그 주의 일~토 날짜와 요일별 배정 절(주말처럼 배정 없는 날은 null).
// 배정은 따로 저장하지 않고, 관리자가 정한 암기 시작일부터 한 절씩 순서대로 계산한다 (data.js getMemoVerseForDate)
function getMemoWeek(offset){
  const dates = getWeekDates(offset);
  const { startDate, startChapter } = memoData || {};
  const slots = dates.map(d => getMemoVersesForDate(d, startDate, startChapter)); // 날마다 [절…] (없으면 [])
  return { dates, slots };
}

function showMemoSection(name){
  MemoAudio.stopAll();
  // 암기 첫 화면(오른쪽 쪽)에서 장·테스트로 갈 때 — 그 쪽을 넘기고 나서 커진다
  // 암기 안에서 화면이 바뀔 때도 책장을 넘긴다 — 첫 화면으로 돌아가면 뒤로, 그 밖은 앞으로
  const cur = ["home", "chapter", "verse", "range", "review"].find(s => !elOf(`memo-${s}`).hidden);
  const memoSnap = elOf("bk").classList.contains("is-reading") && !elOf("bk").classList.contains("is-reader-wait") && cur && cur !== name && !turnPending && !viewSwitching ? captureView() : null;
  ["home", "chapter", "verse", "range", "review"].forEach(s => document.getElementById(`memo-${s}`).hidden = s !== name);
  updateReader(); // 암기 장 안(절 목록)은 오른쪽 쪽에만, 그 밖은 두 쪽을 합쳐
  if (memoSnap) scheduleTurn(memoSnap, name === "home");
}

async function renderMemo(){
  showMemoSection("home");
  const grid = document.getElementById("memo-chapter-grid");
  // 전에 받아 둔 것이 있으면 바로 그린다 — 책장을 넘기자마자 내용이 보이고, 새로 받으면 조용히 맞춘다
  const cached = !!memoData;
  if (cached){
    renderMemoHome();
    if (memoPendingChapter){ const c = memoPendingChapter; memoPendingChapter = null; openMemoChapter(c); }
  } else grid.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
  const before = cached ? JSON.stringify(memoData) : null;
  try { memoData = await api("/memorize"); }
  catch (err){ if (!cached) grid.innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`; return; }
  if (cached && JSON.stringify(memoData) === before) return; // 바뀐 게 없으면 다시 그리지 않는다 (넘긴 뒤 화면이 움찔거리지 않게)
  if (cached){ if (!document.getElementById("memo-home").hidden && !document.getElementById("view-memo").hidden) renderMemoHome(); return; }
  renderMemoHome();
  // 홈 성경책에서 암기 장을 골라 들어왔으면 바로 그 장
  if (memoPendingChapter){ const c = memoPendingChapter; memoPendingChapter = null; openMemoChapter(c); }
}

// 시험 모드면 "암기 시험", 아니면 "암기 테스트"
function updateMemoTestLabels(){
  const testName = memoReviewOn() ? "암기 시험" : "암기 테스트";
  document.getElementById("btn-memo-range-label").textContent = testName;
  document.getElementById("btn-memo-range").title = testName;
  document.getElementById("memo-range-title").textContent = testName;
  document.getElementById("btn-memo-range-start").textContent = memoReviewOn() ? "시험 시작" : "테스트 시작";
  const resultName = memoResultName();
  document.getElementById("btn-memo-review-label").textContent = resultName;
  document.getElementById("btn-memo-review").title = resultName;
}
// 결과 목록 이름 — 시험 모드면 암기 시험 기록("시험 결과"), 아니면 암기 테스트 기록("테스트 결과")만 보여준다
function memoResultName(on = memoReviewOn()){ return on ? "시험 결과" : "테스트 결과"; }

/* ---------- 1단계: 주간 박스 + 1~22장 박스 ---------- */
function renderMemoHome(){
  leaveMemoTestScreen();
  showMemoSection("home");
  // 결과 단추 — 테스트 결과(시험 모드 꺼짐)는 기록이 없어도 늘 보이고, 시험 결과는 시험·테스트 기록이 하나라도 있을 때
  document.getElementById("btn-memo-review").hidden = memoReviewOn() && !(memoData.myTests || []).length;
  updateMemoTestLabels();

  renderAllPuzzles(); // 외운 절이 바뀌면 퍼즐도
  const mine = memoChecksOf(getCurrentUser().name);
  const doneByChapter = {};
  mine.forEach(key => { const c = key.split(":")[0]; doneByChapter[c] = (doneByChapter[c] || 0) + 1; });

  const totalPct = Math.round((mine.size / REVELATION_TOTAL_VERSES) * 100);
  document.getElementById("memo-total").innerHTML =
    `<span class="memo-total__label">전체 진행</span>` +
    `<span class="memo-total__count"><b>${mine.size}</b> / ${REVELATION_TOTAL_VERSES}절</span>` +
    `<span class="memo-total__pct">${totalPct}%</span>` +
    `<span class="memo-total__bar"><i style="width:${totalPct}%"></i></span>`;

  // 이번 주에 외울 절이 들어 있는 장 — 주황 테두리
  const weekChapters = new Set(getMemoWeek(0).slots.flat().map(v => v.chapter));
  const grid = document.getElementById("memo-chapter-grid");
  grid.innerHTML = REVELATION.verses.map((count, i) => {
    const chapter = i + 1;
    const done = doneByChapter[chapter] || 0;
    const pct = Math.round((done / count) * 100);
    // 박스 전체는 그 장의 절 목록으로 들어가는 버튼, 오른쪽 위 책 아이콘은 그 장 전체 본문을 바로 띄우는 버튼
    // (버튼 안에 버튼을 넣을 수 없어서 두 버튼을 나란히 겹쳐 놓는다)
    return `
      <div class="memo-chapter-box${done === count ? " is-complete" : ""}${weekChapters.has(chapter) ? " is-week" : ""}">
        <button type="button" class="memo-chapter-box__main" data-chapter="${chapter}">
          <span class="memo-chapter-box__num">${chapter}장</span>
          <span class="memo-chapter-box__count">${done} / ${count}절</span>
          <span class="memo-chapter-box__bar"><i style="width:${pct}%"></i></span>
        </button>
        <button type="button" class="memo-chapter-box__text" data-chapter-text="${chapter}" title="${chapter}장 본문 보기" aria-label="${chapter}장 본문 보기">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 5.5C4.5 4 8 4 12 6c4-2 7.5-2 10-.5v14c-2.5-1.5-6-1.5-10 .5-4-2-7.5-2-10-.5z"/>
            <path d="M12 6v14"/>
          </svg>
        </button>
      </div>`;
  }).join("");
  grid.querySelectorAll("[data-chapter]").forEach(btn => {
    const ch = Number(btn.dataset.chapter);
    btn.addEventListener("pointerenter", () => warmMemoArt(ch));
    btn.addEventListener("pointerdown", () => warmMemoArt(ch));
    btn.addEventListener("click", () => openMemoChapterWarm(ch));
  });
  grid.querySelectorAll("[data-chapter-text]").forEach(btn =>
    btn.addEventListener("click", () => openChapterTextModal(Number(btn.dataset.chapterText))));
}


/* ---------- 암기 테스트 (장·절 범위를 골라 필사하듯 절마다 입력) ---------- */
// 지금 테스트 중인 범위 { chapter: 첫 장, parts: [{ chapter, from, to }], verses: [{ chapter, verse, text }] }
let memoRange = null;

/* 범위 고르기 — 줄마다 "계시록 [9장 1~12절]" 단추. 누르면 장 상자 → 그 장의 절 상자가 뜨고,
   처음 누른 절이 시작, 다음 누른 절이 끝 (같은 절을 두 번 누르면 그 절 하나). 0은 아직 안 고른 것.
   보통은 한 줄(한 장)이고, 장이 이어지는 날은 ＋로 다음 장 줄을 붙인다 (붙인 줄은 ×로 뺀다) */
let memoRangeParts = [{ chapter: 0, from: 0, to: 0 }];
function renderMemoRangeParts(){
  document.getElementById("memo-range-parts").innerHTML = memoRangeParts.map((p, i) => `
      <div class="memo-range__part" data-i="${i}">
        ${i === 0 ? `<span class="memo-range__lead">계시록</span>`
          : `<span class="memo-range__lead"><button type="button" class="memo-range__remove" aria-label="이 범위 빼기" title="이 범위 빼기">×</button></span>`}
        <button type="button" class="memo-range__choose${p.chapter && p.from ? "" : " is-empty"}">
          ${p.chapter && p.from ? `${p.chapter}장 ${p.from === p.to ? `${p.from}절` : `${p.from}~${p.to}절`}` : "장·절 고르기"}
        </button>
      </div>`).join("");
}
const memoRangeBox = document.getElementById("memo-range-parts");
memoRangeBox.addEventListener("click", e => {
  const rm = e.target.closest(".memo-range__remove");
  if (rm){ memoRangeParts.splice(Number(rm.closest(".memo-range__part").dataset.i), 1); renderMemoRangeParts(); return; }
  const ch = e.target.closest(".memo-range__choose");
  if (ch) openMemoPick(Number(ch.closest(".memo-range__part").dataset.i));
});
document.getElementById("btn-memo-range-add").addEventListener("click", () => {
  // 바로 앞 줄의 다음 장 절 상자를 바로 띄운다 (마지막 장 다음은 없으니 장부터)
  const last = memoRangeParts[memoRangeParts.length - 1];
  const chapter = last.chapter && last.chapter < REVELATION.verses.length ? last.chapter + 1 : 0;
  memoRangeParts.push({ chapter, from: 0, to: 0 });
  renderMemoRangeParts();
  openMemoPick(memoRangeParts.length - 1);
});

/* ----- 장·절 상자 창 ----- */
// listen: 장 전체 듣기 범위를 고를 때 { range(지금 범위|null), done(from, to) } — 장은 정해져 있어서 절만 고른다
const memoPick = { i: 0, chapter: 0, start: 0, listen: null };
const memoPickModal = document.getElementById("memo-pick-modal");
function openMemoPick(i){
  memoPick.listen = null;
  memoPick.i = i;
  memoPick.chapter = memoRangeParts[i].chapter || 0;
  memoPick.start = 0;
  memoPickModal.hidden = false;
  renderMemoPick();
}
// 장 전체 듣기 범위 — 시험 범위와 같은 절 상자 (시작 절 → 끝 절)
function openMemoListenPick(chapter, range, done){
  memoPick.listen = { range, done };
  memoPick.chapter = chapter;
  memoPick.start = 0;
  memoPickModal.hidden = false;
  renderMemoPick();
}
function closeMemoPick(){
  memoPickModal.hidden = true;
  if (memoPick.listen){ memoPick.listen = null; return; }
  // ＋로 붙였다가 아무것도 고르지 않고 닫은 줄은 뺀다
  const p = memoRangeParts[memoPick.i];
  if (memoPick.i > 0 && p && !p.from){ memoRangeParts.splice(memoPick.i, 1); renderMemoRangeParts(); }
}
function renderMemoPick(){
  const grid = document.getElementById("memo-pick-grid");
  const title = document.getElementById("memo-pick-title"), hint = document.getElementById("memo-pick-hint");
  document.getElementById("btn-memo-pick-back").hidden = !memoPick.chapter || !!memoPick.listen;
  if (!memoPick.chapter){
    title.textContent = "요한계시록";
    hint.textContent = "장을 고르세요";
    grid.innerHTML = REVELATION.verses.map((_, k) => {
      const used = memoRangeParts.some((p, j) => j !== memoPick.i && p.chapter === k + 1 && p.from);
      return `<button type="button" class="memo-pick__cell${used ? " is-used" : ""}" data-chapter="${k + 1}">${k + 1}</button>`;
    }).join("");
    return;
  }
  const count = REVELATION.verses[memoPick.chapter - 1];
  title.textContent = `요한계시록 ${memoPick.chapter}장`;
  // 시작 절을 잘못 눌렀으면 옆의 "취소"로 시작 절부터 다시 고른다
  hint.innerHTML = memoPick.start
    ? `<span><b>${memoPick.start}절</b>부터 — 끝 절을 누르세요</span><button type="button" class="memo-pick__undo" id="btn-memo-pick-undo" title="시작 절 다시 고르기">✕ 취소</button>`
    : "시작 절을 누르세요";
  const cur = memoPick.listen ? { chapter: memoPick.chapter, ...(memoPick.listen.range || {}) } : memoRangeParts[memoPick.i];
  const keep = !memoPick.start && cur.chapter === memoPick.chapter && cur.from; // 전에 고른 범위를 옅게 보여준다
  grid.innerHTML = Array.from({ length: count }, (_, k) => {
    const v = k + 1;
    const cls = memoPick.start === v ? " is-start" : keep && v >= cur.from && v <= cur.to ? " is-prev" : "";
    return `<button type="button" class="memo-pick__cell${cls}" data-verse="${v}">${v}</button>`;
  }).join("");
}
document.getElementById("memo-pick-grid").addEventListener("click", e => {
  const c = e.target.closest(".memo-pick__cell"); if (!c) return;
  if (c.dataset.chapter){ memoPick.chapter = Number(c.dataset.chapter); memoPick.start = 0; renderMemoPick(); return; }
  const v = Number(c.dataset.verse);
  if (!memoPick.start){ memoPick.start = v; renderMemoPick(); return; }
  // 두 번째로 누른 절이 끝 — 앞쪽을 눌렀으면 서로 바꾼다
  const from = Math.min(memoPick.start, v), to = Math.max(memoPick.start, v);
  const listen = memoPick.listen;
  if (!listen) Object.assign(memoRangeParts[memoPick.i], { chapter: memoPick.chapter, from, to });
  // 고른 범위를 잠깐 칠해 보여주고 닫는다
  document.querySelectorAll("#memo-pick-grid .memo-pick__cell").forEach(b => {
    const n = Number(b.dataset.verse); b.classList.toggle("is-in", n >= from && n <= to);
  });
  if (listen){
    memoPick.listen = null;
    setTimeout(() => { memoPickModal.hidden = true; listen.done(from, to); }, 220);
    return;
  }
  renderMemoRangeParts();
  setTimeout(() => { memoPickModal.hidden = true; }, 220);
});
document.getElementById("memo-pick-hint").addEventListener("click", e => {
  if (e.target.closest("#btn-memo-pick-undo")){ memoPick.start = 0; renderMemoPick(); }
});
document.getElementById("btn-memo-pick-back").addEventListener("click", () => { memoPick.chapter = 0; memoPick.start = 0; renderMemoPick(); });
document.getElementById("btn-memo-pick-close").addEventListener("click", closeMemoPick);
memoPickModal.addEventListener("click", e => { if (e.target === memoPickModal) closeMemoPick(); });
// Esc 는 절 상자만 닫는다 (듣기 범위를 고르던 중이면 뒤의 장 전체 창까지 닫히지 않게)
document.addEventListener("keydown", e => { if (e.key === "Escape" && !memoPickModal.hidden){ e.stopImmediatePropagation(); closeMemoPick(); } });

// 시험 범위 이름·절 이름 — 한 장짜리 예전 기록은 parts가 없어서 chapter/from/to로 만든다
function memoPartsOf(t){ return t.parts && t.parts.length ? t.parts : [{ chapter: t.chapter, from: t.from, to: t.to }]; }
function memoRangeLabel(parts){ return parts.map(p => `${p.chapter}장 ${p.from}~${p.to}절`).join(" + "); }
// 장 제목은 절 번호를 음수로 다룬다: -(제목 범위의 첫 절) — 그 절 바로 위에 놓인다
function memoVerseLabel(multi, chapter, verse){
  if (verse < 0) return multi ? `${chapter}장<br>제목` : "제목";
  return multi ? `${chapter}:${verse}` : `${verse}절`;
}
// 고른 범위들이 제목의 절 범위를 모두 담는지 — 그때만 그 제목도 쓴다
function memoTitleCovered(parts, chapter, title){
  for (let v = title.from; v <= title.to; v++) if (!parts.some(p => p.chapter === chapter && v >= p.from && v <= p.to)) return false;
  return true;
}
function memoChaptersOf(tests){ return [...new Set(tests.flatMap(t => memoPartsOf(t).map(p => p.chapter)))]; }

// 시험 모드인지 (켜져 있으면 제출한 시험이 기록된다)
function memoReviewOn(){ return !!(memoData && memoData.reviewOn); }
// 범위 암기 테스트 아래 버튼은 하나 — 쓰는 중에는 채점하기(시험 모드면 제출하기),
// 채점·제출을 마치면 같은 자리에서 다시하기로 바뀐다
let memoRangeFinished = false; // 이번 테스트를 채점(또는 제출)했는지 — 했으면 화면을 벗어나도 답을 지우지 않는다
function setMemoRangeAction(kind){
  const btn = document.getElementById("btn-memo-range-grade");
  btn.dataset.kind = kind;
  btn.textContent = { grade: "채점하기", submit: "제출하기", retry: "다시하기" }[kind];
  btn.hidden = false;
}
function memoRangeFreshAction(){ return memoReviewOn() ? "submit" : "grade"; }

function openMemoRange(){
  setMemoRangeAction(memoRangeFreshAction());
  memoRangeParts = [{ chapter: 0, from: 0, to: 0 }];
  renderMemoRangeParts();
  document.getElementById("memo-range-panel").hidden = true;
  memoRange = null;
  showMemoSection("range");
}

async function startMemoRange(){
  const parts = memoRangeParts.map(p => ({ ...p }));
  if (parts.some(p => !p.chapter || !p.from || !p.to)){ showAlertModal("장과 절을 선택해주세요."); return; }
  const overlap = parts.some((p, i) => parts.some((q, k) => k > i && q.chapter === p.chapter && q.from <= p.to && p.from <= q.to));
  if (overlap){ showAlertModal("같은 절이 두 번 들어 있어요.\n범위를 다시 골라 주세요."); return; }
  // 전체화면 요청은 버튼을 누른 그 순간(다른 await 전에)에 해야 브라우저가 허락한다
  if (!(await enterMemoTestScreen())) return;
  memoRangeFinished = false;
  const panel = document.getElementById("memo-range-panel");
  const list = document.getElementById("memo-range-list");
  const btn = document.getElementById("btn-memo-range-start");

  document.getElementById("memo-range-panel-title").textContent = `${REVELATION.book} ${memoRangeLabel(parts)}`;
  document.getElementById("memo-range-summary").hidden = true;
  document.getElementById("memo-range-legend").hidden = true;
  list.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
  panel.hidden = false;
  btn.disabled = true;

  // 시험 모드인지 시작할 때마다 서버에 다시 묻는다 — 암기 화면을 열어 둔 뒤에 관리자가 시험 모드를 켜면,
  // 예전에는 화면에 남아 있던 "꺼짐" 그대로 연습 채점만 하고 기록이 남지 않았다
  try {
    const [fresh] = await Promise.all([
      api("/memorize"),
      ...[...new Set(parts.map(p => p.chapter))].map(getRevelationChapterText),
    ]);
    memoData = fresh;
  }
  catch (err){ list.innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`; btn.disabled = false; return; }
  finally { btn.disabled = false; }
  setMemoRangeAction(memoRangeFreshAction());
  updateMemoTestLabels();

  const verses = [];
  for (const p of parts){
    const texts = memoTextCache[p.chapter] || [];
    // 제목이 붙은 절 범위를 모두 고르면 그 첫 절 위에 제목 칸
    const titles = memoTitlesOf(p.chapter).filter(t => memoTitleCovered(parts, p.chapter, t));
    for (let v = p.from; v <= p.to; v++){
      const title = titles.find(t => t.from === v);
      if (title) verses.push({ chapter: p.chapter, verse: -v, text: title.text });
      const found = texts.find(t => t.verse === v);
      verses.push({ chapter: p.chapter, verse: v, text: found ? found.text : null });
    }
  }
  memoRange = { chapter: parts[0].chapter, parts, verses };
  buildMemoRangeRows();
}

// 필사 입력칸과 같은 모양("N절" + 입력칸)으로 절마다 한 줄씩. 채점 결과는 각 입력칸 바로 아래에 붙는다
function buildMemoRangeRows(focusFirst = true){
  const list = document.getElementById("memo-range-list");
  list.innerHTML = "";
  list.classList.add("is-writing"); // 폰: 마지막 절도 화면 위쪽까지 올라올 수 있게 아래에 여백을 둔다 (style.css)
  const textareas = [];

  memoRange.verses.forEach((v, i) => {
    const row = document.createElement("div");
    row.className = "verse-input-row";
    row.innerHTML = `
      <span class="verse-input-row__num">${memoVerseLabel(memoRange.parts.length > 1, v.chapter, v.verse)}</span>
      <div class="verse-input-row__main">
        <div class="verse-input-row__box memo-range__box">
          <textarea class="verse-input-row__textarea memo-range__input" rows="1" data-idx="${i}"
            spellcheck="false" autocorrect="off" autocapitalize="off" autocomplete="off"
            ${v.text === null ? "disabled placeholder=\"아직 본문이 등록되지 않은 절이에요\"" : ""}></textarea>
        </div>
        <div class="memo-range__result" hidden></div>
      </div>`;
    list.appendChild(row);

    const textarea = row.querySelector("textarea");
    resizeTextareaKeepingScroll(textarea);
    preventPasteOn(textarea);
    textarea.addEventListener("input", () => {
      if (resizeTextareaKeepingScroll(textarea)) keepGrowingInputVisible(textarea);
    });
    textarea.addEventListener("blur", () => { lastVerseBlurAt = Date.now(); });
    textarea.addEventListener("focus", () => revealTypingRow(row, true));
    textarea.addEventListener("keydown", e => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const next = textareas.slice(i + 1).find(t => !t.disabled);
      // 브라우저가 제멋대로 한 번 옮기고 우리가 또 옮기면 화면이 두 번 움직인다 — 자리는 revealTypingRow만 잡는다
      if (next) next.focus({ preventScroll: true }); else textarea.blur();
    });
    textareas.push(textarea);
  });

  const first = textareas.find(t => !t.disabled);
  if (first && focusFirst) first.focus();
}

function gradeMemoRange(){
  if (!memoRange) return;
  const rows = [...document.querySelectorAll("#memo-range-list .verse-input-row")];
  const counts = { ok: 0, space: 0, wrong: 0, skipped: 0, words: 0 };

  // 채점하면 입력칸을 감추고, 그 자리에 내가 쓴 답(틀린 곳 표시)을 바로 보여준다. 맞았는지는 왼쪽 "N절" 아래
  // ⭕/❌ 로만 표시하고, 틀렸거나 띄어쓰기가 다르면 그 아래에 정답. 다시 쓰려면 "다시하기" (입력칸이 새로 만들어진다)
  memoRange.verses.forEach((v, i) => {
    const row = rows[i];
    const input = row.querySelector("textarea");
    const box = row.querySelector(".memo-range__box");
    const resultEl = row.querySelector(".memo-range__result");
    row.classList.remove("is-ok", "is-space", "is-wrong");
    if (v.text === null){ counts.skipped++; resultEl.hidden = true; return; }
    input.blur();
    box.hidden = true;
    const markNum = (pass, words) => {
      counts.words += words;
      row.querySelector(".verse-input-row__num").innerHTML = memoNumLabelHTML(memoVerseLabel(memoRange.parts.length > 1, v.chapter, v.verse), pass, words);
    };
    // 정답 상자 — "정답" 글자는 위가 아니라 왼쪽 "N절" 칸 자리에 (style.css .memo-range__answer 참고)
    const answer = html => `<div class="memo-range__answer"><span class="memo-range__answer-label">정답</span><div class="memo-result__text">${html}</div></div>`;

    if (!normalizeVerseText(input.value)){
      counts.wrong++;
      row.classList.add("is-wrong");
      markNum(false, memoWordCount(v.text));
      resultEl.innerHTML = `<div class="memo-result__text memo-range__typed is-empty"></div>${answer(escapeHtml(normalizeVerseText(v.text)))}`;
      resultEl.hidden = false;
      return;
    }

    const g = gradeMemoAnswer(input.value, v.text);
    counts[g.status]++;
    row.classList.add(`is-${g.status}`);
    markNum(g.status !== "wrong", g.wrongWords);
    const typed = `<div class="memo-result__text memo-range__typed">${g.typedHTML}</div>`;
    resultEl.innerHTML = g.status !== "wrong" ? typed : typed + answer(g.sourceHTML);
    resultEl.hidden = false;
  });
  document.getElementById("memo-range-legend").hidden = false;
  document.getElementById("memo-range-list").classList.remove("is-writing");

  const summary = document.getElementById("memo-range-summary");
  summary.innerHTML = gradedMemoSummaryHTML(counts.ok + counts.space, counts.wrong, counts.skipped, counts.words, memoRange.verses.filter(v => v.verse < 0).length);
  summary.hidden = false;
  memoRangeFinished = true;
  setMemoRangeAction("retry");
}

function resetMemoRange(focusFirst = true){
  if (!memoRange) return;
  memoRangeFinished = false;
  setMemoRangeAction(memoRangeFreshAction());
  document.getElementById("memo-range-summary").hidden = true;
  document.getElementById("memo-range-legend").hidden = true;
  buildMemoRangeRows(focusFirst);
}

/* ---------- 범위 암기 테스트는 전체화면에서만 ----------
   - 테스트를 누르면 전체화면으로 바꾼다. 전체화면을 거부하면 시작하지 않는다.
   - 채점 전에 전체화면이 풀리면(Esc, Alt+Tab 등) 테스트를 닫고 입력한 내용을 지운다.
   - 폰·태블릿: 분할 화면(갤럭시 멀티윈도우 등)이나 팝업 창처럼 화면 일부만 쓰고 있으면 시작하지 않고,
     도중에 그렇게 바뀌어도 테스트를 닫는다. (키보드가 올라와 세로가 줄어드는 건 분할 화면으로 보지 않는다)
   - 아이폰처럼 브라우저가 전체화면 기능 자체를 지원하지 않으면 전체화면 없이 진행하되, 위의 화면 크기 검사는 한다 */
const memoFullscreenSupported = !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
let memoWeEnteredFullscreen = false;
function isMemoFullscreen(){ return !!(document.fullscreenElement || document.webkitFullscreenElement); }
function isTouchDevice(){ return window.matchMedia("(hover: none) and (pointer: coarse)").matches; }

// 폰·태블릿에서 이 창이 화면 전체를 쓰고 있는지 (분할 화면/작은 창이면 false)
function memoScreenLooksFull(){
  if (!isTouchDevice()) return true; // PC는 전체화면 여부로만 판단 (확대 배율에 따라 화면 크기 값이 달라져서)
  const typing = document.activeElement && document.activeElement.classList.contains("memo-range__input");
  if (window.innerWidth < screen.width * 0.95) return false;               // 좌우로 나눈 분할 화면·팝업 창
  if (!typing && window.innerHeight < screen.height * 0.72) return false;  // 위아래로 나눈 분할 화면 (키보드 때문이 아닐 때)
  return true;
}

// 관리자가 "암기 테스트 보호"를 켜 두었는지 (기본: 켬). 끄면 전체화면·분할 화면·화면 이탈 검사를 모두 하지 않는다
function memoStrictOn(){ return !memoData || memoData.strict !== false; }

async function enterMemoTestScreen(){
  if (!memoStrictOn()) return true;
  if (memoFullscreenSupported && !isMemoFullscreen()){
    const el = document.documentElement;
    try {
      await (el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen());
      memoWeEnteredFullscreen = true;
    } catch {
      showAlertModal("암기 테스트는 전체화면에서만 볼 수 있어요.\n전체화면을 허용한 뒤 다시 눌러 주세요.");
      return false;
    }
    await new Promise(r => setTimeout(r, 400)); // 전체화면으로 바뀌며 화면 크기가 다시 잡힐 때까지
  }
  if (!memoScreenLooksFull()){
    leaveMemoTestScreen();
    showAlertModal("분할 화면이나 작은 창에서는\n암기 테스트를 볼 수 없어요.\n화면 전체로 연 뒤 다시 눌러 주세요.");
    return false;
  }
  pushMemoBackGuard();
  return true;
}

function leaveMemoTestScreen(){
  if (memoWeEnteredFullscreen && isMemoFullscreen()){
    memoWeEnteredFullscreen = false;
    const done = (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    if (done && done.catch) done.catch(() => {});
  }
  memoWeEnteredFullscreen = false;
}

// 채점 전 테스트가 진행 중인지
function memoRangeTestInProgress(){
  return !document.getElementById("memo-range").hidden && !!memoRange
    && !document.getElementById("memo-range-panel").hidden
    && !memoRangeFinished;
}

// 규칙을 어기면 테스트 창을 닫고(입력한 내용은 버림) 이유를 알려준다 — 다시 하려면 "테스트"를 새로 누른다
function abortMemoRangeTest(message){
  memoRange = null;
  document.querySelectorAll("#memo-range-list .memo-range__input").forEach(t => t.blur());
  document.getElementById("memo-range-list").innerHTML = "";
  document.getElementById("memo-range-list").classList.remove("is-engaged");
  document.getElementById("memo-range-panel").hidden = true;
  memoWipedWhileAway = false; // 따로 알림을 띄우므로 "나갔다 와서…" 알림은 겹쳐 띄우지 않는다
  showAlertModal(message);
}

/* ---------- 실수로 화면을 옮기지 않게 먼저 묻기 (테스트 보호가 켜져 있고, 채점·제출 전 시험 중일 때) ----------
   - 상단 메뉴·로그아웃·"‹ 전체 장"을 누르면 → "정말 이동할까요?" (이동하면 시험을 그만두고 내용은 지운다)
   - 전체화면이 풀리면(폰 뒤로가기 제스처·Esc 등) → "계속하기"면 다시 전체화면으로, "그만두기"면 지운다
   - 전체화면이 아닐 때 폰 뒤로가기 → 같은 질문 (시험을 시작할 때 방문 기록을 하나 더 쌓아 두고 뒤로가기를 가로챈다)
   - 새로고침·탭 닫기 → 브라우저 기본 "사이트에서 나가시겠습니까?" 창
   ※ 홈 버튼·다른 앱으로 전환·알림창 내리기처럼 브라우저 밖으로 나가는 동작은 웹페이지가 미리 알 수 없어서 묻지 못한다
     (그때는 지금처럼 나가는 순간 지우고, 돌아오면 알린다) */
const MEMO_LEAVE_MESSAGE = "시험 중이에요.\n이동하면 입력한 내용이 지워집니다.\n정말 이동할까요?";
function memoTestGuarded(){ return memoStrictOn() && memoRangeTestInProgress(); }

// 폰 뒤로가기 제스처는 "전체화면 해제"와 "뒤로가기"가 한꺼번에 올 수 있다 — 질문은 하나만 띄우고 같은 답을 함께 쓴다
let memoLeaveAsking = null;
function askMemoLeave(message, okLabel, cancelLabel){
  if (!memoLeaveAsking) memoLeaveAsking = showConfirmModal(message, okLabel, cancelLabel).finally(() => { memoLeaveAsking = null; });
  return memoLeaveAsking;
}
// "계속" — 그 사이 전체화면이 풀렸으면 다시 켠다 (단추를 누른 그 순간이라 켤 수 있다)
let memoResuming = false;
async function resumeMemoFullscreen(){
  if (memoResuming || !memoStrictOn() || !memoFullscreenSupported || isMemoFullscreen() || !memoRangeTestInProgress()) return;
  memoResuming = true;
  const el = document.documentElement;
  try {
    await (el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen());
    memoWeEnteredFullscreen = true;
  } catch {
    abortMemoRangeTest("전체화면으로 돌아가지 못해\n입력한 내용이 지워졌습니다.\n다시 하려면 테스트를 눌러 주세요.");
  } finally { memoResuming = false; }
}

// 화면을 옮겨도 되면 true — 시험 중이면 물어보고, 옮기기로 하면 시험을 그만둔다
async function confirmLeaveMemoTest(){
  if (!memoTestGuarded()) return true;
  const wasFull = isMemoFullscreen();
  if (!(await askMemoLeave(MEMO_LEAVE_MESSAGE, "이동", "계속 시험"))){
    if (wasFull) await resumeMemoFullscreen(); // 묻는 사이 전체화면이 풀렸을 때만 다시 켠다
    return false;
  }
  if (memoRangeTestInProgress()) quitMemoRangeTest();
  return true;
}
// 알림 없이 시험을 접는다 (본인이 그만두기로 했을 때)
function quitMemoRangeTest(){
  memoRange = null;
  document.querySelectorAll("#memo-range-list .memo-range__input").forEach(t => t.blur());
  document.getElementById("memo-range-list").innerHTML = "";
  document.getElementById("memo-range-list").classList.remove("is-engaged");
  document.getElementById("memo-range-panel").hidden = true;
  leaveMemoTestScreen(); // 우리가 켠 전체화면이면 끈다 (이때는 묻지 않음)
}

// 뒤로가기 가로채기 — 시험을 시작할 때 기록을 하나 쌓아 두면, 뒤로가기를 눌러도 이 페이지에 머문 채 popstate가 온다
function pushMemoBackGuard(){
  if (!memoStrictOn() || (history.state && history.state.memoTest)) return;
  history.pushState({ memoTest: true }, "");
}
window.addEventListener("popstate", async () => {
  if (!memoTestGuarded()) return;
  if (await confirmLeaveMemoTest()) renderMemoHome();
  else pushMemoBackGuard(); // 계속하면 다음 뒤로가기도 다시 가로챌 수 있게
});
window.addEventListener("beforeunload", e => {
  if (!memoTestGuarded()) return;
  e.preventDefault();
  e.returnValue = ""; // 브라우저 기본 "나가시겠습니까?" 창
});
// 새로고침 단축키(F5, Ctrl+R, Ctrl+Shift+R, 맥은 Cmd+R)는 시험 중에 아예 막는다
// (주소창 옆 새로고침 단추는 웹페이지가 막을 수 없어서 위의 "나가시겠습니까?" 창만 뜬다.
//  폰의 화면을 끌어내려 새로고침하는 동작은 style.css에서 시험 화면일 때 꺼 둔다)
document.addEventListener("keydown", e => {
  const reload = e.key === "F5" || ((e.ctrlKey || e.metaKey) && (e.key === "r" || e.key === "R"));
  if (!reload || !memoTestGuarded()) return;
  e.preventDefault();
  showAlertModal("시험 중에는 새로고침할 수 없어요.");
});

async function onMemoFullscreenChange(){
  if (isMemoFullscreen()) return;
  const wasOurs = memoWeEnteredFullscreen;
  memoWeEnteredFullscreen = false;
  if (!memoFullscreenSupported || !wasOurs || !memoTestGuarded()) return;
  const quit = await askMemoLeave("전체화면이 해제됐어요.\n시험을 그만두면 입력한 내용이 지워집니다.\n그만둘까요?", "그만두기", "계속하기");
  if (!memoRangeTestInProgress()) return; // 같은 질문을 다른 쪽(뒤로가기)에서 이미 처리했으면
  if (quit) quitMemoRangeTest();
  else await resumeMemoFullscreen();
}
document.addEventListener("fullscreenchange", onMemoFullscreenChange);
document.addEventListener("webkitfullscreenchange", onMemoFullscreenChange);

// 폰·태블릿: 테스트 도중 분할 화면으로 바뀌는지 — 키보드가 올라오고 내려가는 동안의 크기 변화는
// 잠깐 기다렸다가(0.7초) 그래도 화면 일부만 쓰고 있으면 분할 화면으로 본다
let memoResizeTimer = null;
window.addEventListener("resize", () => {
  if (!isTouchDevice()) return;
  clearTimeout(memoResizeTimer);
  memoResizeTimer = setTimeout(() => {
    if (memoStrictOn() && memoRangeTestInProgress() && !memoScreenLooksFull()){
      abortMemoRangeTest("분할 화면으로 바뀌어\n입력한 내용이 지워졌습니다.\n화면 전체로 연 뒤 다시 테스트를 눌러 주세요.");
    }
  }, 700);
});

// 범위 암기 테스트 중에 다른 화면(다른 앱·탭)으로 나가면 입력한 내용을 바로 지운다 (한 절 테스트는 지우지 않음) — 나가서 본문을 보고
// 돌아와 베끼지 못하게. 돌아오면 지웠다는 걸 알려준다. (채점한 뒤에는 이미 정답이 보이는 상태라 그대로 둔다)
let memoWipedWhileAway = false;
function wipeMemoAnswersOnLeave(){
  if (!memoStrictOn()) return;
  let wiped = false;

  // 범위 암기 테스트 — 채점 전에 입력칸에 쓴 게 하나라도 있으면 전부 비운다
  // (이미 채점했으면 정답이 다 보이는 상태라 결과를 그대로 둔다 — "다시하기"를 누르면 다시 지우는 대상)
  if (!document.getElementById("memo-range").hidden && memoRange && !memoRangeFinished){
    const inputs = [...document.querySelectorAll("#memo-range-list .memo-range__input")];
    if (inputs.some(t => t.value.trim())){
      inputs.forEach(t => t.blur());
      resetMemoRange(false); // 돌아왔을 때 키보드가 저절로 올라오지 않게 첫 칸에 커서를 두지 않는다
      wiped = true;
    }
  }

  if (wiped) memoWipedWhileAway = true;
}
function noticeMemoWipedOnReturn(){
  if (!memoWipedWhileAway) return;
  memoWipedWhileAway = false;
  showAlertModal("다른 화면으로 나갔다 와서\n입력한 내용이 지워졌습니다.\n처음부터 다시 입력 바랍니다.");
}
// 나가는 순간: 폰에서 다른 앱으로 가거나 브라우저 탭을 바꾸면 visibilitychange(hidden),
// PC에서 Alt+Tab 등으로 다른 창을 보면 페이지는 그대로 "보이는" 상태라 visibilitychange가 안 오므로 창 blur로도 잡는다
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") wipeMemoAnswersOnLeave();
  else noticeMemoWipedOnReturn();
});
window.addEventListener("blur", wipeMemoAnswersOnLeave);
window.addEventListener("focus", noticeMemoWipedOnReturn);
window.addEventListener("pagehide", wipeMemoAnswersOnLeave);

document.getElementById("btn-memo-range").addEventListener("click", openMemoRange);
document.getElementById("btn-memo-puzzle").addEventListener("click", openMemoPuzzleView);
// 절 화면(좁은 화면)의 퍼즐 단추 — 지금 펼친 장의 퍼즐 그림
document.getElementById("btn-memo-chapter-puzzle").addEventListener("click", () => {
  if (memoChapterNum){
    const pzNext = memoChapterNum === memoMissionChapter() ? null : memoChapterNum;
    if (pzChapter !== pzNext){ pzChapter = pzNext; renderAllPuzzles(); }
  }
  openMemoPuzzleView();
});
document.getElementById("btn-memo-range-back").addEventListener("click", async () => { if (await confirmLeaveMemoTest()) renderMemoHome(); });
document.getElementById("btn-memo-range-start").addEventListener("click", startMemoRange);
document.getElementById("btn-memo-range-grade").addEventListener("click", async e => {
  const kind = e.currentTarget.dataset.kind;
  if (kind === "retry"){
    // 다시하기도 새 테스트라서, 채점 뒤에 전체화면을 빠져나왔다면 다시 전체화면으로 바꾼 뒤 시작한다
    if (!memoRange || !(await enterMemoTestScreen())) return;
    resetMemoRange();
    return;
  }
  if (kind === "submit"){
    if (await showConfirmModal("정말 제출할까요?", "제출")) submitMemoRange();
    return;
  }
  if (await showConfirmModal("정말 채점할까요?", "채점")) practiceMemoRange();
});

// 쓴 답을 서버에 기록 — kind: "exam"(암기 시험 → 시험 결과) | "practice"(암기 테스트 → 테스트 결과)
function memoRangeRecordBody(kind){
  const inputs = [...document.querySelectorAll("#memo-range-list .memo-range__input")];
  const multi = memoRange.parts.length > 1;
  const answers = memoRange.verses
    .map((v, i) => ({ ...(multi ? { chapter: v.chapter } : {}), verse: v.verse, text: v.text === null ? null : inputs[i].value }))
    .filter(a => a.text !== null);
  const first = memoRange.parts[0];
  return { action: "submitTest", kind, chapter: first.chapter, from: first.from, to: first.to, ...(multi ? { parts: memoRange.parts } : {}), answers };
}

// 시험 모드가 꺼져 있을 때: 바로 채점해 보여주고, 그 결과를 "테스트 결과"에 기록한다
async function practiceMemoRange(){
  if (!memoRange) return;
  const body = memoRangeRecordBody("practice"); // 채점하면 입력칸이 감춰지므로 먼저 답을 모은다
  gradeMemoRange();
  try { await api("/memorize", { method: "POST", body }); }
  catch (err) { showAlertModal(`채점은 했지만 기록을 남기지 못했어요.\n${err.message}`); return; }
  memoData.myTests = [{}, ...(memoData.myTests || [])]; // 홈의 "테스트 결과" 단추가 바로 보이게
}

// 시험 모드: 쓴 답을 "시험 결과"에 기록하고, 그 자리에서 바로 채점 결과를 보여준다
async function submitMemoRange(){
  if (!memoRange) return;
  const btn = document.getElementById("btn-memo-range-grade");
  btn.disabled = true;
  try {
    await api("/memorize", { method: "POST", body: memoRangeRecordBody("exam") });
  } catch (err) {
    showAlertModal(err.message);
    btn.disabled = false;
    return;
  }
  btn.disabled = false;
  gradeMemoRange(); // 채점 결과를 바로 보여주고 "다시하기"로 바뀐다
  memoData.myTests = [{}, ...(memoData.myTests || [])]; // 홈의 "시험 결과" 단추가 바로 보이게 (목록은 열 때 새로 불러온다)
}
function showDoneModal(message){
  document.getElementById("done-modal-message").textContent = message;
  document.getElementById("done-modal").hidden = false;
}
function closeDoneModal(){
  document.getElementById("done-modal").hidden = true;
}
document.getElementById("btn-close-done").addEventListener("click", closeDoneModal);
document.addEventListener("keydown", e => { if (e.key === "Escape") closeDoneModal(); });

/* ---------- 시험 결과 (내 시험) ---------- */
let memoReviewTests = [], memoReviewAll = [], memoReviewKind = "exam";
// 홈에서 들어오면 지금 모드 쪽(시험 결과/테스트 결과)부터, 새로고침은 보던 쪽 그대로
async function openMemoReview(e){
  const fromHome = !(e && e.currentTarget && e.currentTarget.id === "btn-memo-review-refresh");
  document.getElementById("btn-memo-review-switch").hidden = false;
  showMemoSection("review");
  document.getElementById("memo-review-detail").hidden = true;
  document.getElementById("btn-memo-review-refresh").hidden = false;
  document.getElementById("btn-memo-review-back").textContent = "‹ 전체 장";
  if (fromHome) memoReviewKind = memoReviewOn() ? "exam" : "practice";
  setMemoReviewKindUI();
  const list = document.getElementById("memo-review-list");
  list.hidden = false;
  list.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
  try {
    memoReviewAll = (memoData = await api("/memorize")).myTests || [];
  } catch (err){ list.innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`; return; }
  if (fromHome) memoReviewKind = memoReviewOn() ? "exam" : "practice"; // 그사이 모드가 바뀌었을 수 있다
  renderMemoReviewList();
}
function setMemoReviewKindUI(){
  document.getElementById("memo-review-title").textContent = memoResultName(memoReviewKind === "exam");
  // 단추에는 바꿔 갈 쪽 이름
  const sw = document.getElementById("btn-memo-review-switch");
  sw.textContent = memoReviewKind === "exam" ? "테스트" : "시험";
  sw.title = `${memoResultName(memoReviewKind !== "exam")} 보기`;
}
document.getElementById("btn-memo-review-switch").addEventListener("click", () => {
  memoReviewKind = memoReviewKind === "exam" ? "practice" : "exam";
  renderMemoReviewList();
});
async function renderMemoReviewList(){
  setMemoReviewKindUI();
  const list = document.getElementById("memo-review-list");
  const kind = memoReviewKind;
  memoReviewTests = memoReviewAll.filter(t => t.kind === kind);
  if (!memoReviewTests.length){ list.innerHTML = `<p class="form-note">아직 ${memoKindName(kind)} 기록이 없어요.</p>`; return; }

  // 목록에 맞은/틀린 개수까지 보여주려면 본문이 필요하다 — 나오는 장들을 한 번씩만 불러온다
  await Promise.all(memoChaptersOf(memoReviewTests).map(c => getRevelationChapterText(c).catch(() => [])));
  if (kind !== memoReviewKind) return; // 불러오는 사이에 다른 쪽을 골랐다

  list.innerHTML = memoReviewTests.map((t, i) => {
    const { words } = scoreMemoTest(t);
    const when = new Date(t.at);
    const whenText = isNaN(when) ? "" : `${when.getMonth() + 1}월 ${when.getDate()}일 ${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
    return `
      <button type="button" class="memo-review-item memo-review-item--mine" data-idx="${i}">
        <span class="memo-review-item__name">${memoRangeLabel(memoPartsOf(t))}<span class="memo-review-item__date">${whenText}</span></span>
        <span class="memo-review-item__score">오답 ${words}개</span>
      </button>`;
  }).join("");
  list.querySelectorAll("[data-idx]").forEach(b => b.addEventListener("click", () => openMemoReviewDetail(Number(b.dataset.idx))));
}

// 시험에 든 절을 차례로 — { chapter, verse, src(본문, 없으면 undefined), answer(쓴 답, 없으면 undefined) }
// (예전 한 장짜리 기록의 답에는 장 번호가 없어서 그 시험의 장으로 본다)
function memoTestVerses(t){
  const out = [];
  for (const p of memoPartsOf(t)){
    const texts = memoTextCache[p.chapter] || [];
    for (let v = p.from; v <= p.to; v++){
      // 제목 칸이 있던 시험만 (제목을 넣기 전에 친 기록은 그대로)
      const title = memoTitlesOf(p.chapter).find(x => x.from === v);
      const typed = title && t.answers.find(a => a.verse === -v && (a.chapter || t.chapter) === p.chapter);
      if (typed) out.push({ chapter: p.chapter, verse: -v, src: { verse: -v, text: title.text }, answer: typed });
      out.push({ chapter: p.chapter, verse: v, src: texts.find(x => x.verse === v),
        answer: t.answers.find(a => a.verse === v && (a.chapter || t.chapter) === p.chapter) });
    }
  }
  return out;
}
// 비워 둔 절의 오답 수 = 원문 단어 수
function memoWordCount(text){ return normalizeVerseText(text).split(" ").filter(Boolean).length; }
// 절 번호 옆 표시: 맞으면 동그라미, 틀리면 X와 그 절의 오답 수
function memoNumLabelHTML(label, pass, words){
  return `<span class="memo-range__numlabel">${label}<span class="memo-range__mark ${pass ? "is-pass" : "is-fail"}" role="img" aria-label="${pass ? "맞음" : "틀림"}"></span>${words ? `<small class="memo-range__wn">오답 ${words}</small>` : ""}</span>`;
}
// 결과 요약 — 오답은 띄어쓰기로 나눈 단어 단위로 센다
function gradedMemoSummaryHTML(ok, wrong, skipped, words, titles = 0){
  const verses = ok + wrong - titles;
  return `<b>오답 ${words}개</b> <span class="memo-range__sub">(${titles > 1 ? `제목 ${titles}개와 ` : titles ? "제목과 " : ""}${verses}개 절 중 ⭕ ${ok} · ❌ ${wrong})</span>${skipped ? ` · 본문 미등록 ${skipped}개` : ""}`;
}
// 한 사람의 테스트를 채점 — 띄어쓰기만 다른 건 통과, 비워 둔 절은 오답, 본문 미등록 절은 빼고 센다
function scoreMemoTest(t){
  let ok = 0, wrong = 0, words = 0;
  for (const { src, answer: a } of memoTestVerses(t)){
    if (!src) continue;
    if (!a || !normalizeVerseText(a.text)){ wrong++; words += memoWordCount(src.text); continue; }
    const g = gradeMemoAnswer(a.text, src.text);
    if (g.status === "wrong") wrong++; else ok++;
    words += g.wrongWords;
  }
  return { ok, wrong, words };
}

// 제출된 테스트 하나를 채점된 모습으로: "N절" 위 빨간 동그라미/X, 쓴 답(틀린 곳 표시), 틀리면 정답
function renderGradedMemoTest(t){
  const answerBox = html => `<div class="memo-range__answer"><span class="memo-range__answer-label">정답</span><div class="memo-result__text">${html}</div></div>`;
  const multi = memoPartsOf(t).length > 1;
  let ok = 0, wrong = 0, skipped = 0, words = 0, titles = 0;
  const rows = [];
  for (const { chapter, verse: v, src, answer: a } of memoTestVerses(t)){
    if (!src){ skipped++; continue; }
    if (v < 0) titles++;
    let pass, status, body, n;
    if (!a || !normalizeVerseText(a.text)){
      pass = false; status = "wrong"; n = memoWordCount(src.text);
      body = `<div class="memo-result__text memo-range__typed is-empty"></div>${answerBox(escapeHtml(normalizeVerseText(src.text)))}`;
    } else {
      const g = gradeMemoAnswer(a.text, src.text);
      pass = g.status !== "wrong"; status = g.status; n = g.wrongWords;
      const typed = `<div class="memo-result__text memo-range__typed">${g.typedHTML}</div>`;
      body = g.status !== "wrong" ? typed : typed + answerBox(g.sourceHTML);
    }
    if (pass) ok++; else wrong++;
    words += n;
    rows.push(`
      <div class="verse-input-row is-${status}">
        <span class="verse-input-row__num">${memoNumLabelHTML(memoVerseLabel(multi, chapter, v), pass, n)}</span>
        <div class="verse-input-row__main"><div class="memo-range__result">${body}</div></div>
      </div>`);
  }
  return { rowsHTML: rows.join(""), ok, wrong, skipped, words, titles };
}

let memoReviewOpenIdx = -1;
function openMemoReviewDetail(idx){
  const t = memoReviewTests[idx];
  document.getElementById("memo-review-list").hidden = true;
  document.getElementById("memo-review-detail").hidden = false;
  document.getElementById("btn-memo-review-refresh").hidden = true;
  document.getElementById("btn-memo-review-switch").hidden = true;
  document.getElementById("memo-review-title").textContent = memoResultName(memoReviewKind === "exam");
  document.getElementById("btn-memo-review-back").textContent = "‹ 목록";
  document.getElementById("memo-review-detail-title").textContent = `${REVELATION.book} ${memoRangeLabel(memoPartsOf(t))}`;

  const { rowsHTML, ok, wrong, skipped, words, titles } = renderGradedMemoTest(t);
  memoReviewOpenIdx = idx;
  document.getElementById("memo-review-rows").innerHTML = rowsHTML;
  document.getElementById("memo-review-summary").innerHTML = gradedMemoSummaryHTML(ok, wrong, skipped, words, titles);
  window.scrollTo(0, 0);
}

document.getElementById("btn-memo-review").addEventListener("click", openMemoReview);
document.getElementById("btn-memo-review-refresh").addEventListener("click", openMemoReview);

document.getElementById("btn-memo-review-back").addEventListener("click", () => {
  if (!document.getElementById("memo-review-detail").hidden){
    document.getElementById("memo-review-detail").hidden = true;
    document.getElementById("memo-review-list").hidden = false;
    document.getElementById("memo-review-title").textContent = memoResultName(memoReviewKind === "exam");
    document.getElementById("btn-memo-review-switch").hidden = false;
    document.getElementById("btn-memo-review-back").textContent = "‹ 전체 장";
    return;
  }
  renderMemoHome();
});

/* ---------- 2단계: 한 장의 절 목록 ---------- */
// 장 그림을 미리 받아 둔다 — 장을 누를 때 넘기는 종이에 그림이 바로 보이게 (처음 보는 그림이면 받는 사이 예전 그림·빈 쪽이 비쳤다)
const memoArtWarm = {};
function warmMemoArt(ch){
  const u = memoArtOf(ch).plain; if (!u || memoArtWarm[u]) return memoArtWarm[u];
  const img = new Image(); img.src = new URL(u, location.origin).href;
  memoArtWarm[u] = (img.decode ? img.decode() : Promise.resolve()).catch(() => {});
  return memoArtWarm[u];
}
// 장 박스에 마우스를 대거나 누르기 시작할 때 그 장 그림을 받기 시작하고, 누르면 잠깐(최대 0.5초) 기다렸다 넘긴다
async function openMemoChapterWarm(chapter){
  const p = warmMemoArt(chapter);
  if (p) await Promise.race([p, new Promise(r => setTimeout(r, 500))]);
  openMemoChapter(chapter);
}
function openMemoChapter(chapter){
  memoChapterNum = chapter;
  memoOpen = null;
  // 왼쪽 쪽 퍼즐을 먼저 그 장 그림으로 바꿔 둔다 — 넘기는 종이 뒷면(새 왼쪽 쪽)에 처음부터 그 장 그림이 보이게.
  // (넓은 화면 첫 화면은 두 쪽을 덮고 있어서, 왼쪽 쪽을 먼저 바꿔도 넘기기 전 모습에는 안 찍힌다)
  const pzNext = chapter === memoMissionChapter() ? null : chapter;
  if (pzChapter !== pzNext){ pzChapter = pzNext; renderAllPuzzles(); }
  renderMemoChapter();
  showMemoSection("chapter");
}

// 장 전체 본문 창 — 필사 원문과 같은 모양("N절" + 본문)으로 한 장을 통째로 보여준다
let chapterTextOpenFor = null; // 불러오는 사이에 창을 닫거나 다른 장을 열었는지 확인용
async function openChapterTextModal(chapter){
  const modal = document.getElementById("chapter-text-modal");
  const body = document.getElementById("chapter-text-body");
  chapterTextOpenFor = chapter;
  chapterAudio.stop();
  chapterAudio.refresh();
  document.getElementById("chapter-text-title").textContent = `${REVELATION.book} ${chapter}장`;
  body.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
  modal.hidden = false;
  body.scrollTop = 0;

  let texts;
  try { texts = await getRevelationChapterText(chapter); }
  catch (err){ if (chapterTextOpenFor === chapter) body.innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`; return; }
  if (chapterTextOpenFor !== chapter || modal.hidden) return;

  body.innerHTML = Array.from({ length: REVELATION.verses[chapter - 1] }, (_, i) => {
    const found = texts.find(t => t.verse === i + 1);
    return `
      <div class="source-row${found ? " is-playable" : ""}" data-verse="${i + 1}"${found ? ` title="${i + 1}절부터 듣기"` : ""}>
        <span class="verse-input-row__num">${i + 1}절</span>
        <div class="source-row__text${found ? "" : " is-missing"}">${found ? escapeHtml(found.text) : "아직 본문이 등록되지 않았어요"}</div>
      </div>`;
  }).join("");
}
// 장 전체 듣기 — 본문이 등록된 절만 차례로 읽는다
const chapterTextVerses = () => Array.from(document.querySelectorAll("#chapter-text-body .source-row.is-playable"), r => Number(r.dataset.verse));
const chapterAudio = MemoAudio.mount(document.getElementById("chapter-text-audio"), "chapter",
  () => chapterTextOpenFor && { chapter: chapterTextOpenFor, verses: chapterTextVerses() },
  verse => {
    const body = document.getElementById("chapter-text-body");
    body.querySelectorAll(".source-row.is-playing").forEach(r => r.classList.remove("is-playing"));
    const row = verse && body.querySelector(`.source-row[data-verse="${verse}"]`);
    if (row){
      row.classList.add("is-playing");
      // 읽는 줄이 창 밖이면 보이게 (창 안에서만 굴린다)
      const top = row.offsetTop - body.offsetTop, bottom = top + row.offsetHeight;
      if (top < body.scrollTop || bottom > body.scrollTop + body.clientHeight)
        body.scrollTo({ top: Math.max(0, top - 12), behavior: "smooth" });
    }
  }, document.getElementById("chapter-text-play-slot"), true, // 제목 오른쪽 — 창 맨 위라 설정 상자는 아래로 연다
  openMemoListenPick); // 듣기 범위도 시험 범위처럼 절 상자에서 고른다
// 절을 누르면 그 절부터 읽는다
document.getElementById("chapter-text-body").addEventListener("click", e => {
  const row = e.target.closest(".source-row.is-playable");
  if (!row || !chapterTextOpenFor) return;
  const verses = chapterTextVerses();
  chapterAudio.playFrom(chapterTextOpenFor, verses, verses.indexOf(Number(row.dataset.verse)));
});

function closeChapterTextModal(){
  chapterAudio.stop();
  chapterTextOpenFor = null;
  document.getElementById("chapter-text-modal").hidden = true;
}
document.getElementById("btn-close-chapter-text").addEventListener("click", closeChapterTextModal);
document.getElementById("chapter-text-modal").addEventListener("click", e => {
  if (e.target.id === "chapter-text-modal") closeChapterTextModal();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !document.getElementById("chapter-text-modal").hidden) closeChapterTextModal();
});

function renderMemoChapter(){
  const chapter = memoChapterNum;
  const count = REVELATION.verses[chapter - 1];
  const mine = memoChecksOf(getCurrentUser().name);
  const thisWeek = new Set(getMemoWeek(0).slots.flat().map(s => memoKey(s.chapter, s.verse)));

  let doneCount = 0;
  const html = Array.from({ length: count }, (_, i) => {
    const verse = i + 1;
    const key = memoKey(chapter, verse);
    const done = mine.has(key);
    if (done) doneCount++;
    return `
      <div class="memo-verse-item${done ? " is-done" : ""}${thisWeek.has(key) ? " is-week" : ""}">
        <button type="button" class="memo-verse-item__btn" data-verse="${verse}" aria-label="${verse}절${done ? " (암기 완료)" : ""}">${verse}</button>
      </div>`;
  }).join("");

  document.getElementById("memo-chapter-title").textContent = `${REVELATION.book} ${chapter}장`;
  document.getElementById("memo-chapter-count").textContent = `${doneCount} / ${count}절`;
  const sub = document.getElementById("memo-chapter-subtitle");
  const titles = memoTitlesOf(chapter);
  sub.innerHTML = titles.map(t => `<span>${escapeHtml(t.text)}</span>`).join("");
  sub.hidden = !titles.length;
  const list = document.getElementById("memo-verse-list");
  list.innerHTML = html;

  // 완료 표시는 절 화면 안의 "암기 완료"에서만 한다 — 목록 칸은 장 칸처럼 완료되면 금빛으로 바뀐다
  list.querySelectorAll(".memo-verse-item__btn").forEach(btn =>
    btn.addEventListener("click", () => openMemoVerse(chapter, Number(btn.dataset.verse))));
}

// 화면에는 먼저 반영하고 서버에 저장한다 — 저장에 실패하면 되돌리고 알려준다
async function setMemoCheck(chapter, verse, done){
  const name = getCurrentUser().name;
  const key = memoKey(chapter, verse);
  const apply = on => {
    const set = memoChecksOf(name);
    if (on) set.add(key); else set.delete(key);
    memoData.checks[name] = [...set];
  };
  apply(done); renderTabBadges();
  try {
    await api("/memorize", { method: "POST", body: { action: "check", chapter, verse, done } });
    return true;
  } catch (err) {
    apply(!done); renderTabBadges();
    showAlertModal(err.message);
    return false;
  }
}

document.getElementById("btn-memo-back-home").addEventListener("click", renderMemoHome);

/* ---------- 3단계: 한 절 보기 / 가리고 테스트 ---------- */
async function getRevelationChapterText(chapter){
  if (memoTextCache[chapter]) return memoTextCache[chapter];
  const data = await api(`/chapters?book=${encodeURIComponent(REVELATION.book)}&chapter=${chapter}`);
  if (data.verses.length) memoTextCache[chapter] = data.verses; // 아직 등록 전이면 나중에 다시 조회하게 캐시하지 않음
  return data.verses;
}

// startMode: 본문을 불러온 뒤 처음 보여줄 상태 (기본은 본문 보기 — "바로 테스트"로 넘길 때는 "test")
async function openMemoVerse(chapter, verse, startMode){
  verseAudio.stop();
  verseAudio.refresh();
  memoChapterNum = chapter;
  updateMemoVerseNav(chapter, verse);
  const open = memoOpen = { chapter, verse, text: "" };
  const textEl = document.getElementById("memo-verse-text");

  document.getElementById("memo-verse-title").textContent = `${REVELATION.book} ${chapter}장 ${verse}절`;
  document.getElementById("memo-verse-check").checked =
    memoChecksOf(getCurrentUser().name).has(memoKey(chapter, verse));
  textEl.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
  setMemoMode("none");
  showMemoSection("verse");

  let verses;
  try { verses = await getRevelationChapterText(chapter); }
  catch (err){
    if (memoOpen === open) textEl.innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`;
    return;
  }
  if (memoOpen !== open) return; // 불러오는 사이에 다른 절/화면으로 이동함

  const found = verses.find(v => v.verse === verse);
  if (!found){
    textEl.innerHTML = `<p class="form-note">아직 관리자가 이 절의 본문을 등록하지 않았어요.</p>`;
    return;
  }
  open.text = found.text;
  textEl.textContent = found.text;
  setMemoMode(startMode || "view");
}

// 이전/다음 절 버튼 — 같은 장 안에서만. 없는 쪽 버튼은 자리는 그대로 두고 감춰서(visibility)
// 남은 버튼이 좌우로 움직이지 않게 한다
// 이 절 듣기
const verseAudio = MemoAudio.mount(document.getElementById("memo-verse-audio"), "verse",
  () => memoOpen && memoOpen.text && { chapter: memoOpen.chapter, verses: [memoOpen.verse] },
  null, document.getElementById("memo-verse-play-slot"));

function updateMemoVerseNav(chapter, verse){
  const last = REVELATION.verses[chapter - 1];
  const prev = document.getElementById("btn-memo-prev"), next = document.getElementById("btn-memo-next");
  prev.textContent = `‹ ${verse - 1}절`;
  next.textContent = `${verse + 1}절 ›`;
  prev.style.visibility = verse > 1 ? "visible" : "hidden";
  next.style.visibility = verse < last ? "visible" : "hidden";
}
// "바로 테스트": 테스트 중(가리고 쓰는 중이거나 채점 결과를 보는 중)에 앞·뒤 절로 넘기면 본문을 한 번도
// 보여주지 않고 곧바로 가린 상태로 연다. 원치 않는 사람도 있어서 켜고 끌 수 있게 하고, 선택은 기기에 저장한다 (기본: 켬)
const MEMO_KEEP_TEST_KEY = "pilsa_memo_keep_test";
function memoKeepTestOn(){
  try { return localStorage.getItem(MEMO_KEEP_TEST_KEY) !== "0"; } catch { return true; }
}
(function initMemoKeepTest(){
  const cb = document.getElementById("memo-keep-test");
  cb.checked = memoKeepTestOn();
  cb.addEventListener("change", () => {
    try { localStorage.setItem(MEMO_KEEP_TEST_KEY, cb.checked ? "1" : "0"); } catch { /* 저장 안 되는 브라우저면 이번 방문에만 */ }
  });
})();

function moveMemoVerse(delta){
  if (!memoOpen) return;
  const verse = memoOpen.verse + delta;
  if (verse < 1 || verse > REVELATION.verses[memoOpen.chapter - 1]) return;
  const testing = memoMode === "test" || memoMode === "result";
  openMemoVerse(memoOpen.chapter, verse, testing && document.getElementById("memo-keep-test").checked ? "test" : "view");
}
document.getElementById("btn-memo-prev").addEventListener("click", () => moveMemoVerse(-1));
document.getElementById("btn-memo-next").addEventListener("click", () => moveMemoVerse(1));

// none: 본문 없음(불러오는 중/미등록) · view: 본문 보기 · test: 가리고 입력 · result: 채점 결과
let memoMode = "none"; // 한 절 화면의 지금 상태 (setMemoMode 참고)
function setMemoMode(mode){
  memoMode = mode;
  const hidden = mode === "test" || mode === "result";
  // 테스트 중에는 본문 자리를 입력창이 차지한다 (폰·넓은 화면 모두 — "말씀을 덮어 두었어요" 덮개는 쓰지 않음)
  const text = document.getElementById("memo-verse-text"), cover = false;
  // 입력창 높이를 본문 상자와 똑같이 — 숨기기 전에(숨겨져 있었으면 잠깐 꺼내) 본문 상자 높이를 잰다
  if (mode === "test"){
    text.hidden = false;
    const h = text.offsetHeight, input = document.getElementById("memo-test-input");
    if (h) { input.style.height = h + "px"; input.style.minHeight = "0"; }
  }
  text.hidden = hidden && !cover;
  text.classList.toggle("is-covered", cover);
  text.setAttribute("aria-hidden", cover ? "true" : "false");
  document.getElementById("memo-verse-audio").hidden = mode !== "view"; // 테스트 중에는 듣기 막대·버튼을 감추고 멈춘다
  document.getElementById("memo-verse-play-slot").hidden = mode !== "view";
  if (mode !== "view") verseAudio.stop();
  document.getElementById("memo-test").hidden = mode !== "test";
  document.getElementById("memo-result").hidden = mode !== "result";
  document.getElementById("btn-memo-hide").hidden = mode !== "view";
  document.getElementById("btn-memo-grade").hidden = mode !== "test";
  document.getElementById("btn-memo-retry").hidden = mode !== "result";
  document.getElementById("btn-memo-show").hidden = !hidden;
  if (mode === "test"){
    const input = document.getElementById("memo-test-input");
    input.value = "";
    input.focus();
  }
}

// 두 문자열을 글자 단위로 맞춰 본다(LCS) — 양쪽에서 서로 짝이 맞은 글자만 true.
// 필사처럼 어절 단위로 보면 한 글자만 틀려도 단어 전체가 빨개지고, 자리(index)만 비교하면
// 한 글자 빠뜨렸을 때 그 뒤가 전부 틀린 걸로 나와서, 실제로 다른 글자만 짚어주기 위함
function diffChars(a, b){
  const A = Array.from(a), B = Array.from(b);
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1)); // dp[i][j] = A[i:]와 B[j:]의 LCS 길이
  for (let i = n - 1; i >= 0; i--){
    for (let j = m - 1; j >= 0; j--){
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const aKeep = new Array(n).fill(false), bKeep = new Array(m).fill(false);
  let i = 0, j = 0;
  while (i < n && j < m){
    if (A[i] === B[j]){ aKeep[i++] = true; bKeep[j++] = true; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return { aKeep, bKeep };
}

// 띄어쓰기로 나눈 단어 단위로 맞춰 본다 — 한 글자라도 다르면 그 단어 전체를 빨갛게.
// 짝이 안 맞은 단어 묶음끼리 띄어쓰기만 다르면(붙여 보면 같으면) 내가 쓴 글 안에서 띄어쓰기 자리만 주황으로 짚는다
// (붙여야 하는 곳은 공백 칸이 주황, 띄어야 하는 곳은 글자 사이에 주황 세로줄)
function spacingMarksHTML(tg, sg){
  const cuts = words => { const set = new Set(); let n = 0; words.slice(0, -1).forEach(w => set.add(n += Array.from(w).length)); return set; };
  const tCut = cuts(tg), sCut = cuts(sg);
  const chars = Array.from(tg.join(""));
  let out = "";
  chars.forEach((ch, k) => {
    if (k){
      if (tCut.has(k) && sCut.has(k)) out += " ";
      else if (tCut.has(k)) out += '<span class="is-space"> </span>';
      else if (sCut.has(k)) out += '<span class="is-space-need" aria-label="띄어쓰기"></span>';
    }
    out += escapeHtml(ch);
  });
  return out;
}
function diffWords(typed, source){
  const tw = typed.split(/\s+/).filter(Boolean), sw = source.split(/\s+/).filter(Boolean);
  const { aKeep, bKeep } = diffChars(tw, sw); // 배열도 그대로 받아 단어끼리 비교
  const tOut = [], sOut = [];
  const red = w => '<span class="is-wrong">' + escapeHtml(w) + "</span>";
  let wrongWords = 0; // 오답 수 — 같은 자리에서 틀린 묶음마다 정답(원문) 쪽 단어 수. 원문에 없는 단어를 더 쓴 자리만 내 글 쪽 단어 수
  let i = 0, j = 0;
  while (i < tw.length || j < sw.length){
    const ti = i, sj = j;
    while (i < tw.length && !aKeep[i]) i++;
    while (j < sw.length && !bKeep[j]) j++;
    const tg = tw.slice(ti, i), sg = sw.slice(sj, j);
    if (tg.length && sg.length && tg.join("") === sg.join("")){
      tOut.push(spacingMarksHTML(tg, sg));
      sOut.push(...sg.map(escapeHtml));
    } else if (tg.length && sg.length){
      // 틀린 단어와 띄어쓰기만 다른 곳이 붙어 있으면 — 앞이나 뒤에서 띄어쓰기만 다른 묶음을 떼어 내 주황으로
      const ends = (a, b) => { // 붙여 보면 같은 가장 짧은 앞/뒤 묶음 [앞, 단어 수(내 글), 단어 수(원문)]
        for (let n = 2; n <= a.length + b.length; n++)
          for (let x = 1; x < n; x++){
            const y = n - x; if (x > a.length || y > b.length) continue;
            if (a.slice(0, x).join("") === b.slice(0, y).join("")) return [true, x, y];
            if (a.slice(-x).join("") === b.slice(-y).join("")) return [false, x, y];
          }
        return null;
      };
      let a = tg, b = sg; const tHead = [], sHead = [], tTail = [], sTail = [];
      for (let e; a.length && b.length && (e = ends(a, b)); ){
        const [front, x, y] = e;
        if (front){ tHead.push(spacingMarksHTML(a.slice(0, x), b.slice(0, y))); sHead.push(...b.slice(0, y).map(escapeHtml)); a = a.slice(x); b = b.slice(y); }
        else { tTail.unshift(spacingMarksHTML(a.slice(-x), b.slice(-y))); sTail.unshift(...b.slice(-y).map(escapeHtml)); a = a.slice(0, -x); b = b.slice(0, -y); }
      }
      tOut.push(...tHead, ...a.map(red), ...tTail);
      sOut.push(...sHead, ...b.map(red), ...sTail);
      wrongWords += b.length || a.length;
    } else {
      tOut.push(...tg.map(red));
      sOut.push(...sg.map(red));
      wrongWords += sg.length || tg.length;
    }
    if (i < tw.length) tOut.push(escapeHtml(tw[i]));
    if (j < sw.length) sOut.push(escapeHtml(sw[j]));
    i++; j++; // 서로 짝이 맞은 단어 하나씩 건너뛴다
  }
  return { typedHTML: tOut.join(" "), sourceHTML: sOut.join(" "), wrongWords };
}

// 외워서 쓴 글(typed)을 원문(sourceText)과 비교한다. 띄어쓰기만 다르면 통과("space"), 글자가 다르면 오답.
// 반환: { status: "ok"|"space"|"wrong", typedHTML, sourceHTML, wrongWords(틀린 단어 수) }
function gradeMemoAnswer(typedText, sourceText){
  const typed = normalizeVerseText(typedText);
  const source = normalizeVerseText(sourceText);
  // 띄어쓰기만 다른 경우(공백을 모두 빼면 같음)는 통과("space")로 본다 — 대신 다른 곳은 주황색으로 짚어준다
  const noSpace = s => s.replace(/\s+/g, "");
  const status = typed === source ? "ok" : noSpace(typed) === noSpace(source) ? "space" : "wrong";
  const { typedHTML, sourceHTML, wrongWords } = diffWords(typed, source);
  return { status, typed, typedHTML, sourceHTML, wrongWords };
}

function gradeMemoTest(){
  if (!memoOpen || document.getElementById("memo-test").hidden) return;
  const input = document.getElementById("memo-test-input");
  if (!normalizeVerseText(input.value)){ input.focus(); return; }
  const g = gradeMemoAnswer(input.value, memoOpen.text);

  const doneHint = " 다 외웠다면 '암기 완료'를 체크하세요.";
  const compare = (typedNote, sourceNote) => `
       <div class="memo-result__label">내가 쓴 답 <small>(${typedNote})</small></div>
       <div class="memo-result__text">${g.typedHTML}</div>
       <div class="memo-result__label">정답 <small>(${sourceNote})</small></div>
       <div class="memo-result__text">${g.sourceHTML}</div>`;

  document.getElementById("memo-result").innerHTML =
    g.status === "ok"
      ? `<p class="memo-result__verdict is-correct">⭕ 정확해요!${doneHint}</p>
         <div class="memo-result__text">${escapeHtml(g.typed)}</div>`
    : g.status === "space"
      ? `<p class="memo-result__verdict is-correct">⭕ 통과! 내용은 다 맞아요.${doneHint}</p>
         <p class="memo-result__note">다만 띄어쓰기가 원문과 달라요 — 주황 세로줄은 띄어 쓰고, 주황 칸은 붙여 써 보세요.</p>
         <div class="memo-result__text">${g.typedHTML}</div>`
      : `<p class="memo-result__verdict is-wrong">❌ 틀린 곳이 있어요. 빨간 단어를 확인해보세요.</p>
         ${compare("빨간 단어 = 틀리게 쓴 단어 · 주황색 = 띄어쓰기", "빨간 단어 = 빠뜨리거나 다르게 쓴 단어 · 주황색 = 띄어쓰기")}`;
  setMemoMode("result");
}

document.getElementById("btn-memo-hide").addEventListener("click", () => setMemoMode("test"));
document.getElementById("btn-memo-show").addEventListener("click", () => setMemoMode("view"));
document.getElementById("btn-memo-retry").addEventListener("click", () => setMemoMode("test"));
document.getElementById("btn-memo-grade").addEventListener("click", gradeMemoTest);
document.getElementById("btn-memo-back-chapter").addEventListener("click", () => openMemoChapter(memoChapterNum));
preventPasteOn(document.getElementById("memo-test-input"));
// 한 절 테스트: 입력칸 오른쪽 아래 🎤 — 말한 것을 받아 적는다 (voice.js, 지원하는 브라우저에서만)
const memoVoice = MemoVoice.attach(document.getElementById("memo-test-input"), document.getElementById("memo-test"));

// 화면이나 입력칸에서 글자를 골라 두었는지 (그때 Ctrl+C는 복사로 둔다)
function hasTextSelection(){
  const a = document.activeElement;
  if (a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT") && a.selectionStart !== a.selectionEnd) return true;
  return !!String(window.getSelection() || "").trim();
}
// 한 절 화면 단축키: Ctrl+< / Ctrl+> 앞뒤 절, Ctrl+C 테스트 ↔ 본문 보기, Ctrl+V 음성 입력 켜기·끄기 (테스트 중)
// 한글 자판이어도 되도록 e.code(실제 키 자리)로 본다. 창이 떠 있으면 쓰지 않는다
document.addEventListener("keydown", e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.repeat) return;
  if (document.getElementById("memo-verse").hidden) return;
  if (document.querySelector(".modal-overlay:not([hidden])")) return;
  if (e.code === "Comma" || e.code === "Period"){
    e.preventDefault();
    moveMemoVerse(e.code === "Comma" ? -1 : 1);
  } else if (e.code === "KeyC" && !e.shiftKey && memoMode !== "none" && !hasTextSelection()){
    e.preventDefault(); // 글자를 골라 둔 때는 원래대로 복사
    setMemoMode(memoMode === "view" ? "test" : "view");
  } else if (e.code === "KeyV" && !e.shiftKey && memoMode === "test" && memoVoice){
    e.preventDefault();  // 붙여넣기 대신
    e.stopPropagation(); // 입력칸의 "타자 치면 듣기 멈춤"에 걸리지 않게
    memoVoice.toggle();
  }
}, true);

// 장 화면의 "⌨ 단축키" — 한 절 화면에서 쓰는 단축키 안내
const memoKeysModal = document.getElementById("memo-keys-modal");
document.getElementById("btn-memo-keys").addEventListener("click", () => { memoKeysModal.hidden = false; });
document.getElementById("btn-memo-keys-close").addEventListener("click", () => { memoKeysModal.hidden = true; });
memoKeysModal.addEventListener("click", e => { if (e.target === memoKeysModal) memoKeysModal.hidden = true; });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !memoKeysModal.hidden) memoKeysModal.hidden = true; });
document.getElementById("memo-test-input").addEventListener("keydown", e => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  setTimeout(gradeMemoTest, 0); // 한글 조합 중이던 마지막 글자가 확정된 뒤에 채점
});
// 채점 결과를 보는 중에 Enter를 한 번 더 누르면 "다시하기" — 입력칸으로 돌아가 바로 다시 쓸 수 있다
// (Enter를 꾹 누르고 있을 때 저절로 반복되는 것, 다른 단추·입력칸에 커서가 있을 때, 창이 떠 있을 때는 제외)
document.addEventListener("keydown", e => {
  if (e.key !== "Enter" || e.repeat || e.isComposing || memoMode !== "result") return;
  if (document.getElementById("memo-verse").hidden) return;
  if (e.target.closest && e.target.closest("button, input, textarea, select, a")) return;
  if (document.querySelector(".modal-overlay:not([hidden])")) return;
  e.preventDefault();
  setMemoMode("test");
});
document.getElementById("memo-verse-check").addEventListener("change", async e => {
  const cb = e.target;
  const open = memoOpen;
  if (!open) return;
  const done = cb.checked;
  cb.disabled = true;
  const ok = await setMemoCheck(open.chapter, open.verse, done);
  cb.disabled = false;
  if (!ok && memoOpen === open) cb.checked = !done;
});

/* ---------- 관리자: 암기 배정 ---------- */
// 시작일(과 시작 장)만 정하면 그날부터 시작 장 1절부터 한 절씩 자동으로 배정된다 (평일만 → 10-25부터 매일)
async function loadAdminMemoPlan(){
  const statusEl = document.getElementById("memoplan-status");
  statusEl.textContent = "불러오는 중…";
  try { memoData = await api("/memorize"); }
  catch (err){ statusEl.textContent = err.message; return; }
  statusEl.textContent = "";
  document.getElementById("memo-strict").checked = memoStrictOn();
  document.getElementById("memo-strict-status").textContent = "";

  document.getElementById("memo-review-on").checked = !!memoData.reviewOn;
  document.getElementById("memo-review-status").textContent = "";
}

async function saveMemoReviewSetting(){
  const onCb = document.getElementById("memo-review-on");
  const statusEl = document.getElementById("memo-review-status");
  const on = onCb.checked;
  onCb.disabled = true;
  statusEl.textContent = "저장 중…";
  try {
    await api("/memorize", { method: "POST", body: { action: "setReview", on } });
    if (memoData) memoData.reviewOn = on;
    statusEl.textContent = on ? "켰어요. 이제 \"암기 시험\"으로 치고, 제출하면 바로 결과를 보면서 \"시험 결과\"에 기록돼요." : "껐어요. 이제 \"암기 테스트\"로 치고, 채점하면 \"테스트 결과\"에 따로 기록돼요.";
  } catch (err) {
    statusEl.textContent = err.message;
    loadAdminMemoPlan();
  } finally {
    onCb.disabled = false;
  }
}
document.getElementById("memo-review-on").addEventListener("change", saveMemoReviewSetting);

document.getElementById("memo-strict").addEventListener("change", async e => {
  const cb = e.target;
  const strict = cb.checked;
  const statusEl = document.getElementById("memo-strict-status");
  cb.disabled = true;
  statusEl.textContent = "저장 중…";
  try {
    await api("/memorize", { method: "POST", body: { action: "setStrict", strict } });
    if (memoData) memoData.strict = strict;
    statusEl.textContent = strict ? "켰어요. 이제부터 시작하는 테스트에 적용돼요." : "껐어요. 이제부터 시작하는 테스트에는 보호가 적용되지 않아요.";
  } catch (err) {
    cb.checked = !strict;
    statusEl.textContent = err.message;
  } finally {
    cb.disabled = false;
  }
});

/* ---------- 관리자: 장 제목 (제목의 절 범위를 모두 테스트할 때 쓰는 제목) ---------- */
async function loadMemoTitlesAdmin(){
  const list = document.getElementById("memo-titles-list"), status = document.getElementById("memo-titles-status");
  const btn = document.getElementById("btn-memo-titles-save");
  status.textContent = ""; btn.disabled = true;
  list.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
  try { await api("/memorize"); } // 제목은 api()가 memoTitles에 담는다
  catch (err){ list.innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`; return; }
  list.innerHTML = REVELATION.verses.map((_, i) => {
    const ch = i + 1, ranges = memoTitleRanges(ch);
    return ranges.map(([from, to]) => `
    <label class="memo-titles__row"><span>${ch}장${ranges.length > 1 ? ` ${from}~${to}절` : ""}</span><input type="text" maxlength="100" autocomplete="off" data-title-ch="${ch}" data-from="${from}" data-to="${to}"></label>`).join("");
  }).join("");
  list.querySelectorAll("[data-title-ch]").forEach(el => {
    const t = memoTitlesOf(el.dataset.titleCh).find(x => x.from === Number(el.dataset.from));
    el.value = el.dataset.saved = t ? t.text : "";
  });
  btn.disabled = false;
}
document.getElementById("btn-memo-titles-save").addEventListener("click", async e => {
  const btn = e.currentTarget, status = document.getElementById("memo-titles-status");
  const clean = el => el.value.replace(/\s+/g, " ").trim();
  const all = [...document.querySelectorAll("#memo-titles-list [data-title-ch]")];
  const changed = all.filter(el => clean(el) !== el.dataset.saved);
  if (!changed.length){ status.textContent = "바뀐 제목이 없어요."; return; }
  // 고친 장만 보낸다 (1장은 두 제목을 함께)
  const titles = {};
  new Set(changed.map(el => el.dataset.titleCh)).forEach(ch => {
    titles[ch] = all.filter(el => el.dataset.titleCh === ch && clean(el))
      .map(el => ({ from: Number(el.dataset.from), to: Number(el.dataset.to), text: clean(el) }));
  });
  btn.disabled = true; status.textContent = "저장 중…";
  try {
    await api("/memorize", { method: "POST", body: { action: "setMemoTitles", titles } });
    changed.forEach(el => { el.dataset.saved = clean(el); });
    status.textContent = `${Object.keys(titles).map(ch => `${ch}장`).join(", ")} 제목을 저장했어요.`;
  } catch (err){ status.textContent = err.message; }
  btn.disabled = false;
});

/* ---------- 관리자: 암기 시험 · 암기 테스트 결과 ---------- */
// 두 칸이 따로 움직인다. 이름 목록 → 그 사람의 기록들(관리자는 지울 수 있음) → 채점된 결과
let memoAdminAll = [], memoAdminUsers = [];
const memoKindName = kind => kind === "practice" ? "암기 테스트" : "암기 시험";
// 암기 시험 — 시험 친 날짜를 고르면 그날 시험 친 사람만, 이름 옆에 그날 가장 최근 시험의 오답 개수. 오답 3개까지 합격(초록), 넘으면 불합격(빨강)
const MEMO_PASS_MAX = 3;
const memoTestDay = t => { const d = new Date(t.at); return isNaN(d) ? "" : toISODate(d); };
function memoDayText(day){
  const d = new Date(day + "T00:00"), year = d.getFullYear() === new Date().getFullYear() ? "" : `${d.getFullYear()}년 `;
  return `${year}${d.getMonth() + 1}월 ${d.getDate()}일 (${"일월화수목금토"[d.getDay()]})`;
}
function memoTimeText(iso){
  const d = new Date(iso);
  return isNaN(d) ? "" : `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
// 회원 순서대로, 기록이 있는 사람만 (회원 목록에 없는 이름은 맨 뒤에)
const memoAdminOrder = has => [...memoAdminUsers.filter(n => has[n]), ...Object.keys(has).filter(n => !memoAdminUsers.includes(n))];

function memoAdminBox(kind){
  const root = document.getElementById(`memo-results-${kind}`), $ = sel => root.querySelector(sel);
  const back = document.getElementById(`btn-memo-admin-back-${kind}`), title = $(".memo-admin__title"), refresh = $(".memo-review-refresh"), day = $(".memo-admin-day"); // day: 암기 시험 제목 옆 날짜 (암기 테스트에는 없다)
  const panes = { names: $('[data-step="names"]'), list: $('[data-step="list"]'), detail: $('[data-step="detail"]') };
  let step = "names", person = null, date = ""; // date: 암기 시험에서 고른 날짜
  const tests = () => memoAdminAll.filter(t => t.kind === kind);
  let drawing = 0; // 가장 나중에 시작한 그리기만 화면에 쓴다
  const WAIT = `<p class="form-note is-loading">불러오는 중…</p>`;
  function show(next){
    step = next; drawing++;
    Object.entries(panes).forEach(([k, el]) => el.hidden = k !== step);
    back.hidden = step === "names";
    back.textContent = step === "detail" ? "‹ 목록" : "‹ 이름";
    refresh.hidden = step === "detail";
    if (day) day.innerHTML = ""; // 날짜는 이름 목록에서만 — drawDay가 채운다
    if (step !== "names") title.innerHTML = `<button type="button" class="memo-admin__who">${escapeHtml(person)}<span>${step === "detail" ? "‹ 목록" : "닫기"}</span></button>`;
  }
  function openNames(){
    show("names");
    const all = tests(), el = panes.names;
    if (!all.length){ el.innerHTML = `<p class="form-note">아직 ${memoKindName(kind)} 기록이 없어요.</p>`; return; }
    if (kind === "exam"){ drawDay(all, el); return; }
    const counts = {};
    all.forEach(t => counts[t.name] = (counts[t.name] || 0) + 1);
    el.innerHTML = memoAdminOrder(counts).map(n => `<button type="button" class="memo-admin-name" data-name="${escapeHtml(n)}">${escapeHtml(n)} <small>${counts[n]}</small></button>`).join("");
  }
  // 채점까지 끝난 뒤 날짜와 이름을 한 번에 보여 준다. 그 전에는 "불러오는 중"
  async function drawDay(all, el){
    const mine = ++drawing;
    const days = [...new Set(all.map(memoTestDay).filter(Boolean))].sort().reverse();
    if (!days.includes(date)) date = days[0]; // 처음에는 가장 최근 시험 날짜
    const last = {};
    all.filter(t => memoTestDay(t) === date).forEach(t => { if (!last[t.name] || t.at > last[t.name].at) last[t.name] = t; });
    const names = memoAdminOrder(last);
    const waiting = setTimeout(() => { if (mine === drawing) el.innerHTML = WAIT; }, el.firstChild ? 120 : 0); // 바로 끝나면 깜빡이지 않게
    // 채점하려면 그 장의 본문이 있어야 한다. 못 불러온 장은 오답 개수를 적지 않는다
    const failed = new Set();
    await Promise.all(memoChaptersOf(names.map(n => last[n])).map(c => getRevelationChapterText(c).then(v => { if (!v.length) failed.add(c); }, () => failed.add(c))));
    clearTimeout(waiting);
    if (mine !== drawing) return; // 그사이 다른 날짜·화면으로 넘어갔다
    day.innerHTML = `<select class="memo-admin-date" aria-label="시험 날짜">${days.map(d => `<option value="${d}"${d === date ? " selected" : ""}>${memoDayText(d)}</option>`).join("")}</select>`;
    el.innerHTML = names.map(n => {
          const t = last[n], words = memoChaptersOf([t]).some(c => failed.has(c)) ? "채점 못 함" : scoreMemoTest(t).words, graded = typeof words === "number", pass = words <= MEMO_PASS_MAX;
          return `<button type="button" class="memo-admin-name${graded ? pass ? " is-pass" : " is-fail" : ""}" data-name="${escapeHtml(n)}"${graded ? ` aria-label="${escapeHtml(n)} ${pass ? "합격" : "불합격"}, 오답 ${words}개"` : ""}>${escapeHtml(n)} <small>${graded ? `❌ ${words}개` : words}</small></button>`;
        }).join("");
  }
  async function openPerson(name){
    person = name;
    show("list");
    const el = panes.list, mine = tests().filter(t => t.name === name);
    if (!mine.length){ el.innerHTML = `<p class="form-note">${memoKindName(kind)} 기록이 없어요.</p>`; return; }
    el.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
    await Promise.all(memoChaptersOf(mine).map(c => getRevelationChapterText(c).catch(() => [])));
    if (person !== name) return; // 그사이 다른 사람을 열었다
    el.innerHTML = mine.map(t => {
      const { words } = scoreMemoTest(t);
      return `
        <div class="memo-admin-row" data-at="${escapeHtml(t.at)}">
          <button type="button" class="memo-review-item memo-review-item--mine">
            <span class="memo-review-item__name">${memoRangeLabel(memoPartsOf(t))}<span class="memo-review-item__date">${memoTimeText(t.at)}</span></span>
            <span class="memo-review-item__score">오답 ${words}개</span>
          </button>
          <button type="button" class="memo-admin-del" aria-label="이 기록 지우기">×</button>
        </div>`;
    }).join("");
  }
  function openDetail(t){
    show("detail");
    $(".memo-admin__range").textContent = `${REVELATION.book} ${memoRangeLabel(memoPartsOf(t))}`;
    const { rowsHTML, ok, wrong, skipped, words, titles } = renderGradedMemoTest(t);
    $(".verse-input-list").innerHTML = rowsHTML;
    $(".memo-range__summary").innerHTML = gradedMemoSummaryHTML(ok, wrong, skipped, words, titles);
  }
  if (day) day.addEventListener("change", e => {
    if (!e.target.matches(".memo-admin-date")) return;
    date = e.target.value;
    drawDay(tests(), panes.names).then(() => { const s = $(".memo-admin-date"); if (s && document.activeElement === document.body) s.focus({ preventScroll: true }); });
  });
  panes.names.addEventListener("click", e => { const b = e.target.closest(".memo-admin-name"); if (b) openPerson(b.dataset.name); });
  title.addEventListener("click", e => { if (e.target.closest(".memo-admin__who")) back.click(); }); // 이름 줄의 닫기 → 이름 목록, ‹ 목록 → 그 사람의 기록 목록
  back.addEventListener("click", () => step === "detail" ? openPerson(person) : openNames());
  panes.list.addEventListener("click", async e => {
    const row = e.target.closest(".memo-admin-row"), t = row && tests().find(x => x.name === person && x.at === row.dataset.at);
    if (!t) return;
    if (!e.target.closest(".memo-admin-del")){ openDetail(t); return; }
    if (!(await showConfirmModal(`${t.name}님의 ${memoRangeLabel(memoPartsOf(t))} 기록을 지울까요?`, "지우기"))) return;
    try {
      await api("/memorize", { method: "POST", body: { action: "deleteTest", name: t.name, at: t.at, kind: t.kind } });
      memoAdminAll = memoAdminAll.filter(x => x !== t);
      openPerson(person);
    } catch (err){ showAlertModal(err.message); }
  });
  refresh.addEventListener("click", () => loadAdminMemoTests(true));
  return {
    wait(){ show("names"); panes.names.innerHTML = WAIT; },
    fail(msg){ show("names"); panes.names.innerHTML = `<p class="form-error">${escapeHtml(msg)}</p>`; },
    redraw(){ if (step === "list") openPerson(person); else if (step === "names") openNames(); }, // 보던 화면 그대로 새 기록으로
  };
}
const memoAdminBoxes = ["exam", "practice"].map(memoAdminBox);
// keep: 새로고침 — 보던 사람의 목록을 그대로 둔다
async function loadAdminMemoTests(keep){
  if (!keep) memoAdminBoxes.forEach(b => b.wait());
  let d;
  try { d = await api("/memorize?all=1"); await turnSettled(); }
  catch (err){ if (keep) showAlertModal(err.message); else memoAdminBoxes.forEach(b => b.fail(err.message)); return; }
  memoAdminAll = d.tests;
  memoAdminUsers = (d.users || []).map(u => u.name);
  memoAdminBoxes.forEach(b => b.redraw());
}
// 관리자 화면에서 ‹ 뒤로 — 들어온 곳(설정 책갈피)으로
document.getElementById("btn-admin-back-settings").addEventListener("click", () => {
  // 관리자 화면에서는 설정 책갈피가 "지금 펼친 책갈피"라 눌러도 아무 일이 없다 — 직접 설정 쪽으로 돌아간다
  homeSec = "settings"; homeStep = "ch"; showView("view-home");
});

/* ===========================================================
   홈 — 성경책 표지 · 게시판(글, 댓글, 감정표현, 익명)
   =========================================================== */
let homeData = null;          // 마지막으로 불러온 /home 응답 { posts, emojis }
const homeOpenComments = new Set(); // 댓글을 펼쳐 둔 글 (다시 그려도 펼친 채로)

async function renderHome(){
  if (homeData) drawHome(); // 지난번 것으로 먼저 그려 두고 새로 받는다
  else document.getElementById("board-list").innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
  if (homeSec){ const step = homeStep; openHomeSection(homeSec, homeSec === "memo" ? null : homeBook); homeStep = step; renderBookPages(); } else closeHomeBook();
  const weekReq = Promise.all([
    loadBibleData(),
    api("/memorize").then(d => { memoData = d; }).catch(() => {}),
  ]).then(renderHomeWeek).catch(() => {});
  try { homeData = await loadBoard(); }
  catch (err){ document.getElementById("board-list").innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`; return; }
  drawHome();
  await weekReq;
}
function drawHome(){
  renderTabBadges();
  renderHomePhoto();
  renderBoard();
  if (bibleData) renderHomeWeek();
}

// 표지에는 홈 사진 대신 늘 로고 — 사진은 쓰지 않는다
function renderHomePhoto(){
  document.getElementById("home-hero").classList.add("is-empty");
}


/* ---------- 홈 성경책 ----------
   닫힌 표지 정면 = 로고. 옆면 책갈피 셋(구약 · 신약 · 암기)을 누르면 표지가 넘어가며 펼쳐진다.
   넓은 화면: 왼쪽 쪽(표지 뒷면) = 목차(그 묶음의 책과 진행), 오른쪽 쪽 = 고른 책의 장.
   폰: 표지가 넘어가 사라지고 한 쪽만 — 목차를 먼저, 책을 고르면 장 쪽으로 ("‹ 목차"로 돌아감).
   암기 책갈피 = 요한계시록 암기 22장 (요한계시록 필사는 신약 목차에 다른 책처럼 있다) */
let homeSec = null;           // 펼친 책갈피: "ot" | "nt" | "memo" (null = 덮음)
let homeBook = null;          // 구약·신약에서 고른 책
const homeBookBySec = {};     // 책갈피마다 마지막에 본 책 — 구약 갔다 신약으로 돌아와도 그 책 그대로
let homeStep = "toc";         // 폰에서 지금 보이는 쪽: "toc"(목차) | "ch"(장)
let bibleOrigin = "list";     // 필사 장을 어디서 열었는지 — "home"(성경책)이면 돌아갈 때 성경책으로
let memoPendingChapter = null; // 성경책에서 계시록 암기 장을 고르면 암기 화면이 뜬 뒤 그 장을 연다

const secBooks = sec => sec === "ot" ? BIBLE_BOOKS.slice(0, OLD_TESTAMENT.length) : BIBLE_BOOKS.slice(OLD_TESTAMENT.length);
const secOf = book => BIBLE_BOOKS.findIndex(b => b.book === book) < OLD_TESTAMENT.length ? "ot" : "nt";
const BOOK_ONE_PAGE = "(max-width: 799.98px)"; // 두 쪽(330px×2 + 책갈피·여백 140px)이 다 안 들어가면 한 쪽만 — style.css의 799.98px/800px와 짝
const isPhoneBook = () => window.matchMedia(BOOK_ONE_PAGE).matches;
const weekKeys = () => new Set(thisWeekChapters(bibleData && bibleData.startDate).map(a => chapterKey(a.book, a.chapter)));

// 데이터가 새로 오면 펼친 쪽을 다시 그린다 (이름은 예전 그대로 — renderHome/drawHome이 부른다)
function renderHomeWeek(){ if (homeSec) renderBookPages(); renderTabBadges(); }

// 책갈피 알림 숫자 — 구약·신약 = 이번 주 배정 중 아직 안 쓴 장, 계시록 = 이번 주 암기 중 아직 안 외운 절,
// 나눔 = 마지막으로 나눔을 본 뒤 다른 사람이 새로 올린 글
const boardSeenKey = () => { const me = getCurrentUser(); return me ? `pilsa_board_seen_${me.name}` : ""; };
function markBoardSeen(){
  const key = boardSeenKey(); if (!key || !homeData || !homeData.posts) return;
  const last = homeData.posts.reduce((m, p) => Math.max(m, Date.parse(p.at) || 0), 0);
  if (last > (Number(localStorage.getItem(key)) || 0)) localStorage.setItem(key, String(last));
}
function renderTabBadges(){
  const set = (sec, n) => { const b = document.getElementById(`bk-badge-${sec}`); if (b){ b.textContent = n; b.hidden = !(n > 0); } };
  if (bibleData){
    const wk = weekKeys();
    ["ot", "nt"].forEach(sec => {
      const books = new Set(secBooks(sec).map(b => b.book));
      set(sec, [...wk].filter(k => !bibleDone.has(k) && books.has(k.split("|")[0])).length);
    });
  }
  const me = getCurrentUser();
  if (memoData && memoData.checks && me){
    const mine = memoChecksOf(me.name);
    set("memo", getMemoWeek(0).slots.flat().filter(v => !mine.has(memoKey(v.chapter, v.verse))).length);
  }
  if (homeData && homeData.posts){
    const key = boardSeenKey();
    if (key && localStorage.getItem(key) === null) markBoardSeen(); // 처음엔 지금까지 글을 본 것으로
    if (homeSec === "board" && elOf("bk").classList.contains("is-open")) markBoardSeen(); // 나눔을 펴 두면 본 것
    const seen = Number(localStorage.getItem(key)) || 0;
    set("board", homeData.posts.filter(p => !p.mine && (Date.parse(p.at) || 0) > seen).length);
  }
  renderCoverMissions();
}

// 미션 책갈피 — 누르면 옆에 "필사 미션 · 암기 미션" 카드. 이번 주 배정 중 한 만큼(3 / 5장)을 보여 주고, 고르면 바로 그 화면으로
function nextWeekPilsa(){ return bibleData ? thisWeekChapters(bibleData.startDate).find(a => !bibleDone.has(chapterKey(a.book, a.chapter))) || null : null; }
// 완료 표시(월계관) — 양쪽 초록 잎 가지가 둘러싸고 가운데 금빛 체크, 위 가운데 빈 곳에 금빛 십자가 (해낸 사람에게 씌우는 관).
// 표지 미션 단추(SVG)와 암기 완성 그림(캔버스)이 같은 모양을 쓴다. 자리는 모두 40×36 칸 기준
const LAUREL = {
  stems: { d: "M15.6 30.2A13 13 0 0 1 12.5 7.4M24.4 30.2A13 13 0 0 0 27.5 7.4", color: "#2E7A4C", width: 1.1 },
  // 원(가운데 20,18 · 반지름 13) 위 왼쪽 가지는 110°→235°, 오른쪽은 70°→-55° (화면 좌표: 90° = 아래)
  leaves: [-1, 1].flatMap(side => Array.from({ length: 6 }, (_, k) => {
    const deg = side < 0 ? 112 + k * 24 : 68 - k * 24, a = deg * Math.PI / 180;
    return { cx: 20 + 13 * Math.cos(a), cy: 18 + 13 * Math.sin(a), rx: 3.8, ry: 1.75,
      rot: deg + 90 + (side < 0 ? 28 : -28), // 가지 방향을 따라 살짝 바깥으로 눕힌 잎
      color: k % 2 ? "#3E9A5E" : "#2E7A4C" };
  })),
  marks: [
    { d: "M20 1.2v8.4M17.2 4h5.6", color: "#C9973E", width: 1.9 },              // 십자가
    { d: "M17 31.5l3-1.6 3 1.6", color: "#C9A25E", width: 1.6 },                 // 매듭
    { d: "M13.6 18.4l4.4 4.4 8.4-9", color: "#C9973E", width: 3.4 },             // 체크
  ],
};
function laurelSVG(){
  const path = p => `<path d="${p.d}" fill="none" stroke="${p.color}" stroke-width="${p.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<svg viewBox="0 0 40 36" aria-hidden="true">${path(LAUREL.stems)}${LAUREL.leaves.map(l =>
    `<ellipse cx="${l.cx.toFixed(2)}" cy="${l.cy.toFixed(2)}" rx="${l.rx}" ry="${l.ry}" transform="rotate(${l.rot.toFixed(1)} ${l.cx.toFixed(2)} ${l.cy.toFixed(2)})" fill="${l.color}"/>`).join("")}${LAUREL.marks.map(path).join("")}</svg>`;
}
// 캔버스에 월계관을 폭 w로 (왼쪽 위 = X, Y)
function drawLaurel(x, X, Y, w){
  const line = p => { x.strokeStyle = p.color; x.lineWidth = p.width; x.stroke(new Path2D(p.d)); };
  x.save();
  x.translate(X, Y); x.scale(w / 40, w / 40); x.lineCap = "round"; x.lineJoin = "round";
  line(LAUREL.stems);
  LAUREL.leaves.forEach(l => { x.beginPath(); x.ellipse(l.cx, l.cy, l.rx, l.ry, l.rot * Math.PI / 180, 0, Math.PI * 2); x.fillStyle = l.color; x.fill(); });
  LAUREL.marks.forEach(line);
  x.restore();
}
// 표지 미션 단추 — 다 했으면 눌리지 않고, 진행 아래에 "완료" 표시
function coverMissionState(id, total, done){
  const b = document.getElementById(id), fin = total > 0 && done >= total;
  b.disabled = !total || fin;
  b.classList.toggle("is-done", fin);
  let m = b.querySelector(".bk__mission-done");
  if (fin && !m){
    m = document.createElement("span"); m.className = "bk__mission-done";
    m.setAttribute("role", "img"); m.setAttribute("aria-label", "완료");
    m.innerHTML = laurelSVG();
    b.appendChild(m);
  } else if (!fin && m) m.remove();
}
function renderCoverMissions(){
  const ps = document.getElementById("cover-pilsa-sub"), ms = document.getElementById("cover-memo-sub");
  if (!ps || !ms) return;
  if (bibleData){
    const week = thisWeekChapters(bibleData.startDate);
    const done = week.filter(a => bibleDone.has(chapterKey(a.book, a.chapter))).length;
    ps.textContent = !week.length ? "이번 주 배정 없음" : `${done} / ${week.length}장`; // 이번 주 한 장 / 이번 주 배정
    coverMissionState("btn-cover-pilsa", week.length, done); // 배정이 없거나 이번 주 필사를 다 했으면 눌리지 않는다
    const nx = nextWeekPilsa(); if (nx) fetchChapter(nx.book, nx.chapter).catch(() => {}); // 누르면 바로 보이게 미리 받아 둔다
  } else ps.textContent = "";
  const me = getCurrentUser();
  if (memoData && memoData.checks && me){
    const mine = memoChecksOf(me.name), week = getMemoWeek(0).slots.flat();
    const done = week.filter(v => mine.has(memoKey(v.chapter, v.verse))).length;
    ms.textContent = !week.length ? "이번 주 배정 없음" : `${done} / ${week.length}절`; // 이번 주 외운 절 / 이번 주 배정
    coverMissionState("btn-cover-memo", week.length, done); // 이번 주 암기를 다 했으면 눌리지 않는다
  } else ms.textContent = "";
  // 필사·암기 진행을 다 받은 뒤에야 카드(바탕·글)를 함께 띄운다 — 새로고침 때 빈 빨간 카드가 먼저 보이지 않게
  document.getElementById("bk-missions").classList.toggle("is-ready", !!ps.textContent && !!ms.textContent);
}
// 받아 오기를 잠깐(최대 ms) 기다린다 — 실패해도 그대로 연다 (열린 화면이 다시 받아 오며 오류를 보여 준다)
function waitBriefly(p, ms){ return Promise.race([p.catch(() => {}), new Promise(r => setTimeout(r, ms))]); }
let coverGoing = false;
document.getElementById("btn-cover-pilsa").addEventListener("click", async () => {
  if (coverGoing) return;
  if (elOf("bk").classList.contains("is-reading") && !(await confirmLeaveMemoTest())) return; // 암기 시험 중이면 먼저 묻는다
  const next = nextWeekPilsa();
  // 본문을 먼저 받아 둔다 — 표지가 넘어가는 동안 펼칠 쪽에 본문이 바로 보이게
  if (next && !chapterCache.has(chapterKey(next.book, next.chapter))){
    coverGoing = true;
    try { await waitBriefly(fetchChapter(next.book, next.chapter), 2000); } finally { coverGoing = false; }
  }
  if (!next){ openHomeSection(homeBookBySec.nt ? "nt" : "ot"); return; } // 남은 배정이 없으면 책만 펼친다
  openHomeSection(secOf(next.book), next.book);
  bibleOrigin = "home"; bibleBook = next.book;
  showView("view-bible"); openPilsaPanel(next.book, next.chapter);
});
// 암기 미션 — 이번 주 배정 중 아직 안 외운 첫 절의 장(다 외웠으면 이번 주 첫 장)을 열어 절 고르는 화면으로
document.getElementById("btn-cover-memo").addEventListener("click", async () => {
  if (coverGoing) return;
  if (elOf("bk").classList.contains("is-reading") && !(await confirmLeaveMemoTest())) return;
  // 암기 기록을 먼저 받아 둔다 (아직 없을 때만)
  if (!memoData){
    coverGoing = true;
    try { await waitBriefly(api("/memorize").then(d => { if (!memoData) memoData = d; }), 2000); } finally { coverGoing = false; }
  }
  const me = getCurrentUser();
  const week = memoData ? getMemoWeek(0).slots.flat() : [];
  const mine = me && memoData && memoData.checks ? memoChecksOf(me.name) : new Set();
  const next = week.find(v => !mine.has(memoKey(v.chapter, v.verse))) || week[0];
  openHomeSection("memo");
  if (next) memoPendingChapter = next.chapter;
  showView("view-memo");
});

// 책갈피(구약/신약)를 펼칠 때 오른쪽 쪽에 둘 책 — 고른 책 → 그 책갈피에서 마지막으로 본 책 →
// 지금 책이 그 책갈피 것이면 그대로 → 이번 주 과제가 남은 책 → 첫 책(창세기·마태복음)
function pickSecBook(sec, book){
  const books = secBooks(sec);
  if (book && books.some(b => b.book === book)) return book;
  if (homeBookBySec[sec]) return homeBookBySec[sec];
  if (homeBook && books.some(b => b.book === homeBook)) return homeBook;
  const wk = weekKeys();
  const todo = books.find(b => { for (let c = 1; c <= b.chapters; c++){ const k = chapterKey(b.book, c); if (wk.has(k) && !bibleDone.has(k)) return true; } return false; });
  return (todo || books[0]).book;
}
function openHomeSection(sec, book){
  if (sec === "board" && homeSec !== "board") boardStick = true; // 나눔을 새로 열면 최신 글부터
  homeSec = sec;
  if (sec === "ot" || sec === "nt") homeBook = pickSecBook(sec, book);
  homeStep = book || ["memo", "board", "settings"].includes(sec) ? "ch" : "toc";
  const bk = document.getElementById("bk");
  if (!bk.classList.contains("is-open")) bkOpenedAt = performance.now(); // 덮인 책을 지금 펼친다 — 표지가 넘어가는 동안은 위에 내용을 놓지 않는다
  bk.classList.add("is-open");
  document.getElementById("bk-page").setAttribute("aria-hidden", "false");
  document.querySelectorAll(".bk__tab").forEach(t => t.classList.toggle("is-on", t.dataset.bkSec === sec));
  renderBookPages();
  if (isPhoneBook()) bk.scrollIntoView({ behavior: "smooth", block: "start" });
}
function closeHomeBook(){
  homeSec = null; bookOpenedFor = false;
  document.getElementById("bk").classList.remove("is-open", "is-step-ch");
  document.getElementById("bk-page").setAttribute("aria-hidden", "true");
  document.querySelectorAll(".bk__tab.is-on").forEach(t => t.classList.remove("is-on"));
}

// 암기 — 왼쪽 쪽 제목(요한계시록) 칸을 오른쪽 "전체 진행" 상자와 같은 높이·같은 자리에 둔다 (밑줄 = 상자 아래 선).
// 글자 크기가 화면마다 달라 CSS만으로는 어긋나서, 두 쪽을 재어 책(#bk)에 값으로 적어 둔다 (목차를 다시 그려도 그대로)

// 목차 (왼쪽 쪽, 폰에서는 오른쪽 쪽의 첫 화면)
/* ---------- 암기 왼쪽 쪽 퍼즐 ----------
   장마다 퍼즐 하나 — 조각 수 = 그 장의 절 수. 관리자가 장마다 넣은 "제목 없는 그림"을 쪽에 깔고,
   그 위에 종이색 막을 덮어 연하게 한 뒤, 외운 절(체크한 절)마다 조각 하나의 막을 걷어 선명한 그림을 드러낸다.
   단, 미션으로 배정된 절(이번 주까지 — 지난 주 것 포함)만 조각이 열린다. 아직 배정 안 된 절은 미리 체크해도 조각은 그대로
   (암기 완료 체크는 된다 — 퍼즐만 안 열린다).
   다 맞추면 "제목 있는 그림"이 크게 뜨고, 가운데에 그 장 어록(연한 흰 빛 위), 오른쪽 아래에 이름 · "암기 완료!" 도장. 그 뒤엔 퍼즐을 누르면 다시 본다.
   어느 절이 어느 조각인지는 랜덤 — 장·회원마다 정해진 순서로 섞어 다시 열어도 같은 자리 */
let pzChapter = null; // 지금 보는 퍼즐의 장 (null = 이번 미션 장으로 자동)
// 미션으로 배정된 절 — 암기 시작일부터 이번 주 토요일까지 배정된 절 (memoKey 모음)
function memoAssignedKeys(){
  const out = new Set();
  if (!memoData || !memoData.startDate) return out;
  const end = getWeekDates(0)[6];
  for (let d = memoData.startDate, guard = 0; d <= end && guard < 3000; d = addDays(d, 1), guard++)
    getMemoVersesForDate(d, memoData.startDate, memoData.startChapter).forEach(v => out.add(memoKey(v.chapter, v.verse)));
  return out;
}
// 이번 미션 장 — 이번 주 배정 중 아직 안 외운 첫 절의 장 → 이번 주 첫 장 → 시작 장
function memoMissionChapter(){
  const me = getCurrentUser();
  const week = memoData ? getMemoWeek(0).slots.flat() : [];
  const mine = me ? memoChecksOf(me.name) : new Set();
  const v = week.find(x => !mine.has(memoKey(x.chapter, x.verse))) || week[week.length - 1];
  return v ? v.chapter : ((memoData && memoData.startChapter) || MEMO_DEFAULT_START_CHAPTER);
}
const puzzleChapter = () => pzChapter || memoMissionChapter();
// 관리자가 넣은 그 장 그림·어록 { plain, title, quote:{ text, source } } (없으면 빈 것)
function memoArtOf(ch){
  const l = window.bookThemeList ? window.bookThemeList() : null;
  return (l && l.memoArt && l.memoArt[ch]) || {};
}
function seededShuffle(arr, seedText){
  let h = 2166136261;
  for (const ch of seedText) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const rnd = () => { h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--){ const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return { list: a, rnd };
}
// 한 변(조각 사이 경계) — A→B로 가며 혹(knob)을 d 쪽(+1/-1, 진행 방향의 오른쪽 법선 기준)으로 낸다. 짧으면 곧은 선
function pzEdge(ax, ay, bx, by, d, cell){
  const L = Math.hypot(bx - ax, by - ay);
  if (!d || L < cell * .45) return [[[bx, by]]];
  const ux = (bx - ax) / L, uy = (by - ay) / L, nx = -uy * d, ny = ux * d, h = Math.min(L, cell);
  const P = (u, v) => [ax + ux * u * L + nx * v * h, ay + uy * u * L + ny * v * h];
  return [
    [P(.34, 0), P(.42, .02), P(.40, .09)], [P(.36, .18), P(.40, .27), P(.50, .27)],
    [P(.60, .27), P(.64, .18), P(.60, .09)], [P(.58, .02), P(.66, 0), [bx, by]],
  ];
}
function pzPath(segs){ // segs: [[x,y]] 또는 [[c1,c2,p]] 이어진 목록
  return segs.map(s => s.length === 1 ? `L${s[0].map(n => n.toFixed(1)).join(" ")}` : `C${s.map(q => q.map(n => n.toFixed(1)).join(" ")).join(" ")}`).join("");
}
function pzReverse(start, segs){ // start에서 시작한 segs를 거꾸로 (끝점 → start)
  const pts = [start]; segs.forEach(s => pts.push(s[s.length - 1]));
  const out = [];
  for (let i = segs.length - 1; i >= 0; i--){
    const s = segs[i], to = pts[i];
    out.push(s.length === 1 ? [to] : [s[1], s[0], to]);
  }
  return out;
}
function cssUrl(raw){
  const m = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(raw || "");
  return m ? new URL(m[1], location.origin + "/css/style.css").href : "";
}
// 퍼즐 상태 — 그 장의 조각 수·연 조각·맞춘 조각
function puzzleState(ch){
  const me = getCurrentUser(), N = REVELATION.verses[ch - 1] || 0;
  const done = me ? memoChecksOf(me.name) : new Set(), open = memoAssignedKeys();
  const keys = Array.from({ length: N }, (_, i) => memoKey(ch, i + 1));
  const solved = new Set(keys.filter(k => done.has(k) && open.has(k)));
  const active = new Set(keys.filter(k => open.has(k)));
  return { N, keys, solved, active, complete: N > 0 && solved.size === N };
}
const puzzleOpenSeen = new Set(); // 이번에 화면을 연 뒤 "덜 맞춘" 모습을 본 장
function renderMemoPuzzle(el){
  if (!el) return;
  el.querySelector(".memo-puzzle")?.remove();
  el.querySelector(".memo-pz-nav")?.remove();
  if (el.dataset.sec !== "memo") return;
  const PW0 = el.clientWidth, PH0 = el.clientHeight;
  const me = getCurrentUser();
  if (!PW0 || !PH0 || !me || !memoData) return;
  const ch = puzzleChapter(), st = puzzleState(ch), N = st.N;
  if (!N) return;
  // 그림은 쪽 전체(테두리 바깥 가장자리까지)에 깔고, 조각은 금빛 테두리(::before) 안에만.
  // 테두리 바깥 띠는 늘 맞춘 조각처럼 선명하게 드러나 있다
  const fb = getComputedStyle(el, "::before"), has = fb.content && fb.content !== "none";
  const X0 = has ? parseFloat(fb.left) || 0 : 0, Y0 = has ? parseFloat(fb.top) || 0 : 0;
  const W = PW0 - X0 - (has ? parseFloat(fb.right) || 0 : 0), H = PH0 - Y0 - (has ? parseFloat(fb.bottom) || 0 : 0);
  const T = `translate(${X0.toFixed(1)} ${Y0.toFixed(1)})`;
  // 줄 수·줄마다 칸 수 — 조각이 정사각형에 가깝게, 모두 N개 (줄마다 칸 수가 하나씩 다를 수 있다)
  const rows = Math.max(1, Math.round(Math.sqrt(N * H / W))), base = Math.floor(N / rows), extra = N % rows;
  const counts = Array.from({ length: rows }, (_, r) => base + (r < extra ? 1 : 0)).filter(c => c > 0);
  const R = counts.length, rh = H / R, cell = Math.min(rh, W / Math.max(...counts));
  const { list: order, rnd } = seededShuffle(st.keys, `${me.name}|rev${ch}`);
  const xs = counts.map(c => Array.from({ length: c + 1 }, (_, i) => W * i / c));
  // 경계마다 혹 방향 (랜덤이지만 같은 순서로 늘 같게)
  const vDir = counts.map(c => Array.from({ length: c + 1 }, (_, i) => i === 0 || i === c ? 0 : (rnd() < .5 ? 1 : -1)));
  const hSegs = Array.from({ length: R + 1 }, (_, r) => {
    if (r === 0 || r === R) return null;
    const pts = [...new Set([...xs[r - 1], ...xs[r]].map(x => +x.toFixed(2)))].sort((a, b) => a - b);
    return pts.slice(1).map((x, i) => ({ x0: pts[i], x1: x, d: rnd() < .5 ? 1 : -1 }));
  });
  const pieces = [];
  counts.forEach((c, r) => {
    const y0 = r * rh, y1 = (r + 1) * rh;
    for (let i = 0; i < c; i++){
      const x0 = xs[r][i], x1 = xs[r][i + 1], segs = [];
      if (hSegs[r]) hSegs[r].filter(s => s.x0 >= x0 - .01 && s.x1 <= x1 + .01).forEach(s => segs.push(...pzEdge(s.x0, y0, s.x1, y0, s.d, cell)));
      else segs.push([[x1, y0]]);
      segs.push(...pzEdge(x1, y0, x1, y1, -vDir[r][i + 1], cell));
      if (hSegs[r + 1]){
        const fw = []; const list = hSegs[r + 1].filter(s => s.x0 >= x0 - .01 && s.x1 <= x1 + .01);
        list.forEach(s => fw.push(...pzEdge(s.x0, y1, s.x1, y1, s.d, cell)));
        segs.push(...pzReverse([x0, y1], fw));
      } else segs.push([[x0, y1]]);
      segs.push(...pzReverse([x0, y0], pzEdge(x0, y0, x0, y1, -vDir[r][i], cell)));
      pieces.push(`M${x0.toFixed(1)} ${y0.toFixed(1)}${pzPath(segs)}Z`);
    }
  });
  const solved = pieces.filter((_, i) => st.solved.has(order[i]));
  const todo = pieces.filter((_, i) => !st.solved.has(order[i]) && st.active.has(order[i]));   // 미션인데 아직 못 외운 조각
  const locked = pieces.filter((_, i) => !st.active.has(order[i]));                            // 아직 미션이 오지 않은 조각
  const cs = getComputedStyle(el);
  // 그 장 그림(제목 없는 것) — 없으면 이 달 디자인 그림으로 대신
  const chArt = memoArtOf(ch).plain;
  const coverArt = cssUrl(cs.getPropertyValue("--bk-cover-art"));
  const art = chArt ? new URL(chArt, location.origin).href : (coverArt || cssUrl(cs.getPropertyValue("--bk-page-art")));
  const fit = chArt || coverArt || /cover/.test(cs.getPropertyValue("--bk-page-art-size")) ? "slice" : "meet";
  const id = `pz-${el.id}`;
  // 그림은 쪽 전체에 꼭 맞춘다
  const img = (extra = "") => art ? `<image href="${escapeHtml(art)}" x="0" y="0" width="${PW0}" height="${PH0}" preserveAspectRatio="xMidYMid ${fit}"${extra}/>` : "";
  const rim = X0 || Y0; // 테두리 바깥 띠가 있는지
  el.insertAdjacentHTML("afterbegin", `
    <svg class="memo-puzzle${st.complete ? " is-complete" : ""}" viewBox="0 0 ${PW0} ${PH0}" aria-hidden="true">
      <defs>
        <clipPath id="${id}-c"><path transform="${T}" d="${solved.join("")}"/></clipPath>
        <clipPath id="${id}-o"><path clip-rule="evenodd" d="M0 0H${PW0}V${PH0}H0Z M${X0} ${Y0}v${H}h${W}v${-H}Z"/></clipPath>
        <filter id="${id}-f" x="-5%" y="-5%" width="110%" height="110%">
          <feGaussianBlur in="SourceAlpha" stdDeviation="${(cell * .035).toFixed(1)}" result="b"/>
          <feSpecularLighting in="b" surfaceScale="4" specularConstant=".7" specularExponent="48" lighting-color="#fff" result="s"><feDistantLight azimuth="225" elevation="40"/></feSpecularLighting>
          <feComposite in="s" in2="SourceAlpha" operator="in" result="s2"/>
          <feColorMatrix in="SourceGraphic" type="saturate" values="1.12" result="vivid"/>
          <feComponentTransfer in="vivid" result="crisp"><feFuncR type="linear" slope="1.06" intercept="-.03"/><feFuncG type="linear" slope="1.06" intercept="-.03"/><feFuncB type="linear" slope="1.06" intercept="-.03"/></feComponentTransfer>
          <feComposite in="crisp" in2="s2" operator="arithmetic" k2="1" k3=".5" result="lit"/>
          <feDropShadow in="lit" dx="0" dy="${(cell * .025).toFixed(1)}" stdDeviation="${(cell * .03).toFixed(1)}" flood-color="#4a2e12" flood-opacity=".38"/>
        </filter>
      </defs>
      ${img()}
      ${rim && art ? `<g filter="url(#${id}-f)"><g clip-path="url(#${id}-o)">${img()}</g></g>
      <path class="memo-puzzle__seam" d="M${X0} ${Y0}v${H}h${W}v${-H}Z"/>` : ""}
      <path class="memo-puzzle__veil" transform="${T}" d="${todo.join("")}"/>
      <path class="memo-puzzle__veil is-locked" transform="${T}" d="${locked.join("")}"/>
      ${solved.length ? `<g filter="url(#${id}-f)"><g clip-path="url(#${id}-c)">${img()}</g></g>
      <path class="memo-puzzle__seam" transform="${T}" d="${solved.join("")}"/>
      <path class="memo-puzzle__edge" d="${solved.join("")}" transform="translate(${(X0 + .8).toFixed(1)} ${(Y0 + .8).toFixed(1)})"/>` : ""}
      <path class="memo-puzzle__line" transform="${T}" d="${todo.join("")}"/>
      <path class="memo-puzzle__line is-locked" transform="${T}" d="${locked.join("")}"/>
    </svg>`);
  // (아래 "N장 퍼즐 ‹ ›" 막대는 뺐다 — 장에 들어가면 그 장 퍼즐이 저절로 보인다)
  // 그 장 퍼즐을 방금 다 맞췄을 때만 — 제목 있는 그림이 "빠밤!" 하고 뜬다.
  // (예전에 이미 다 맞춘 장은 암기를 열 때 갑자기 뜨지 않는다. 다 맞춘 퍼즐을 누르면 다시 볼 수 있다)
  const wasOpen = puzzleOpenSeen.has(ch);
  if (!st.complete) puzzleOpenSeen.add(ch);
  else if (wasOpen && el.offsetParent){ puzzleOpenSeen.delete(ch); setTimeout(() => showPuzzleWin(ch), 450); }
}
// 퍼즐을 그리는 모든 쪽 (넓은 화면 왼쪽 쪽 · 폰 목차 쪽 · 폰 퍼즐 창)
function renderAllPuzzles(){ ["bk-toc", "bk-toc-phone", "memo-puzzle-view"].forEach(id => renderMemoPuzzle(document.getElementById(id))); }
// ‹ › — 다른 장 퍼즐 보기 (이번 미션 장으로 돌아오면 다시 자동)
document.addEventListener("click", e => {
  const b = e.target.closest("[data-pz-go]"); if (!b) return;
  e.stopPropagation();
  const next = Math.max(1, Math.min(REVELATION.verses.length, puzzleChapter() + Number(b.dataset.pzGo)));
  pzChapter = next === memoMissionChapter() ? null : next;
  renderAllPuzzles();
});

/* ---------- 퍼즐 완성 — 제목 있는 그림 + 이름 + "암기 완료!" ---------- */
// 캔버스에 쓸 수 있는 색으로 — 디자인 값(color-mix 등)을 한 번 거쳐 바꾼다
function canvasColor(css, fallback){
  const x = (canvasColor.c = canvasColor.c || document.createElement("canvas").getContext("2d"));
  x.fillStyle = fallback; x.fillStyle = css || fallback;
  return x.fillStyle;
}
// 완성 그림 가운데에 — 맑은 흰 종이 카드(금빛 가는 테두리) 위에 어록 · ── ✝ ── · 출처
// 완성 그림 테두리 — 그림 바깥을 두르는 금빛 띠 하나 (안쪽 가는 줄 없이). 띠 폭 b, 그 안에 그림이 들어간다
function drawWinFrame(x, W, H, b){
  const gold = canvasColor(getComputedStyle(document.getElementById("bk")).getPropertyValue("--bk-gold").trim(), "#c9a25e");
  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, "#FFF1C9"); g.addColorStop(.3, gold); g.addColorStop(.55, "#F6DFA0"); g.addColorStop(1, "#A9772F");
  x.save();
  x.fillStyle = g;
  x.beginPath(); if (x.roundRect) x.roundRect(0, 0, W, H, b * 1.1); else x.rect(0, 0, W, H); x.fill();
  // 띠 바깥 가장자리 살짝 어둡게, 안쪽(그림 닿는 곳) 가장자리는 그늘 — 액자처럼 도톰해 보이게
  x.strokeStyle = "rgba(90,58,18,.55)"; x.lineWidth = 2;
  x.beginPath(); if (x.roundRect) x.roundRect(1, 1, W - 2, H - 2, b * 1.1); else x.rect(1, 1, W - 2, H - 2); x.stroke();
  x.strokeStyle = "rgba(70,45,12,.6)"; x.lineWidth = 3;
  x.beginPath(); if (x.roundRect) x.roundRect(b - 1.5, b - 1.5, W - b * 2 + 3, H - b * 2 + 3, b * .5); else x.rect(b - 1.5, b - 1.5, W - b * 2 + 3, H - b * 2 + 3); x.stroke();
  x.restore();
}
// 오른쪽 아래 — 크림빛 이름표 하나: 왼쪽에 월계관 완료 표시, 오른쪽에 "암기 완료" · 이름 · "요한계시록 9장"
function drawPuzzleSign(x, name, ch, Wd, Hd){
  const serif = getComputedStyle(document.documentElement).getPropertyValue("--serif").trim() || "serif";
  const sans = getComputedStyle(document.body).fontFamily || "sans-serif";
  const pad = Wd * .045;
  const tagFs = Wd * .026, nameFs = Wd * .058, chFs = Wd * .026;
  const tag = "암 기 완 료", chTxt = `${REVELATION.book} ${ch}장`;
  x.save();
  x.font = `800 ${tagFs}px ${sans}`; const tw = x.measureText(tag).width;
  x.font = `800 ${nameFs}px ${serif}`; const nw = x.measureText(name || "").width;
  x.font = `600 ${chFs}px ${serif}`; const cw = x.measureText(chTxt).width;
  const medal = Wd * .14, gap = Wd * .022, inX = Wd * .036, inY = Wd * .03;
  const textW = Math.max(tw, nw, cw);
  const cardW = Math.min(Wd - pad * 2, inX * 2 + medal + gap + textW);
  const cardH = inY * 2 + tagFs * 1.25 + nameFs * 1.15 + chFs * 1.2;
  const X = Wd - pad - cardW, Y = Hd - pad - cardH, R = cardH * .22;
  const rr = (a, b, w, h, r) => { x.beginPath(); if (x.roundRect) x.roundRect(a, b, w, h, r); else x.rect(a, b, w, h); };
  // 카드 — 그림자 + 크림빛 종이 + 금빛 테두리
  x.shadowColor = "rgba(40,24,8,.35)"; x.shadowBlur = Wd * .03; x.shadowOffsetY = Wd * .008;
  rr(X, Y, cardW, cardH, R); x.fillStyle = "rgba(255,250,240,.93)"; x.fill();
  x.shadowColor = "transparent";
  const gb = x.createLinearGradient(X, Y, X + cardW, Y + cardH);
  gb.addColorStop(0, "#E9C987"); gb.addColorStop(.5, "#C69A4E"); gb.addColorStop(1, "#E3BF78");
  x.strokeStyle = gb; x.lineWidth = Wd * .004; rr(X, Y, cardW, cardH, R); x.stroke();
  x.strokeStyle = "rgba(198,154,78,.4)"; x.lineWidth = 1; rr(X + Wd * .008, Y + Wd * .008, cardW - Wd * .016, cardH - Wd * .016, R * .75); x.stroke();
  // 완료 표시 — 표지 미션 단추의 "완료"와 같은 월계관
  drawLaurel(x, X + inX, Y + cardH / 2 - medal * 17 / 40, medal); // 그림의 세로 가운데(17)를 카드 가운데에
  // 글씨 세 줄
  const tx = X + inX + medal + gap;
  let ty = Y + inY;
  x.textAlign = "left"; x.textBaseline = "top";
  x.font = `800 ${tagFs}px ${sans}`; x.fillStyle = "#B0812F"; x.fillText(tag, tx, ty);
  ty += tagFs * 1.25;
  x.font = `800 ${nameFs}px ${serif}`; x.fillStyle = "#3A2814"; x.fillText(name || "", tx, ty, textW);
  ty += nameFs * 1.15;
  x.font = `600 ${chFs}px ${serif}`; x.fillStyle = "#8A6A40"; x.fillText(chTxt, tx, ty);
  x.restore();
}
// 완성 그림 — 그 장의 제목 있는 그림(없으면 제목 없는 그림 → 디자인 그림) 위에 이름·도장
function puzzleWinImage(ch){
  const cs = getComputedStyle(document.getElementById("bk"));
  const a = memoArtOf(ch);
  const art = (a.title || a.plain) ? new URL(a.title || a.plain, location.origin).href
    : cssUrl(cs.getPropertyValue("--bk-cover-art")) || cssUrl(cs.getPropertyValue("--bk-page-art"));
  const paper = cs.getPropertyValue("--bk-paper").trim() || "#fbf6ec";
  const me = getCurrentUser() || {};
  return new Promise(resolve => {
    const draw = img => {
      // 그림 비율 그대로 (없으면 쪽 비율)
      const Wd = 1000, Hd = img ? Math.round(Wd * img.naturalHeight / img.naturalWidth) : Math.round(Wd / .68);
      // 그림 바깥에 금빛 테두리 띠(b)를 두른다 — 테두리가 그림 위에 겹치지 않게, 캔버스를 띠만큼 키운다
      const b = Math.round(Wd * .026);
      const c = document.createElement("canvas"); c.width = Wd + b * 2; c.height = Hd + b * 2;
      const x = c.getContext("2d");
      drawWinFrame(x, c.width, c.height, b);
      x.save(); x.translate(b, b);
      x.beginPath(); if (x.roundRect) x.roundRect(0, 0, Wd, Hd, b * .5); else x.rect(0, 0, Wd, Hd); x.clip();
      x.fillStyle = paper; x.fillRect(0, 0, Wd, Hd);
      if (img) x.drawImage(img, 0, 0, Wd, Hd);
      drawPuzzleSign(x, me.name || "", ch, Wd, Hd);
      x.restore();
      try { resolve(c.toDataURL("image/jpeg", .92)); } catch { resolve(""); }
    };
    const go = () => {
      if (!art) return draw(null);
      const img = new Image(); img.crossOrigin = "anonymous";
      img.onload = () => draw(img); img.onerror = () => draw(null);
      img.src = art;
    };
    // 붓글씨 글꼴을 먼저 받아 둔다 (안 받으면 캔버스에 기본 글꼴로 그려진다)
    const f = document.fonts && document.fonts.load ? document.fonts.load(`40px 'Nanum Brush Script'`).catch(() => {}) : Promise.resolve();
    Promise.race([f, new Promise(r => setTimeout(r, 1500))]).then(go);
  });
}
async function showPuzzleWin(ch = puzzleChapter()){
  let box = document.getElementById("pz-win");
  if (!box){
    document.body.insertAdjacentHTML("beforeend", `
      <div class="pz-win" id="pz-win" hidden role="dialog" aria-label="퍼즐 완성">
        <div class="pz-win__flash"></div>
        <div class="pz-win__burst" aria-hidden="true"></div>
        <div class="pz-win__card">
          <p class="pz-win__title"></p>
          <img class="pz-win__img" alt="완성한 퍼즐 그림">
          <div class="pz-win__btns">
            <a class="btn btn--ghost pz-win__save">사진 저장</a>
            <button type="button" class="btn pz-win__close">닫기</button>
          </div>
        </div>
      </div>`);
    box = document.getElementById("pz-win");
    box.addEventListener("click", e => { if (e.target === box || e.target.closest(".pz-win__close")) box.hidden = true; });
  }
  box.querySelector(".pz-win__title").textContent = `빠밤! ${ch}장 퍼즐 완성 🎉`;
  const url = await puzzleWinImage(ch);
  box.querySelector(".pz-win__img").src = url;
  const save = box.querySelector(".pz-win__save");
  save.hidden = !url; save.href = url; save.download = `암기퍼즐-요한계시록${ch}장.jpg`;
  // 꽃가루 — 가운데에서 사방으로 터진다
  const colors = ["#f5c542", "#e8566c", "#5fb37a", "#5b8def", "#f08a3e", "#b77be0"];
  box.querySelector(".pz-win__burst").innerHTML = Array.from({ length: 46 }, (_, i) => {
    const a = Math.random() * Math.PI * 2, d = 160 + Math.random() * 260;
    return `<i style="--dx:${(Math.cos(a) * d).toFixed(0)}px;--dy:${(Math.sin(a) * d - 80).toFixed(0)}px;--r:${(Math.random() * 720 - 360).toFixed(0)}deg;--c:${colors[i % colors.length]};--t:${(.9 + Math.random() * .7).toFixed(2)}s"></i>`;
  }).join("");
  box.hidden = false;
  box.classList.remove("is-pop"); void box.offsetWidth; box.classList.add("is-pop"); // 다시 열어도 처음부터 움직이게
}
// 다 맞춘 퍼즐을 누르면 완성 그림(제목 있는 그림)을 다시 본다
document.addEventListener("click", e => {
  const pg = e.target.closest('#bk-toc[data-sec="memo"], #bk-toc-phone[data-sec="memo"], #memo-puzzle-view');
  if (!pg || !pg.querySelector(".memo-puzzle.is-complete")) return;
  if (e.target.closest("button, a, input, textarea, select")) return;
  showPuzzleWin();
});
// 좁은 화면 — "퍼즐" 단추를 누르면 퍼즐을 창으로. 넓은 화면의 왼쪽 쪽과 같은 모습이 되게
// 책(#bk)의 디자인 값(그림·색·모서리 문양·테두리)을 모두 옮겨 오고, 쪽 크기·비율도 넓은 화면의 한 쪽과 같게 한다
function openMemoPuzzleView(){
  let box = document.getElementById("memo-puzzle-modal");
  if (!box){
    document.body.insertAdjacentHTML("beforeend", `
      <div class="memo-puzzle-modal" id="memo-puzzle-modal" hidden>
        <div class="memo-puzzle-modal__wrap">
          <div class="memo-puzzle-modal__page" id="memo-puzzle-view" data-sec="memo"></div>
          <button type="button" class="memo-puzzle-modal__close" aria-label="닫기">✕</button>
        </div>
      </div>`);
    box = document.getElementById("memo-puzzle-modal");
    box.addEventListener("click", e => { if (e.target === box || e.target.closest(".memo-puzzle-modal__close")) box.hidden = true; });
  }
  const page = document.getElementById("memo-puzzle-view"), src = getComputedStyle(document.getElementById("bk"));
  const names = new Set(["--bk-cover-art", "--bk-page-art", "--bk-page-art-size", "--bk-page-art-pos", "--bk-paper", "--bk-gold", "--bk-gold-rgb",
    "--bk-corner-tl", "--bk-corner-tr", "--bk-corner-bl", "--bk-corner-br", "--bk-frame", "--bk-frame-slice", "--bk-frame-width", "--bk-shade"]);
  for (let i = 0; i < src.length; i++) if (src[i].startsWith("--bk-")) names.add(src[i]);
  names.forEach(v => {
    let val = src.getPropertyValue(v).trim();
    if (/url\(/.test(val)) val = val.replace(/url\(\s*["']?([^"')]+)["']?\s*\)/g, (m, u) => `url("${new URL(u, location.origin + "/css/style.css").href}")`);
    page.style.setProperty(v, val);
  });
  page.classList.toggle("is-art-theme", /bk-theme--d/.test(document.documentElement.className)); // 그림 디자인은 테두리가 쪽 끝 가까이
  box.hidden = false;
  renderMemoPuzzle(page);
}
function tocHTML(){
  if (homeSec === "memo"){
    return `
      `; // 제목은 오른쪽 쪽(암기 첫 화면)에 — 왼쪽 쪽은 퍼즐 그림만
  }
  const books = secBooks(homeSec), wk = weekKeys();
  const total = books.reduce((t, b) => t + b.chapters, 0), done = books.reduce((t, b) => t + bookDoneCount(b.book), 0);
  const weekAll = [...wk].filter(k => books.some(b => k.startsWith(b.book + "|")));
  const weekDone = weekAll.filter(k => bibleDone.has(k)).length;
  return `
    <div class="bk-toc__head"><h3>${homeSec === "ot" ? "구약" : "신약"}</h3><small>${books.length}권</small>${Marker.openBtn()}</div>
    <div class="bk-toc__stats">
      ${weekAll.length ? `<p><span>이번 주</span><b>${weekDone}</b> / ${weekAll.length}장</p>` : ""}
      <p><span>전체</span><b>${done}</b> / ${total}장</p>
    </div>
    <ol class="bk-toc__list">${books.map(b => {
      const d = bookDoneCount(b.book);
      let hasWeek = false; for (let c = 1; c <= b.chapters && !hasWeek; c++) hasWeek = wk.has(chapterKey(b.book, c));
      return `<li><button type="button" class="bk-toc__book${b.book === homeBook ? " is-on" : ""}${d === b.chapters ? " is-complete" : ""}${hasWeek ? " is-week" : ""}" data-bk-book="${escapeHtml(b.book)}">
        <span class="bk-toc__mark" aria-hidden="true"></span><span class="bk-toc__name">${escapeHtml(b.book)}</span><span class="bk-toc__dots"></span><span class="bk-toc__count"><i>${d}</i>/<i>${b.chapters}</i></span></button></li>`;
    }).join("")}</ol>`;
}

// 나눔 칸 자리 — 넓은 화면은 두 쪽을 합친 한 장(view-board), 폰은 오른쪽 쪽(장 자리)
function mountBoard(){
  const board = document.getElementById("bk-board");
  const dst = isPhoneBook() ? document.querySelector("#bk-page .bk__pane--ch") : document.getElementById("view-board");
  if (board.parentElement !== dst){ if (isPhoneBook()) dst.insertBefore(board, document.getElementById("bk-settings")); else dst.appendChild(board); }
  board.hidden = false;
  // 넓은 화면인데 아직 펼친 책 모양이면 — 두 쪽 한 장으로 연다 (다시 불러오기 등으로 여기 온 경우)
  if (!isPhoneBook() && homeSec === "board" && document.getElementById("view-board").hidden && !viewSwitching && !document.getElementById("bk").classList.contains("is-reading"))
    queueMicrotask(() => { if (homeSec === "board" && document.getElementById("view-board").hidden) showView("view-board"); });
}
function renderBookPages(){
  renderTabBadges();
  if (!homeSec) return;
  const isBoard = homeSec === "board", isSet = homeSec === "settings";
  document.getElementById("bk").classList.toggle("is-board", isBoard);
  if (isBoard) document.getElementById("bk").classList.remove("is-memo-sec"); // 암기 → 오답·뽑기 → 나눔으로 오면 남아서 나눔 제목이 숨었다
  document.getElementById("bk-board").hidden = !isBoard;
  document.getElementById("bk-settings").hidden = !isSet;
  document.getElementById("bk-chapters").hidden = isBoard || isSet;
  if (isSet){ renderSettingsPages(); return; }
  if (isBoard){
    const n = ((homeData && homeData.posts) || []).length;
    { const l = document.getElementById("board-list"); if (boardStick && l.clientHeight) l.scrollTop = l.scrollHeight; } // (폰) 쪽을 넘길 모습을 뜨기 전에 맨 아래로
    document.getElementById("bk").classList.add("is-step-ch");
    document.getElementById("btn-bk-toc").hidden = true;
    document.getElementById("bk-title").textContent = "나눔";
    document.getElementById("bk-count").textContent = document.getElementById("bk-board-count").textContent = homeData ? `글 ${n}개` : "";
    const left = document.getElementById("bk-toc");
    mountBoard();
    left.innerHTML = ""; // 나눔은 두 쪽을 합친 한 장에서 — 왼쪽 쪽은 비워 둔다 (넘기는 동안 안내 쪽이 비치지 않게)
    if (!stickerList) loadStickers();
    left.dataset.sec = "board";
    return;
  }
  const toc = tocHTML();
  // 목차를 다시 그려도 보던 자리를 지킨다 (같은 묶음이면 스크롤 그대로, 다른 묶음이면 고른 책이 보이게)
  ["bk-toc", "bk-toc-phone"].forEach(id => {
    const el = document.getElementById(id), old = el.querySelector(".bk-toc__list");
    // 같은 내용이면 다시 그리지 않는다 — 다 넘긴 뒤 새 자료가 와서 다시 그리면 목록이 움찔거렸다
    if (el.dataset.sec === homeSec && el._html === toc){ renderMemoPuzzle(el); return; } // (목록 없는 암기 목차도 — 다시 그리면 걷히는 그림이 처음부터 다시 움직였다)
    const keep = old && el.dataset.sec === homeSec ? old.scrollTop : null;
    el.innerHTML = toc; el._html = toc; el.dataset.sec = homeSec;
    renderMemoPuzzle(el);
    const list = el.querySelector(".bk-toc__list"); if (!list) return;
    if (keep !== null) list.scrollTop = keep;
    else {
      const on = list.querySelector(".is-on");
      if (on) list.scrollTop = on.offsetTop - list.offsetTop - list.clientHeight / 2 + on.offsetHeight / 2;
    }
  });
  document.getElementById("bk").classList.toggle("is-step-ch", homeStep === "ch");
  document.getElementById("btn-bk-toc").hidden = false;
  const box = document.getElementById("bk-chapters");

  document.getElementById("bk").classList.toggle("is-memo-sec", homeSec === "memo");
  if (homeSec === "memo"){
    // 계시록은 오른쪽 쪽에 암기 첫 화면(장 목록·암기 테스트·테스트 결과)이 바로 놓이므로
    // 책장 자체의 장 번호 목록은 두지 않는다 (빈 종이 — 넘기거나 펼치는 동안 따로 보이지 않게)
    document.getElementById("bk-title").textContent = "";
    document.getElementById("bk-count").textContent = "";
    box.innerHTML = ""; box._html = ""; box._book = null;
    return;
  }
  homeBookBySec[homeSec] = homeBook;
  const meta = BIBLE_BOOKS.find(x => x.book === homeBook), wk = weekKeys();
  document.getElementById("bk-title").textContent = homeBook;
  document.getElementById("bk-count").textContent = `${bookDoneCount(homeBook)} / ${meta.chapters}장`;
  const chHTML = Array.from({ length: meta.chapters }, (_, i) => {
    const c = i + 1, k = chapterKey(homeBook, c);
    return `<button type="button" class="bk__ch${bibleDone.has(k) ? " is-done" : ""}${wk.has(k) ? " is-week" : ""}" data-bk-ch="${c}"><span>${c}</span></button>`;
  }).join("");
  if (box._html !== chHTML){ const same = box._book === homeBook; box.innerHTML = chHTML; box._html = chHTML; box._book = homeBook; if (!same) box.scrollTop = 0; }
}

document.getElementById("bk-tabs").addEventListener("click", async e => {
  const go = e.target.closest("[data-bk-go]"), t = e.target.closest("[data-bk-sec]");
  if (!go && !t) return;
  // 넘기는 방향은 오른쪽 책갈피 순서(위 → 아래)로 정한다:
  // 지금 책갈피보다 아래 것을 누르면 오른쪽 쪽이 왼쪽으로(앞으로), 위 것을 누르면 왼쪽 쪽이 오른쪽으로(거꾸로)
  const tabs = [...document.querySelectorAll("#bk-tabs .bk__tab")];
  const curKey = !elOf("view-gacha").hidden ? "gacha" : !elOf("view-mistake").hidden ? "mistake" : !elOf("view-admin").hidden ? "settings" : homeSec;
  const curIdx = tabs.findIndex(b => (b.dataset.bkSec || b.dataset.bkGo) === curKey);
  const tabRev = curIdx >= 0 ? tabs.indexOf(go || t) < curIdx : null;
  // 지금 펼쳐 둔 책갈피를 또 누르면 아무 일도 없다 (덮거나 처음 화면으로 돌아가지 않는다)
  if (curIdx >= 0 && tabs[curIdx] === (go || t) && elOf("bk").classList.contains("is-open")) return;
  // 필사·암기 중(한 쪽을 크게 보는 중)에 책갈피를 누르면 — 책을 다시 펼친 모양으로 돌아가 그 책갈피를 연다
  if (document.getElementById("bk").classList.contains("is-reading")){
    if (!(await confirmLeaveMemoTest())) return;
    if (!go) bookOpenedFor = false; // 다른 책갈피로 옮기면 책은 펼친 채로
    // 지금 두 쪽 모습(암기 퍼즐·나눔 대화 등)을 먼저 본뜬다 — 책갈피를 열며 쪽 내용을 바꾸기 전에.
    // (예전엔 바꾼 뒤에 떠서, 넘기는 종이에 퍼즐·대화가 사라진 빈 쪽이 보였다)
    const snap = canTurn() && !turnPending ? captureView() : null;
    turnPending = true; // 아래 showView가 다시 뜨지 않게
    try {
      if (go) showView(`view-${go.dataset.bkGo}`);
      else {
        const sec = t.dataset.bkSec;
        if (sec === "memo"){ openHomeSection("memo"); showView("view-memo"); } // 암기는 바로 암기 첫 화면
        else if (sec === "board" && !isPhoneBook()){ homeSec = "board"; homeStep = "ch"; showView("view-board"); openHomeSection("board"); } // 나눔은 두 쪽을 합친 한 장
        else {
          homeSec = sec;
          // 폰(한 쪽만 보임)은 펼친 책에서 책갈피를 누를 때처럼 늘 목차(왼쪽 쪽)부터 — 암기에서 신약으로 가면 장 쪽이 먼저 떴다
          homeStep = (sec === "ot" || sec === "nt") && (isPhoneBook() || !homeBookBySec[sec]) ? "toc" : "ch";
          if (sec === "ot" || sec === "nt") homeBook = pickSecBook(sec); // 오른쪽 쪽에는 그 책갈피의 책 (신약 → 구약이면 창세기 등)
          showView("view-home");
        }
      }
    } finally { turnPending = false; }
    if (snap) scheduleTurn(snap, !!tabRev);
    return;
  }
  turnDirOverride = tabRev; queueMicrotask(() => { turnDirOverride = null; });
  if (go){ showView(`view-${go.dataset.bkGo}`); return; }
  // 펼친 책에서 다른 책갈피로 옮길 때는 바꾸기 전 모습을 먼저 찍어 두고 책장을 넘긴다
  const fromSec = homeSec, toSec = t.dataset.bkSec;
  const pre = fromSec && fromSec !== toSec && canTurn() && !turnPending ? captureView() : null;
  const turn = () => { if (pre) scheduleTurn(pre, !!tabRev); };
  // 암기 책갈피 — 펼친 책 위로 오른쪽 쪽이 커지며 바로 암기 첫 화면(1~22장 · 암기 테스트 · 테스트 결과)
  if (toSec === "memo"){ openHomeSection("memo"); turn(); showView("view-memo"); return; }
  // 나눔 책갈피 (넓은 화면) — 필사처럼 두 쪽을 합친 한 장으로
  if (toSec === "board" && !isPhoneBook()){ openHomeSection("board"); turn(); showView("view-board"); return; }
  if (fromSec === toSec && elOf("bk").classList.contains("is-open")) return; // 같은 책갈피 — 아무 일도 없다
  openHomeSection(toSec);
  turn();
});
document.getElementById("btn-bk-close").addEventListener("click", closeHomeBook);
// ✕ 책갈피 — 화면마다 있던 ‹ 목차 · ‹ 장 목록 · ‹ 닫기 · ‹ 홈 · ✕ 를 모두 숨기고 이것 하나로
// 앞 단계가 있는 화면 — 이 (숨겨 둔) 돌아가기 단추가 보이는 화면에서는 ✕ 대신 ‹ 뒤로가기
const GOBACK_IDS = ["btn-memo-back-chapter", "btn-memo-back-home", "btn-memo-review-back", "btn-memo-range-back",
  "btn-bible-back-book", "btn-memo-admin-back-exam", "btn-memo-admin-back-practice", "btn-admin-back-settings"]; // 관리자 화면 → 설정 (관리자 화면은 설정에서 들어온다)
function shownInBook(el){
  if (!el || el.hidden) return false;
  for (let p = el.parentElement; p && p.id !== "bk"; p = p.parentElement)
    if (p.hidden || getComputedStyle(p).display === "none") return false;
  return true;
}
// 폰은 한 쪽만 보이므로 구약·신약의 장 쪽(목차에서 책을 골라 들어온 쪽)도 앞 단계(목차)가 있다
function phoneTocBack(){
  const bk = elOf("bk");
  return isPhoneBook() && bk.classList.contains("is-open") && !bk.classList.contains("is-reading")
    && (homeSec === "ot" || homeSec === "nt") && homeStep === "ch";
}
const backTarget = () => elOf("bk").classList.contains("is-reading") ? GOBACK_IDS.map(elOf).find(shownInBook)
  : phoneTocBack() ? elOf("btn-bk-toc") : null;
function updateGoback(){
  const btn = elOf("bk-goback"), back = !!(Mistake.back() || backTarget()); // mistake.js — 오답노트의 작성·이전 기록
  if (btn.classList.contains("is-back") === back) return;
  btn.classList.toggle("is-back", back);
  const label = back ? "뒤로" : "책 덮기";
  btn.setAttribute("aria-label", label); btn.title = label;
}
// 화면이 바뀔 때마다(숨김·보임) 책갈피 모양을 다시 정한다
// 한 화면 그릴 때 한 번만 — 바뀔 때마다 바로 확인하면 그때마다 전체 배치를 다시 계산해 끊긴다
let gobackQueued = false;
function queueGoback(){ if (gobackQueued) return; gobackQueued = true; requestAnimationFrame(() => { gobackQueued = false; updateGoback(); }); }
new MutationObserver(queueGoback).observe(elOf("bk-reader-page"), { subtree: true, attributes: true, attributeFilter: ["hidden"] });
new MutationObserver(queueGoback).observe(elOf("bk"), { attributes: true, attributeFilter: ["class"] });
document.getElementById("bk-goback").addEventListener("click", () => {
  const inNote = Mistake.back(); if (inNote){ inNote(); return; }
  const prev = backTarget();
  if (prev){ backTurnUntil = performance.now() + 1500; prev.click(); return; } // 앞 단계가 있으면 한 단계 뒤로 (넘김은 거꾸로)
  // 그 밖에는 어느 화면에서든 바로 책을 덮는다
  const bk = elOf("bk");
  if (bk.classList.contains("is-reading")){
    stopTurn();
    // 덮는 동안에도 보던 화면 그대로 — 지금 모습을 책장에 붙여 두고 (다른 화면으로 바뀌어 보이지 않게) 다 덮인 뒤 뗀다
    const ghosts = isPhoneBook() ? [] : readerGhosts(bk.classList.contains("is-wide"));
    turnPending = true; // 홈으로 돌아가며 책장을 넘기지 않는다 — 곧바로 표지가 덮인다
    homeSec = null; showView("view-home");
    queueMicrotask(() => { turnPending = false; });
    attachGhosts(ghosts); closeGhosts = ghosts;
    setTimeout(() => ghosts.forEach(g => g.remove()), 1100);
  }
  closeHomeBook();
});
// 폰 — 장 쪽에서 목차로 (왼쪽 쪽이 오른쪽으로 넘어오듯 거꾸로 넘긴다)
document.getElementById("btn-bk-toc").addEventListener("click", () => {
  const pre = isPhoneBook() && canTurn() && !turnPending ? captureView() : null;
  homeStep = "toc"; renderBookPages();
  if (pre) scheduleTurn(pre, true);
});
// 목차에서 책 고르기 (왼쪽 쪽 / 폰 목차 모두) — 폰은 한 쪽만 보이므로 지금 쪽이 왼쪽으로 넘어가며 장 쪽이 나온다
["bk-toc", "bk-toc-phone"].forEach(id => document.getElementById(id).addEventListener("click", e => {
  if (e.target.closest("[data-bk-memo-home]")){ showView("view-memo"); return; }
  const b = e.target.closest("[data-bk-book]"); if (!b) return;
  const pre = id === "bk-toc-phone" && isPhoneBook() && canTurn() && !turnPending ? captureView() : null;
  homeBook = b.dataset.bkBook; homeStep = "ch"; renderBookPages();
  if (pre) scheduleTurn(pre, false);
}));
// 장 단추에 마우스를 올리면 그 장 본문을 미리 받아 둔다 (누르면 바로 펼쳐지게)
document.getElementById("bk-chapters").addEventListener("pointerover", e => {
  const ch = e.target.closest("[data-bk-ch]");
  if (ch && homeBook) fetchChapter(homeBook, Number(ch.dataset.bkCh)).catch(() => {});
});
document.getElementById("bk-chapters").addEventListener("click", e => {
  const ch = e.target.closest("[data-bk-ch]");
  if (ch){ bibleOrigin = "home"; bibleBook = homeBook; showView("view-bible"); openPilsaPanel(homeBook, Number(ch.dataset.bkCh)); return; }
  const m = e.target.closest("[data-bk-memo]");
  if (m){ memoPendingChapter = Number(m.dataset.bkMemo); showView("view-memo"); }
});
// 성경책 디자인 — 기본 제공 흰색 + 관리자가 "책 디자인" 탭에서 올린 디자인 (불러오기는 /themes/themes.js).
// 관리자가 달마다 정한 디자인을 모든 회원이 같이 본다 (정하지 않은 달은 기본 디자인).
// <html>에 bk-theme--<디자인> 을 붙여 책과 안내 창이 같은 디자인을 따른다
function bookColor(){ return window.bookThemeChosen(); }
try { localStorage.removeItem("pilsa_book_color"); } catch {} // 예전에 회원이 고르던 값 — 이제 쓰지 않는다
// 최신 디자인 목록을 서버에서 (로그인 없이도 — 로그인 표지도 디자인을 따른다)
async function refreshBookThemes(){
  try {
    const res = await fetch("/api/themes", { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    window.bookThemeSetList(data);
    if (!document.getElementById("bk-settings").hidden) renderSettingsPages();
    renderAllPuzzles(); // 장마다 퍼즐 그림이 새로 왔을 수 있다
    return data;
  } catch { return null; } // 서버가 안 되면 담아 둔 목록 그대로
}
refreshBookThemes();

// 설정 — 넓은 화면: 왼쪽 쪽 = 내 계정, 오른쪽 쪽 = 화면 설정 / 폰: 한 쪽에 모두
function renderSettingsPages(){
  document.getElementById("bk").classList.remove("is-memo-sec");
  const me = getCurrentUser() || {};
  const dark = document.documentElement.dataset.theme === "dark";
  const switchHTML = (id, on, label, note) => `
    <label class="bk-set__row">
      <span class="bk-set__label">${label}${note ? `<small>${note}</small>` : ""}</span>
      <span class="memo-keep-test bk-set__switch"><input type="checkbox" data-set="${id}"${on ? " checked" : ""}><span class="memo-keep-test__switch" aria-hidden="true"></span></span>
    </label>`;
  const prefs = `
    <h4 class="bk-set__group">화면</h4>
    ${switchHTML("dark", dark, "다크 모드", "어두운 곳에서 눈이 편해요 · 이 기기에 기억")}
    <h4 class="bk-set__group">말씀 보관함</h4>
    ${switchHTML("askFolder", Marker.askFolderOn(), "칠할 때 폴더 고르기", "끄면 칠만 하고, 폴더는 나중에 말씀 보관함에서 골라요 · 이 기기에 기억")}
    <h4 class="bk-set__group">계시록 암기</h4>
    ${switchHTML("keepTest", memoKeepTestOn(), "바로 테스트", "테스트 중 앞·뒤 절로 넘기면 본문 없이 바로 가린 채로 열어요")}`;
  const account = `
    <div class="bk-set__me">
      <span class="bk-set__avatar">${escapeHtml((me.name || "?").slice(0, 1))}</span>
      <div><b>${escapeHtml(me.name || "")}</b><small>${me.role === "admin" ? "전체 관리자" : adminTabs().length ? "관리 권한 있음" : "회원"}</small></div>
    </div>
    <button type="button" class="bk-set__btn" data-hl-open>말씀 보관함 <span>›</span></button>
    ${adminTabs().length ? `<button type="button" class="bk-set__btn" data-set-go="admin">관리자 화면 <span>›</span></button>` : ""}
    <button type="button" class="bk-set__btn is-danger" data-set-go="logout">로그아웃 <span>›</span></button>`;
  document.getElementById("btn-bk-toc").hidden = true;
  document.getElementById("bk").classList.add("is-step-ch");
  document.getElementById("bk-title").textContent = "설정";
  document.getElementById("bk-count").textContent = "";
  const left = document.getElementById("bk-toc");
  left.dataset.sec = "settings";
  if (isPhoneBook()){
    left.innerHTML = "";
    document.getElementById("bk-settings").innerHTML = `<h4 class="bk-set__group">계정</h4>` + account + prefs; // 계정이 위, 화면 설정이 아래
  } else {
    left.innerHTML = `<div class="bk-toc__head"><h3>설정</h3><small>내 계정</small></div>` + account;
    document.getElementById("bk-settings").innerHTML = prefs;
  }
}
async function onSettingsClick(e){
  const go = e.target.closest("[data-set-go]");
  if (!go || !(await confirmLeaveMemoTest())) return; // 범위 암기 시험 중이면 옮기기 전에 한 번 묻는다
  if (go.dataset.setGo === "admin") showView("view-admin"); else logout();
}
function onSettingsChange(e){
  const cb = e.target.closest("[data-set]"); if (!cb) return;
  if (cb.dataset.set === "dark"){
    applyTheme(cb.checked);
  } else if (cb.dataset.set === "askFolder"){
    Marker.setAskFolder(cb.checked);
  } else if (cb.dataset.set === "keepTest"){
    try { localStorage.setItem(MEMO_KEEP_TEST_KEY, cb.checked ? "1" : "0"); } catch { /* 이번 방문에만 */ }
    const memoCb = document.getElementById("memo-keep-test"); if (memoCb) memoCb.checked = cb.checked;
  }
}
["bk-settings", "bk-toc"].forEach(id => {
  document.getElementById(id).addEventListener("click", onSettingsClick);
  document.getElementById(id).addEventListener("change", onSettingsChange);
});
window.matchMedia(BOOK_ONE_PAGE).addEventListener("change", () => { if (homeSec) renderBookPages(); });
// 필사·암기 화면에서 돌아올 때 — 성경책에서 왔으면 그 책을 펼친 채로 홈으로
function backToHomeBook(book, mode){
  homeSec = mode === "memo" ? "memo" : secOf(book);
  if (homeSec !== "memo") homeBook = book;
  homeStep = "ch";
  showView("view-home");
}

// 프로필 — 카톡처럼 진한 색 둥근 네모에 흰 글자. 색은 이름마다 늘 같게 (익명은 회색 사람 모양)
const AVATAR_COLORS = ["#E8833A", "#D9534F", "#3B8FD9", "#2FA572", "#8E5BD0", "#D4A017", "#E0609A", "#2BA3B5", "#6B7FD7", "#B8733A"];
function avatarHTML(author, anonymous){
  if (anonymous) return `<span class="board-avatar is-anon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="9" r="4.2" fill="currentColor"/><path d="M4 21c.6-4.4 4-6.8 8-6.8s7.4 2.4 8 6.8z" fill="currentColor"/></svg></span>`;
  let h = 0; for (const ch of String(author || "")) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return `<span class="board-avatar" style="--av:${AVATAR_COLORS[h % AVATAR_COLORS.length]}" aria-hidden="true">${escapeHtml([...String(author || "")][0] || "?")}</span>`;
}

/* 나눔 — 카톡 채팅방처럼: 옛 글이 위, 새 글이 아래. 내 글은 오른쪽 노란 말풍선, 다른 사람 글은 왼쪽 흰 말풍선.
   날짜가 바뀌면 가운데 날짜 띠. 말풍선 아래 반응(기본 다섯 + 관리자 이모티콘)과 댓글 */
const CHAT_DAYS = ["일", "월", "화", "수", "목", "금", "토"];
function chatTime(at){
  const t = new Date(at); if (isNaN(t)) return "";
  const h = t.getHours();
  return `${h < 12 ? "오전" : "오후"} ${h % 12 || 12}:${String(t.getMinutes()).padStart(2, "0")}`;
}
function chatDay(at){
  const t = new Date(at); if (isNaN(t)) return "";
  return `${t.getFullYear()}년 ${t.getMonth() + 1}월 ${t.getDate()}일 ${CHAT_DAYS[t.getDay()]}요일`;
}
// 말풍선 하나 (이모티콘이면 크게, 글이 함께 있으면 그 아래 말풍선)
function chatBodyHTML(text, cls){
  const { id, photos, rest } = parseSticker(text);
  const pics = photos.length ? `<div class="chat-photos is-n${Math.min(photos.length, 4)}">${photos.map(p => `<button type="button" class="chat-photo" data-photo-view="${escapeHtml(p)}" aria-label="사진 크게 보기"><img src="/api/photos/${encodeURIComponent(p)}" alt="" loading="lazy" draggable="false"></button>`).join("")}</div>` : "";
  return pics + (id ? stickerImgHTML(id, `${cls}-sticker`) : "") + (rest.trim() ? `<p class="${cls}-bubble">${escapeHtml(rest)}</p>` : "");
}
function reactLabelHTML(e){ return e.startsWith("s:") ? stickerImgHTML(e.slice(2), "board-react__img") : `<span class="board-react__emoji">${e}</span>`; }

// 댓글은 아래 기본 입력 칸에서 쓴다 — "댓글"을 누르면 그 글에 다는 댓글 모드 (입력 칸 위에 "○○님 글에 댓글" 줄)
let boardReplyTo = null;
function setBoardReply(id){
  const p = id && homeData && homeData.posts.find(x => x.id === id);
  boardReplyTo = p ? id : null;
  const bar = document.getElementById("board-reply"), ta = document.getElementById("board-compose-text");
  bar.hidden = !p;
  if (p){
    const { rest, id: st, photos } = parseSticker(p.text);
    const peek = rest.trim().replace(/\s+/g, " ") || (photos.length ? "사진" : st ? "이모티콘" : "");
    bar.querySelector(".chat-reply__who").textContent = p.mine ? "내 글" : `${p.author}님 글`;
    bar.querySelector(".chat-reply__peek").textContent = peek;
  }
  ta.placeholder = p ? "댓글 달기" : "함께 나누고 싶은 이야기";
  document.getElementById("btn-board-post").textContent = p ? "등록" : "전송";
  document.querySelectorAll("#board-list .chat-msg").forEach(m => {
    const on = !!p && m.dataset.post === id;
    m.classList.toggle("is-replying", on);
    const t = m.querySelector("[data-toggle-comments]"); if (t){ t.classList.toggle("is-open", on); t.setAttribute("aria-pressed", String(on)); }
  });
}
// 나눔 목록이 실제로 화면에 보이면 — 지금까지 글을 다 본 것으로 하고 책갈피 숫자를 지운다
// (넓은 화면·폰·책 펼침 방식과 상관없이 목록이 보이는지로만 판단)
function boardSeenIfShown(){
  const list = document.getElementById("board-list");
  if (!list || !list.clientHeight || document.visibilityState !== "visible") return;
  markBoardSeen();
  const b = document.getElementById("bk-badge-board"); if (b){ b.textContent = 0; b.hidden = true; }
}
function renderBoard(){
  queueMicrotask(boardSeenIfShown);
  const list = document.getElementById("board-list");
  if (boardReplyTo && !((homeData && homeData.posts) || []).some(p => p.id === boardReplyTo)) setBoardReply(null); // 그 글이 지워졌으면 댓글 모드도 끝
  const posts = ((homeData && homeData.posts) || []).slice().reverse(); // 서버는 새 글이 먼저 — 채팅방은 옛 글부터
  if (!posts.length){ list.innerHTML = `<p class="board-empty">아직 올라온 글이 없어요. 첫 이야기를 남겨 주세요!</p>`; return; }
  let lastDay = "";
  list.innerHTML = posts.map(p => {
    const day = chatDay(p.at), sep = day && day !== lastDay ? `<div class="chat-day"><span>${day}</span></div>` : "";
    lastDay = day || lastDay;
    const open = boardReplyTo === p.id; // 댓글 목록은 늘 펼쳐 둔다 — "댓글" 단추는 이 글에 댓글 쓰기(켜짐 = 지금 댓글 다는 중)
    const shown = ((homeData && homeData.emojis) || []).filter(e => p.reactions[e] > 0); // 반응은 기본 다섯 개만
    const reacts = shown.map(e => `<button type="button" class="board-react has-count${p.myReactions.includes(e) ? " is-on" : ""}" data-react="${escapeHtml(e)}" aria-pressed="${p.myReactions.includes(e)}">${reactLabelHTML(e)}<span class="board-react__n">${p.reactions[e]}</span></button>`).join("");
    // 댓글 — 그 글 바로 밑에 줄 하나로 이어 달린다 (글이 있는 쪽에 붙어서, 작은 프로필·말풍선)
    const comments = p.comments.map(c => `
      <li class="chat-cmt${c.mine ? " is-mine" : ""}">
        ${avatarHTML(c.author, c.anonymous || c.author === "익명")}
        <div class="chat-cmt__main">
          <span class="chat-cmt__who">${escapeHtml(c.author)}${c.isPostAuthor ? `<span class="board-badge">글쓴이</span>` : ""}${c.mine ? `<span class="board-badge board-badge--me">나</span>` : ""}</span>
          <div class="chat-cmt__row">
            <div class="chat-cmt__bubble">${chatBodyHTML(c.text, "chat-cmt")}</div>
            <span class="chat-cmt__meta">${c.canDelete ? `<button type="button" class="board-del" data-del-comment="${escapeHtml(c.id)}">삭제</button>` : ""}<span>${chatTime(c.at)}</span></span>
          </div>
        </div>
      </li>`).join("");
    return `${sep}
      <article class="chat-msg${p.mine ? " is-mine" : ""}${boardReplyTo === p.id ? " is-replying" : ""}" data-post="${escapeHtml(p.id)}">
        ${p.mine ? "" : avatarHTML(p.author, p.anonymous)}
        <div class="chat-msg__main">
          ${p.mine ? (p.anonymous ? `<div class="chat-msg__name"><span class="board-badge board-badge--me">익명으로 올림</span></div>` : "") : `<div class="chat-msg__name">${escapeHtml(p.author)}</div>`}
          <div class="chat-msg__row">
            <div class="chat-msg__body">${chatBodyHTML(p.text, "chat-msg")}</div>
            <span class="chat-msg__meta">${p.canDelete ? `<button type="button" class="board-del" data-del-post>삭제</button>` : ""}<span>${chatTime(p.at)}</span></span>
          </div>
          <div class="chat-msg__tools">
            ${reacts}
            <button type="button" class="chat-tool" data-react-pick aria-label="반응 달기" title="반응 달기">☺︎＋</button>
            <button type="button" class="chat-tool${open ? " is-open" : ""}" data-toggle-comments aria-pressed="${open}">댓글${p.comments.length ? ` <b>${p.comments.length}</b>` : ""}</button>
          </div>
          <div class="chat-cmts" ${p.comments.length ? "" : "hidden"}>
            <ul class="chat-cmt-list">${comments}</ul>
          </div>
        </div>
      </article>`;
  }).join("");
  if (boardStick) boardToBottom(); // 최신 글(맨 아래)을 보고 있으면 다시 그린 뒤에도 맨 아래로
}
// 나눔은 늘 최신 글(맨 아래)을 보여 준다 — 열 때마다 맨 아래로, 사진이 늦게 떠서 길어져도 따라 내려간다.
// 위로 올려 옛 글을 보는 동안만 그 자리에 둔다 (다시 맨 아래로 내리면 또 따라간다)
var boardStick = true; // (var — 이 줄보다 먼저 도는 showView에서도 쓴다)
function boardToBottom(){
  const list = document.getElementById("board-list");
  list.scrollTop = list.scrollHeight;
  requestAnimationFrame(() => { if (boardStick) list.scrollTop = list.scrollHeight; });
}
{
  const list = document.getElementById("board-list");
  // 사람이 직접 올렸을 때만 맨 아래 따라가기를 멈춘다 — 화면이 바뀌며 저절로 생기는 스크롤(크기 변화 등)로는 멈추지 않게
  let userAt = 0;
  const mark = () => { userAt = performance.now(); };
  ["wheel", "touchmove", "pointerdown", "keydown"].forEach(t => list.addEventListener(t, mark, { passive: true }));
  list.addEventListener("scroll", () => {
    if (!list.clientHeight) return;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    if (atBottom) boardStick = true;
    else if (performance.now() - userAt < 1000) boardStick = false;
  }, { passive: true });
  list.addEventListener("load", () => { if (boardStick) list.scrollTop = list.scrollHeight; }, true); // 사진·이모티콘이 떠서 길어지면
  // 나눔이 화면에 나타날 때(크기가 0 → 생김) — 늘 맨 아래 최신 글부터
  let shownH = 0;
  new ResizeObserver(() => {
    const h = list.clientHeight;
    if (h && !shownH){ boardStick = true; boardToBottom(); refreshBoardQuiet(); boardSeenIfShown(); }
    else if (h && boardStick) list.scrollTop = list.scrollHeight; // 입력 칸이 커져 목록이 줄어도 최신 글이 가려지지 않게
    shownH = h;
  }).observe(list);
  // 나눔을 보고 있는 동안 20초마다 새 글을 받아 온다 — 실시간으로 이어져 있으면 2분마다만(빠진 것이 없는지)
  setInterval(() => {
    if (list.clientHeight && document.visibilityState === "visible" && !(liveOn && Date.now() - boardLoadedAt < 115000)) refreshBoardQuiet();
  }, 20000);
  document.addEventListener("visibilitychange", boardSeenIfShown);
}
// 조용히 새로 받아 오기 — 바뀐 게 있을 때만 다시 그리고, 반응 고르는 중이면 다음 번에
let boardQuietBusy = false;
async function refreshBoardQuiet(){
  if (boardQuietBusy || !getCurrentUser()) return;
  boardQuietBusy = true;
  try {
    const before = JSON.stringify(homeData && homeData.posts);
    const d = await loadBoard();
    if (!d || !Array.isArray(d.posts) || document.querySelector("#board-list .chat-react-row")) return;
    homeData = d;
    if (JSON.stringify(d.posts) !== before) drawHome();
  } catch {} finally { boardQuietBusy = false; }
}

/* ---------- 나눔 실시간 (서버: netlify/functions/_live.js) ----------
   새 글·댓글·반응이 Pusher로 바로 온다. 이어지지 않으면 위의 20초 확인이 그대로 일한다 */
var livePusher = null, liveOn = false, liveLoading = false, boardLoadedAt = 0;
var liveRecent = []; // 방금 바뀐 것들 { at, change } — 서버가 몇 초 전 것을 담아 두고 답해도 방금 온 글이 사라지지 않게 다시 얹는다
async function loadBoard(){
  const token = AUTH.token, d = await api("/home");
  if (!token || AUTH.token !== token) return d; // 받는 사이 로그아웃했다
  boardLoadedAt = Date.now();
  liveRecent = liveRecent.filter(r => Date.now() - r.at < 20000);
  liveRecent.forEach(r => applyChange(d.posts, r.change));
  startLive(d.live);
  return d;
}
// 글 목록(새 글이 먼저)에 바뀐 것 하나를 얹는다 — 같은 것을 두 번 얹어도 결과가 같다
function applyChange(posts, c){
  const me = getCurrentUser() || {};
  const own = x => { const mine = !!c.mine || (!x.anonymous && x.author === me.name); return { ...x, mine, canDelete: mine || can("board.delete") }; };
  const p = c.postId && posts.find(x => x.id === c.postId);
  if (c.type === "post"){
    if (!posts.some(x => x.id === c.post.id)) posts.unshift({ ...own(c.post), reactions: {}, myReactions: [], reactors: {}, comments: [] });
  } else if (c.type === "deletePost"){
    const i = posts.findIndex(x => x.id === c.id); if (i >= 0) posts.splice(i, 1);
  } else if (c.type === "deleteComment"){
    posts.forEach(x => { x.comments = x.comments.filter(y => y.id !== c.id); });
  } else if (c.type === "comment" && p){
    if (!p.comments.some(y => y.id === c.comment.id)) p.comments.push(own(c.comment));
  } else if (c.type === "react" && p){
    const names = ((p.reactors || {})[c.emoji] || []).filter(n => n !== c.name);
    if (c.on) names.push(c.name);
    p.reactors = { ...p.reactors, [c.emoji]: names };
    p.reactions[c.emoji] = names.length;
    if (c.name === me.name) p.myReactions = [...p.myReactions.filter(e => e !== c.emoji), ...(c.on ? [c.emoji] : [])];
  }
}
function gotChange(change){
  if (change.type === "refresh"){ setTimeout(refreshBoardQuiet, 9000); return; } // 너무 긴 글 — 서버가 담아 둔 것(8초)이 지난 뒤 받는다
  liveRecent.push({ at: Date.now(), change });
  if (!homeData || !homeData.posts) return;
  applyChange(homeData.posts, change);
  drawLive();
}
// 반응을 고르는 중이면 다 고른 뒤에 그린다
let liveDrawTimer = 0;
function drawLive(){
  clearTimeout(liveDrawTimer);
  if (document.querySelector("#board-list .chat-react-row")){ liveDrawTimer = setTimeout(drawLive, 500); return; }
  if (!homeData || !homeData.posts) return;
  if (homeSec === "board") elOf("bk-count").textContent = elOf("bk-board-count").textContent = `글 ${homeData.posts.length}개`;
  renderTabBadges(); renderBoard();
}
// 글쓰기·지우기·반응 — 서버가 돌려준 바뀐 것을 내 화면에도 기억해 둔다
async function boardPost(body){
  const socketId = liveOn && livePusher ? livePusher.connection.socket_id : undefined;
  const r = await api("/home", { method: "POST", body: { ...body, socketId } });
  if (r.change) liveRecent.push({ at: Date.now(), change: { ...r.change, mine: true } });
  return r;
}
async function startLive(conf){
  if (!conf || livePusher || liveLoading) return;
  liveLoading = true;
  try {
    if (!window.Pusher) await new Promise((ok, no) => {
      const s = document.createElement("script");
      s.src = "https://js.pusher.com/8.4.0/pusher.min.js"; s.onload = ok; s.onerror = () => { s.remove(); no(new Error("live")); };
      document.head.appendChild(s);
    });
    if (!getCurrentUser() || livePusher) return;
    const pusher = livePusher = new window.Pusher(conf.key, {
      cluster: conf.cluster,
      channelAuthorization: { customHandler: ({ socketId }, done) => api("/home", { method: "POST", body: { action: "liveAuth", socketId } }).then(r => done(null, { auth: r.auth }), err => done(err, null)) },
    });
    const ch = pusher.subscribe(conf.channel);
    let joined = false;
    ch.bind("pusher:subscription_succeeded", () => {
      if (livePusher !== pusher) return;
      liveOn = true;
      if (joined) refreshBoardQuiet(); // 끊겼다 다시 이어짐 — 그 사이 글을 받아 온다
      joined = true;
    });
    ch.bind("change", c => { if (livePusher === pusher) gotChange(c); });
    pusher.connection.bind("state_change", s => { if (livePusher === pusher && s.current !== "connected") liveOn = false; });
  } catch { /* 실시간이 안 되면 20초 확인으로 */ } finally { liveLoading = false; }
}
function stopLive(){
  const p = livePusher; livePusher = null; liveOn = false; liveRecent = [];
  if (p) p.disconnect();
}

/* 이모티콘 고르는 판 — 입력 칸 위에 뜬다. 쓰임: 글에 붙이기 / 댓글에 붙이기 / 반응 달기 */
const boardPicker = document.getElementById("board-picker");
let pickerFor = null; // { kind:"compose" } (글에 붙일 이모티콘) | { kind:"comment", form } (댓글에 붙일 이모티콘) | { kind:"react", postId } (기본 다섯 개 반응)
async function openBoardPicker(target){
  if (pickerFor && pickerFor.kind === target.kind && pickerFor.form === target.form && pickerFor.postId === target.postId && !boardPicker.hidden){ closeBoardPicker(); return; }
  pickerFor = target;
  const draw = () => {
    const stickers = stickerList || [];
    const basics = target.kind === "react" ? ((homeData && homeData.emojis) || []) : [];
    const mine = target.kind === "react" ? ((homeData.posts.find(x => x.id === target.postId) || {}).myReactions || []) : [];
    boardPicker.innerHTML = `
      <div class="board-picker__head"><b>${target.kind === "react" ? "반응 달기" : "이모티콘"}</b><button type="button" class="board-picker__close" data-picker-close aria-label="닫기">✕</button></div>
      ${basics.length ? `<div class="board-picker__basics">${basics.map(e => `<button type="button" class="${mine.includes(e) ? "is-on" : ""}" data-pick-emoji="${e}">${e}</button>`).join("")}</div>` : ""}
      ${target.kind === "react" ? "" : `<div class="board-picker__grid">${stickers.length
        ? stickers.map(s => `<button type="button" class="${mine.includes("s:" + s.id) ? "is-on" : ""}" data-pick-sticker="${escapeHtml(s.id)}" title="${escapeHtml(s.name)}"><img src="${stickerURL(s.id)}" alt="${escapeHtml(s.name)}" loading="lazy" draggable="false"></button>`).join("")
        : `<p class="board-picker__empty">${stickerList ? "아직 이모티콘이 없어요." : "불러오는 중…"}</p>`}</div>`}`;
  };
  draw();
  boardPicker.hidden = false;
  placeBoardPicker();
  if (!stickerList && target.kind !== "react"){ await loadStickers(); if (pickerFor === target) draw(); }
}
function closeBoardPicker(){ boardPicker.hidden = true; pickerFor = null; }
// 카톡처럼 — 입력 칸 바로 위에 한 줄로 떠 있게 (입력 칸 높이가 바뀌어도 그 위에)
function placeBoardPicker(){
  if (boardPicker.hidden) return;
  const board = boardPicker.parentElement, form = document.getElementById("board-compose");
  if (!board || !form) return;
  boardPicker.style.bottom = Math.max(0, board.clientHeight - form.offsetTop) + 8 + "px";
}
new ResizeObserver(placeBoardPicker).observe(document.getElementById("board-compose"));
// 보낼 이모티콘을 입력 칸 위에 미리 보여 준다 (✕로 뺀다)
// 보낼 것 미리 보기 — 이모티콘(하나)과 사진(네 장까지). id = 이모티콘 (undefined면 그대로 둔다)
function setPending(form, id){
  if (id !== undefined) form.dataset.sticker = id || "";
  if (id === "") form._photos = form._photos || [];
  const st = form.dataset.sticker || "", photos = form._photos || [];
  const box = form.querySelector(".chat-pending");
  box.hidden = !st && !photos.length;
  (form._urls || []).forEach(u => URL.revokeObjectURL(u));
  form._urls = photos.map(f => URL.createObjectURL(f));
  box.innerHTML = form._urls.map((u, i) => `<span class="chat-pending__item"><img class="chat-pending__img is-photo" src="${u}" alt=""><button type="button" class="chat-pending__x" data-pending-photo="${i}" aria-label="사진 빼기">✕</button></span>`).join("")
    + (st ? `<span class="chat-pending__item">${stickerImgHTML(st, "chat-pending__img")}<button type="button" class="chat-pending__x" data-pending-x aria-label="이모티콘 빼기">✕</button></span>` : "");
}
function clearPending(form){ form._photos = []; setPending(form, ""); }
// 사진 고르기 · 빼기 (글 입력 칸, 댓글 칸 모두)
function onPhotoUi(e){
  const form = e.target.closest("form"); if (!form) return false;
  if (e.target.closest("[data-photo-pick]")){ form.querySelector(".chat-photo-input").click(); return true; }
  const x = e.target.closest("[data-pending-photo]");
  if (x){ (form._photos || []).splice(+x.dataset.pendingPhoto, 1); setPending(form); return true; }
  return false;
}
// 내 컴퓨터의 시험용 주소 — 글은 진짜 시트로 가지만 사진은 이 컴퓨터에만 남아, 실제 사이트에서는 사진이 비어 보인다
const IS_LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
async function onPhotoPicked(e){
  const inp = e.target.closest(".chat-photo-input"); if (!inp) return;
  const form = inp.closest("form"), picked = [...inp.files], files = picked.filter(f => f.type.startsWith("image/"));
  inp.value = "";
  if (files.length < picked.length) showAlertModal("올릴 수 없는 사진이 있어요.\nJPG나 PNG로 바꿔서 올려 주세요.");
  if (!files.length) return;
  if (IS_LOCAL && !(await showConfirmModal("지금은 시험용 주소예요.\n여기서 올린 사진은 이 컴퓨터에서만 보이고, 다른 사람에게는 보이지 않아요.", "그래도 올리기"))) return;
  form._photos = [...(form._photos || []), ...files];
  if (form._photos.length > 4){ form._photos = form._photos.slice(0, 4); showAlertModal("사진은 한 번에 네 장까지 올릴 수 있어요."); }
  setPending(form);
}
document.getElementById("board-compose").addEventListener("change", onPhotoPicked);
document.getElementById("board-list").addEventListener("change", onPhotoPicked);
// 사진을 올릴 크기로 — 긴 쪽 1600px 안, JPEG (GIF는 움직임이 그대로 남게 3MB 안이면 그대로)
async function photoPrep(f){
  if (f.type === "image/gif" && f.size <= 3 * 1024 * 1024) return { type: f.type, data: await fileToBase64(f) };
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("사진을 열지 못했어요. (아이폰 HEIC 사진이면 JPG로 바꿔 올려 주세요)")); i.src = url; });
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    return { type: "image/jpeg", data: c.toDataURL("image/jpeg", .84).split(",")[1] };
  } finally { URL.revokeObjectURL(url); }
}
// 보낼 글 만들기 — 사진을 먼저 올려 번호를 받고, 맨 앞에 표시로 붙인다
async function buildChatText(form, words){
  const ids = [];
  for (const f of form._photos || []){ const r = await api("/photos", { method: "POST", body: await photoPrep(f) }); ids.push(r.id); }
  const st = form.dataset.sticker || "";
  const tags = ids.map(id => `[[p:${id}]]`).join("") + (st ? `[[s:${st}]]` : "");
  return tags + (tags && words ? "\n" : "") + words;
}
// 사진을 못 불러오면 두 번 더 해 보고, 그래도 안 되면 그 자리에 알린다
function reloadPhoto(btn, tries){
  btn.dataset.tries = tries; btn.classList.remove("is-fail");
  const img = btn.querySelector("img"); img.loading = "eager";
  img.src = `/api/photos/${encodeURIComponent(btn.dataset.photoView)}?r=${Date.now()}`;
}
document.getElementById("board-list").addEventListener("error", e => {
  const btn = e.target.closest && e.target.closest(".chat-photo"); if (!btn) return;
  const tries = Number(btn.dataset.tries) || 0;
  if (tries < 2){ setTimeout(() => { if (btn.isConnected) reloadPhoto(btn, tries + 1); }, 1500 * (tries + 1)); return; }
  btn.dataset.fail = IS_LOCAL ? "이 컴퓨터에는 없는 사진이에요. 실제 사이트에서 확인해 주세요." : "사진을 불러오지 못했어요. 눌러서 다시 시도";
  btn.setAttribute("aria-label", btn.dataset.fail);
  btn.classList.add("is-fail");
}, true);
// 사진 크게 보기
function openPhotoView(id){
  let box = document.getElementById("photo-view");
  if (!box){
    document.body.insertAdjacentHTML("beforeend", `<div class="photo-view" id="photo-view" hidden><img alt=""><button type="button" class="photo-view__close" aria-label="닫기">✕</button></div>`);
    box = document.getElementById("photo-view");
    box.addEventListener("click", () => { box.hidden = true; });
  }
  box.querySelector("img").src = `/api/photos/${encodeURIComponent(id)}`;
  box.hidden = false;
}
boardPicker.addEventListener("click", e => {
  if (e.target.closest("[data-picker-close]")){ closeBoardPicker(); return; }
  const em = e.target.closest("[data-pick-emoji]"), st = e.target.closest("[data-pick-sticker]");
  if (!em && !st || !pickerFor) return;
  const t = pickerFor;
  if (t.kind === "react"){
    const p = homeData.posts.find(x => x.id === t.postId);
    closeBoardPicker();
    if (p) toggleReact(p, em ? em.dataset.pickEmoji : "s:" + st.dataset.pickSticker);
    return;
  }
  if (!st) return;
  const form = t.kind === "compose" ? document.getElementById("board-compose") : t.form;
  setPending(form, st.dataset.pickSticker);
  closeBoardPicker();
  const ta = form.querySelector("textarea"); if (ta && !matchMedia("(pointer: coarse)").matches) ta.focus();
});
document.getElementById("btn-board-emo").addEventListener("click", () => openBoardPicker({ kind: "compose" }));
document.getElementById("board-compose").addEventListener("click", e => {
  if (e.target.closest("[data-reply-x]")){ setBoardReply(null); return; } // 댓글 모드 그만 — 다시 글쓰기
  if (onPhotoUi(e)) return; if (e.target.closest("[data-pending-x]")) setPending(e.currentTarget, null);
});

// 반응한 사람 — 반응 단추 아래에 작은 창: 위에 "전체 · ❤️ 2 · 🙏 1" 고르기, 아래에 이름 목록
function openReactWho(p, chip){
  closeReactWho();
  const who = p.reactors || {}, emojis = ((homeData && homeData.emojis) || []).filter(e => (who[e] || []).length);
  if (!emojis.length) return;
  const me = (getCurrentUser() || {}).name;
  const all = emojis.flatMap(e => who[e].map(n => ({ e, n })));
  const box = document.createElement("div");
  box.className = "react-who"; box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "반응한 사람");
  const draw = sel => {
    const rows = sel ? all.filter(r => r.e === sel) : all;
    box.innerHTML = `
      <div class="react-who__tabs">
        <button type="button" class="${sel ? "" : "is-on"}" data-who-tab="">전체 <b>${all.length}</b></button>
        ${emojis.map(e => `<button type="button" class="${sel === e ? "is-on" : ""}" data-who-tab="${escapeHtml(e)}">${e} <b>${who[e].length}</b></button>`).join("")}
      </div>
      <ul class="react-who__list">${rows.map(r => `
        <li>${avatarHTML(r.n, false)}<span class="react-who__name">${escapeHtml(r.n)}${r.n === me ? ` <small>나</small>` : ""}</span><span class="react-who__e">${r.e}</span></li>`).join("")}
      </ul>`;
  };
  draw(chip.dataset.react);
  box.addEventListener("click", e => { const t = e.target.closest("[data-who-tab]"); if (t) draw(t.dataset.whoTab); });
  document.body.appendChild(box);
  // 단추 바로 아래 (화면 밖으로 나가면 위로)
  const r = chip.getBoundingClientRect(), bw = box.offsetWidth, bh = box.offsetHeight;
  const left = Math.max(8, Math.min(r.left, innerWidth - bw - 8));
  const top = r.bottom + 6 + bh > innerHeight - 8 ? r.top - 6 - bh : r.bottom + 6;
  Object.assign(box.style, { left: left + "px", top: Math.max(8, top) + "px" });
}
// 꾹 누르기(0.45초) — 반응한 사람 창을 연다
let reactHeld = false;
{
  const list = document.getElementById("board-list");
  let timer = 0, start = null;
  const cancel = () => { clearTimeout(timer); timer = 0; start = null; };
  list.addEventListener("pointerdown", e => {
    const chip = e.target.closest("[data-react]"); if (!chip || e.button > 0) return;
    reactHeld = false; start = { x: e.clientX, y: e.clientY };
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      const post = chip.closest("[data-post]"), p = post && homeData && homeData.posts.find(x => x.id === post.dataset.post);
      if (!p) return;
      reactHeld = true;
      if (navigator.vibrate) try { navigator.vibrate(12); } catch {}
      openReactWho(p, chip);
    }, 450);
  });
  list.addEventListener("pointermove", e => { if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) cancel(); }); // 끌어 움직이면(스크롤) 꾹 누르기 아님
  ["pointerup", "pointercancel", "pointerleave"].forEach(t => list.addEventListener(t, () => { clearTimeout(timer); timer = 0; start = null; }));
  list.addEventListener("contextmenu", e => { if (e.target.closest("[data-react]")) e.preventDefault(); }); // 폰에서 꾹 누를 때 뜨는 메뉴 막기
}
function closeReactWho(){ document.querySelectorAll(".react-who").forEach(b => b.remove()); }
document.addEventListener("pointerdown", e => { if (!e.target.closest(".react-who, [data-react]")) closeReactWho(); }, true);
document.addEventListener("keydown", e => { if (e.key === "Escape") closeReactWho(); });
document.getElementById("board-list").addEventListener("scroll", closeReactWho, { passive: true });

function openReactRow(btn){
  closeReactRow();
  const emojis = (homeData && homeData.emojis) || [];
  const row = document.createElement("span");
  row.className = "chat-react-row";
  row.innerHTML = emojis.map(e => `<button type="button" class="chat-react-row__btn" data-react-quick="${escapeHtml(e)}" aria-label="${escapeHtml(e)} 반응">${e}</button>`).join("");
  btn.hidden = true;
  btn.after(row);
}
function closeReactRow(){
  document.querySelectorAll("#board-list .chat-react-row").forEach(r => { const b = r.previousElementSibling; if (b && b.matches("[data-react-pick]")) b.hidden = false; r.remove(); });
}
// 반응 줄 밖을 누르거나 입력 칸에 글을 치면 다시 "반응 달기" 단추만
document.addEventListener("pointerdown", e => {
  if (!document.querySelector("#board-list .chat-react-row")) return;
  if (e.target.closest(".chat-react-row, [data-react-pick]")) return;
  closeReactRow();
}, true);
document.addEventListener("focusin", e => { if (e.target.matches("#board-compose textarea")) closeReactRow(); });
document.addEventListener("input", e => { if (e.target.matches("#board-compose textarea")) closeReactRow(); });

async function toggleReact(p, emoji){
  const on = !p.myReactions.includes(emoji);
  // 누르자마자 화면부터 바꾸고(서버를 기다리지 않게), 실패하면 되돌린다
  const me = (getCurrentUser() || {}).name;
  const apply = turnOn => {
    p.reactions[emoji] = Math.max(0, (p.reactions[emoji] || 0) + (turnOn ? 1 : -1));
    p.myReactions = turnOn ? [...p.myReactions, emoji] : p.myReactions.filter(x => x !== emoji);
    p.reactors = p.reactors || {};
    const list = (p.reactors[emoji] || []).filter(n => n !== me);
    p.reactors[emoji] = turnOn && me ? [...list, me] : list;
    renderBoard();
  };
  apply(on);
  try { await boardPost({ action: "react", postId: p.id, emoji, on }); }
  catch (err){ apply(!on); showAlertModal(err.message); }
}

// 글 올리기 (이모티콘만 보내도 된다)
document.getElementById("board-compose").addEventListener("submit", async e => {
  e.preventDefault();
  const form = e.currentTarget;
  const ta = document.getElementById("board-compose-text"), anon = document.getElementById("board-compose-anon");
  const btn = document.getElementById("btn-board-post");
  const words = ta.value.trim();
  if (!words && !form.dataset.sticker && !(form._photos || []).length){ ta.focus(); return; }
  btn.disabled = true;
  try {
    const text = await buildChatText(form, words);
    const postId = boardReplyTo; // 댓글 모드면 그 글에 댓글로
    if (postId) await boardPost({ action: "addComment", postId, text, anonymous: anon.checked });
    else await boardPost({ action: "addPost", text, anonymous: anon.checked });
    ta.value = ""; ta.style.height = ""; anon.checked = false; clearPending(form);
    if (postId){ homeOpenComments.add(postId); setBoardReply(null); } // 댓글을 달면 댓글 목록은 펼친 채로, 입력 칸은 글쓰기로 돌아온다
    else boardStick = true; // 내 글이 보이게 맨 아래로
    await refreshBoard();
  } catch (err){ showAlertModal(err.message); }
  finally { btn.disabled = false; }
});
// 입력 칸 — 쓰는 만큼 늘어나고(다섯 줄까지), 컴퓨터에서는 Enter = 보내기 · Shift+Enter = 줄바꿈 (폰은 Enter가 줄바꿈)
const boardTa = document.getElementById("board-compose-text");
boardTa.addEventListener("input", () => { boardTa.style.height = "auto"; boardTa.style.height = Math.min(boardTa.scrollHeight, 120) + "px"; });
boardTa.addEventListener("keydown", e => {
  if (e.key === "Escape" && boardReplyTo){ setBoardReply(null); return; } // Esc = 댓글 모드 그만
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches){ e.preventDefault(); boardTa.form.requestSubmit(); }
});
async function refreshBoard(){
  try { homeData = await loadBoard(); drawHome(); }
  catch (err){ showAlertModal(err.message); }
}

document.getElementById("board-list").addEventListener("click", async e => {
  const post = e.target.closest("[data-post]"); if (!post) return;
  const id = post.dataset.post;
  const p = homeData.posts.find(x => x.id === id); if (!p) return;

  const toggle = e.target.closest("[data-toggle-comments]");
  if (toggle){
    // 댓글은 늘 보인다 — 누르면 아래 입력 칸이 이 글의 댓글 모드, 한 번 더 누르면 그만
    if (boardReplyTo === id) setBoardReply(null);
    else { setBoardReply(id); boardTa.focus(); }
    return;
  }
  // 반응 달기 — 단추 자리에 기본 반응 다섯 개가 펼쳐진다. 하나 고르면(또는 다른 곳을 누르거나 글을 치면) 다시 단추로
  const pick = e.target.closest("[data-react-pick]");
  if (pick){ openReactRow(pick); return; }
  const quick = e.target.closest("[data-react-quick]");
  if (quick){ closeReactRow(); toggleReact(p, quick.dataset.reactQuick); return; }

  const pv = e.target.closest("[data-photo-view]");
  if (pv){ if (pv.classList.contains("is-fail")) reloadPhoto(pv, 2); else openPhotoView(pv.dataset.photoView); return; }
  // 달린 반응 — 한 번 누르면 내 반응을 달고/빼고, 꾹 누르면 누가 달았는지 (아래 reactHold)
  const react = e.target.closest("[data-react]");
  if (react){
    if (reactHeld){ reactHeld = false; return; } // 꾹 눌러 사람 목록을 연 뒤 손을 뗀 것 — 반응은 그대로
    toggleReact(p, react.dataset.react); return;
  }

  if (e.target.closest("[data-del-post]")){
    if (!(await showConfirmModal("이 글을 지울까요?\n달린 댓글도 함께 안 보이게 돼요.", "지우기"))) return;
    try { await boardPost({ action: "deletePost", id }); homeOpenComments.delete(id); await refreshBoard(); }
    catch (err){ showAlertModal(err.message); }
    return;
  }
  const delC = e.target.closest("[data-del-comment]");
  if (delC){
    if (!(await showConfirmModal("이 댓글을 지울까요?", "지우기"))) return;
    try { await boardPost({ action: "deleteComment", id: delC.dataset.delComment }); await refreshBoard(); }
    catch (err){ showAlertModal(err.message); }
  }
});


/* ---------- 이모티콘 (관리자가 올린 그림 — 서버: netlify/functions/stickers.js) ----------
   글·댓글 맨 앞 "[[s:<id>]]" = 크게 보낸 이모티콘, 반응 "s:<id>" = 이모티콘으로 단 반응 */
var stickerList = null; // [{ id, name }]
const stickerURL = id => `/api/stickers/${encodeURIComponent(id)}`;
async function loadStickers(){
  try {
    const r = await fetch("/api/stickers", { cache: "no-store" });
    if (r.ok){ stickerList = (await r.json()).stickers || []; }
  } catch { /* 못 받으면 지난번 목록 그대로 */ }
  return stickerList || [];
}
// 글 맨 앞의 표시 읽기 — [[s:<id>]] 이모티콘 하나, [[p:<id>]] 사진 여러 장 (순서 상관없이), 그 뒤가 글
function parseSticker(text){
  const m = /^(?:\[\[(?:s:[a-z0-9]{4,24}|p:[a-z0-9]{10,40})\]\]\s*)+/.exec(text || "");
  if (!m) return { id: null, photos: [], rest: text || "" };
  const s = /\[\[s:([a-z0-9]+)\]\]/.exec(m[0]);
  return { id: s ? s[1] : null, photos: [...m[0].matchAll(/\[\[p:([a-z0-9]+)\]\]/g)].map(x => x[1]), rest: text.slice(m[0].length) };
}
// 크게 보낸 이모티콘 / 반응 단추 안의 작은 이모티콘
function stickerImgHTML(id, cls){
  const s = (stickerList || []).find(x => x.id === id);
  if (stickerList && !s) return `<span class="${cls} is-gone">지워진 이모티콘</span>`;
  return `<img class="${cls}" src="${stickerURL(id)}" alt="${escapeHtml(s ? s.name : "이모티콘")}" loading="lazy" draggable="false">`;
}
// 그림을 올릴 크기로 — GIF는 움직임이 사라지지 않게 그대로, 나머지는 320px 안으로 줄여 PNG로
async function stickerFilePrep(f){
  if (f.type === "image/gif"){
    if (f.size > 1024 * 1024) throw new Error(`"${f.name}" GIF가 너무 커요 (1MB까지).`);
    return { type: f.type, data: await fileToBase64(f) };
  }
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(`"${f.name}" 그림을 열지 못했어요.`)); i.src = url; });
    const k = Math.min(1, 320 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(img, 0, 0, c.width, c.height);
    return { type: "image/png", data: c.toDataURL("image/png").split(",")[1] };
  } finally { URL.revokeObjectURL(url); }
}
async function loadAdminStickers(){
  const status = document.getElementById("sticker-status");
  status.textContent = "불러오는 중…";
  await loadStickers();
  status.textContent = stickerList ? "" : "이모티콘 목록을 불러오지 못했어요.";
  renderAdminStickers();
}
function renderAdminStickers(){
  const list = stickerList || [];
  document.getElementById("sticker-count").textContent = list.length ? `${list.length}개` : "";
  document.getElementById("sticker-admin-list").innerHTML = list.length ? list.map((s, i) => `
    <li class="sticker-admin__item" data-sticker="${escapeHtml(s.id)}">
      <img src="${stickerURL(s.id)}" alt="" loading="lazy">
      <input type="text" value="${escapeHtml(s.name)}" maxlength="20" data-sticker-name aria-label="이모티콘 이름">
      <span class="sticker-admin__acts">
        <button type="button" class="btn btn--ghost" data-sticker-act="rename">이름 저장</button>
        <button type="button" class="btn btn--ghost" data-sticker-act="up"${i ? "" : " disabled"} aria-label="앞으로">▲</button>
        <button type="button" class="btn btn--ghost" data-sticker-act="down"${i < list.length - 1 ? "" : " disabled"} aria-label="뒤로">▼</button>
        <button type="button" class="btn btn--ghost design-admin__del" data-sticker-act="delete">삭제</button>
      </span>
    </li>`).join("") : `<li class="form-note">아직 올린 이모티콘이 없어요.</li>`;
}
async function stickerPost(body){
  const r = await api("/stickers", { method: "POST", body });
  if (r.stickers) stickerList = r.stickers;
  return r;
}
document.getElementById("sticker-file").addEventListener("change", e => {
  const files = [...e.target.files], drop = document.getElementById("sticker-drop"), name = document.getElementById("sticker-name");
  if (files.length === 1){
    drop.innerHTML = `<img src="${URL.createObjectURL(files[0])}" alt="">`;
    if (!name.value) name.value = files[0].name.replace(/\.[^.]+$/, "").slice(0, 20);
    name.disabled = false;
  } else if (files.length > 1){
    drop.innerHTML = `${files.length}장<small>파일 이름이 이름</small>`;
    name.value = ""; name.disabled = true;
  } else { drop.innerHTML = `＋<small>그림 고르기</small>`; name.disabled = false; }
});
document.getElementById("sticker-form").addEventListener("submit", async e => {
  e.preventDefault();
  const input = document.getElementById("sticker-file"), files = [...input.files];
  const status = document.getElementById("sticker-status"), btn = e.target.querySelector("button[type=submit]");
  if (!files.length){ status.textContent = "그림을 골라 주세요."; return; }
  const one = document.getElementById("sticker-name").value.trim();
  if (files.length === 1 && !one){ status.textContent = "이름을 적어 주세요."; return; }
  btn.disabled = true;
  let done = 0;
  try {
    for (const f of files){
      status.textContent = files.length > 1 ? `올리는 중… (${done + 1}/${files.length})` : "올리는 중…";
      const p = await stickerFilePrep(f);
      await stickerPost({ action: "add", name: files.length === 1 ? one : f.name.replace(/\.[^.]+$/, "").slice(0, 20) || "이모티콘", ...p });
      done++;
    }
    status.textContent = `${done}개 올렸어요.`;
    e.target.reset(); document.getElementById("sticker-name").disabled = false;
    document.getElementById("sticker-drop").innerHTML = `＋<small>그림 고르기</small>`;
  } catch (err){ status.textContent = (done ? `${done}개 올린 뒤 멈췄어요: ` : "") + err.message; }
  btn.disabled = false;
  renderAdminStickers();
});
document.getElementById("sticker-admin-list").addEventListener("click", async e => {
  const b = e.target.closest("[data-sticker-act]"); if (!b) return;
  const li = b.closest("[data-sticker]"), id = li.dataset.sticker, act = b.dataset.stickerAct;
  const status = document.getElementById("sticker-status");
  if (act === "delete" && !(await showConfirmModal(`"${li.querySelector("[data-sticker-name]").value}" 이모티콘을 지울까요?\n이미 보낸 글에서는 "지워진 이모티콘"으로 보여요.`, "지우기"))) return;
  b.disabled = true;
  try {
    if (act === "rename") await stickerPost({ action: "rename", id, name: li.querySelector("[data-sticker-name]").value });
    if (act === "up" || act === "down") await stickerPost({ action: "move", id, dir: act === "up" ? -1 : 1 });
    if (act === "delete") await stickerPost({ action: "delete", id });
    status.textContent = { rename: "이름을 바꿨어요.", up: "", down: "", delete: "지웠어요." }[act];
  } catch (err){ status.textContent = err.message; b.disabled = false; return; }
  renderAdminStickers();
});

/* ---------- 관리자: 달마다 디자인 · 책 디자인 목록 (새 디자인은 그림 2장으로 — js/design-image.js) ---------- */
let designAdmin = null; // { default, themes, months }
async function loadAdminDesign(){
  const status = document.getElementById("design-admin-status");
  status.textContent = "불러오는 중…";
  designAdmin = await refreshBookThemes();
  status.textContent = designAdmin ? "" : "디자인 목록을 불러오지 못했어요.";
  renderAdminDesign();
}
var designPreview = null; // 관리자가 "미리 보기"로 잠깐 입힌 디자인 (이 화면에서만). 다른 화면으로 나가도 이어지고, 새로고침하거나 3분이 지나면 끝난다
let previewTimer = 0;
function setDesignPreview(id){
  designPreview = id && id !== bookColor() ? id : null; // 이번 달 디자인이면 미리 보기가 아니다
  window.bookThemePreview(designPreview);
  clearTimeout(previewTimer);
  if (designPreview) previewTimer = setTimeout(() => { setDesignPreview(null); elOf("design-admin-status").textContent = ""; renderAdminDesign(); }, 3 * 60 * 1000);
}
const ymKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
// 달마다 디자인 — 달 하나를 골라(‹ ›) 그 달 것을 정한다. 지난달부터 앞으로 열 달까지
let designMonthSel = null;
function designMonthKeys(){ const now = new Date(); return Array.from({ length: 12 }, (_, i) => ymKey(new Date(now.getFullYear(), now.getMonth() - 1 + i, 1))); }
function renderAdminMonths(d){
  const keys = designMonthKeys(), cur = ymKey(new Date());
  if (!keys.includes(designMonthSel)) designMonthSel = cur;
  const k = designMonthSel, [y, m] = k.split("-"), months = d.months || {};
  const defName = (d.themes.find(t => t.id === d.default) || {}).name || "흰색";
  // 이 달 디자인 — 넣은 게 있으면 그것, 없으면 기본
  const t = d.themes.find(x => x.id === months[k]);
  const dot = sw => `<span class="design-admin__dot" style="--sw: linear-gradient(160deg, ${escapeHtml(sw[0])}, ${escapeHtml(sw[1] || sw[0])})"></span>`;
  const viewing = designPreview || bookColor();
  document.getElementById("month-set-design").innerHTML = t
    ? `${dot(t.swatch || ["#ccc", "#999"])}<b>${escapeHtml(t.name)}</b>
       <button type="button" class="btn btn--ghost" data-mact="try"${viewing === t.id ? " disabled" : ""}>${viewing === t.id ? "지금 보는 중" : "미리 보기"}</button>
       ${t.cover ? `<button type="button" class="btn btn--ghost" data-mact="pos">표지 그림 맞추기</button>` : ""}
       <button type="button" class="btn btn--ghost design-admin__del" data-mact="drop">빼기</button>`
    : "";
  document.getElementById("month-set-design").hidden = !t; // 넣은 디자인이 없으면 "디자인" 옆엔 넣는 칸만 (그 달은 기본 디자인)
  document.getElementById("month-set-new-label").textContent = t ? "다른 그림으로 바꾸기" : "이 달 디자인 넣기";
  const nw = document.getElementById("month-set-new"); if (nw.dataset.month !== k){ nw.dataset.month = k; nw.open = false; } // 넣는 칸은 처음엔 접어 둔다 (달을 바꿀 때도)
  document.getElementById("month-set-ym").innerHTML = `${y}년 ${+m}월${k === cur ? ` <small>이번 달</small>` : ""}`;
  document.querySelector('[data-mnav="-1"]').disabled = k === keys[0];
  document.querySelector('[data-mnav="1"]').disabled = k === keys[keys.length - 1];
  // 정해 둔 달 한눈에 — 누르면 그 달로
  const set = keys.filter(x => months[x]);
  document.getElementById("month-set-list").innerHTML = set.length
    ? `<span class="month-set__list-label">정해 둔 달</span>` + set.map(x => {
        const th = d.themes.find(t => t.id === months[x]);
        return `<button type="button" class="month-set__chip${x === k ? " is-on" : ""}" data-mgo="${x}">${+x.split("-")[1]}월 · ${escapeHtml(th ? th.name : "기본")}</button>`;
      }).join("")
    : `<span class="month-set__list-label">아직 정해 둔 달이 없어요 — 넣지 않은 달은 기본 디자인</span>`;
}
document.getElementById("month-set").addEventListener("click", async e => {
  const nav = e.target.closest("[data-mnav]"), go = e.target.closest("[data-mgo]");
  if (nav || go){
    const keys = designMonthKeys();
    designMonthSel = go ? go.dataset.mgo : keys[Math.max(0, Math.min(keys.length - 1, keys.indexOf(designMonthSel) + Number(nav.dataset.mnav)))];
    renderAdminMonths(designAdmin || window.bookThemeList());
    return;
  }
  const mact = e.target.closest("[data-mact]");
  if (mact){
    const d = designAdmin || window.bookThemeList(), k = designMonthSel, id = (d.months || {})[k], [y, m] = k.split("-");
    const status = document.getElementById("design-admin-status");
    if (mact.dataset.mact === "pos"){ openCoverPos(d.themes.find(x => x.id === id)); return; }
    if (mact.dataset.mact === "try"){ setDesignPreview(id); renderAdminDesign(); status.textContent = designPreview ? "나에게만 보여요. 새로고침하거나 3분이 지나면 원래대로 돌아가요." : ""; return; }
    if (!(await showConfirmModal(`${y}년 ${+m}월 디자인을 뺄까요?\n그 달은 기본 디자인으로 돌아가요.`, "빼기"))) return;
    mact.disabled = true;
    try { await designPost({ action: "setMonth", month: k, id: "", drop: true }); setDesignPreview(null); status.textContent = `${y}년 ${+m}월 디자인을 뺐어요.`; }
    catch (err){ status.textContent = err.message; }
    renderAdminDesign();
    return;
  }
});
function renderAdminDesign(){
  renderAdminMonths(designAdmin || window.bookThemeList());
  const ed = document.getElementById("cover-pos"); if (ed && !ed.hidden && ed.dataset.month !== designMonthSel) closeCoverPos(); // 달을 바꾸면 닫는다
}
/* ---------- 관리자: 표지 그림 맞추기 — 미리보기 표지에서 그림을 끌어 자리를, 막대로 확대를 정한다 (저장하면 모든 회원 표지에 같게) ---------- */
let coverPosEd = null; // { theme, x, y, z, iw, ih }
// 맞추기 칸의 크기 — 큰 모니터에서는 관리자 화면을 키워 보여 주므로(admin.css zoom) 화면 크기가 아니라 키우기 전 크기로 잰다. k = 키운 배율
const coverFrameSize = el => ({ width: el.offsetWidth, height: el.offsetHeight, k: el.offsetWidth ? el.getBoundingClientRect().width / el.offsetWidth : 1 });
function coverPosBox(){
  let ed = document.getElementById("cover-pos");
  if (ed) return ed;
  ed = document.createElement("div"); ed.id = "cover-pos"; ed.className = "cover-pos"; ed.hidden = true;
  ed.innerHTML = `
    <div class="cover-pos__frame" id="cover-pos-frame" tabindex="0" aria-label="표지 그림 — 끌거나 화살표 키로 옮기기"><i class="cover-pos__cross" aria-hidden="true"></i></div>
    <div class="cover-pos__side">
      <div class="cover-pos__group">
        <span class="cover-pos__cap">위치</span>
        <div class="cover-pos__pad" aria-label="그림 조금씩 옮기기">
          <button type="button" data-nudge="0,-1" aria-label="위로" title="위로"><svg viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(0deg)"><path d="M6 14.5l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          <button type="button" data-nudge="-1,0" aria-label="왼쪽으로" title="왼쪽으로"><svg viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(-90deg)"><path d="M6 14.5l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          <button type="button" class="cover-pos__mid" data-cp="mid" aria-label="가운데로" title="가운데로"><i></i></button>
          <button type="button" data-nudge="1,0" aria-label="오른쪽으로" title="오른쪽으로"><svg viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(90deg)"><path d="M6 14.5l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          <button type="button" data-nudge="0,1" aria-label="아래로" title="아래로"><svg viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(180deg)"><path d="M6 14.5l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        </div>
      </div>
      <div class="cover-pos__group">
        <span class="cover-pos__cap">확대 <b id="cover-pos-zv"></b></span>
        <div class="cover-pos__zoom">
          <button type="button" class="cover-pos__zb" data-zstep="-1" aria-label="조금 작게"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg></button>
          <input type="range" id="cover-pos-z" min="100" max="250" step="1" aria-label="확대">
          <button type="button" class="cover-pos__zb" data-zstep="1" aria-label="조금 크게"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12M12 6v12" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg></button>
        </div>
      </div>
      <div class="cover-pos__btns">
        <button type="button" class="cover-pos__save" data-cp="save">저장</button>
        <div class="cover-pos__sub">
          <button type="button" data-cp="center">처음대로</button>
          <span aria-hidden="true">·</span>
          <button type="button" data-cp="close">닫기</button>
        </div>
      </div>
      <p class="form-note" id="cover-pos-status"></p>
    </div>`;
  document.getElementById("month-set-list").before(ed);
  const frame = ed.querySelector("#cover-pos-frame");
  // 끌기 — 그림을 끈 만큼 옮긴다 (그림이 틀보다 큰 쪽으로만 움직일 수 있다)
  let drag = null;
  frame.addEventListener("pointerdown", e => {
    if (!coverPosEd) return;
    frame.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, px: coverPosEd.x, py: coverPosEd.y };
    frame.classList.add("is-drag");
  });
  frame.addEventListener("pointermove", e => {
    if (!drag || !coverPosEd) return;
    const F = coverFrameSize(frame), [w, h] = coverFitSize(coverPosEd.iw, coverPosEd.ih, F.width, F.height, coverPosEd.z / 100);
    const ox = F.width - w, oy = F.height - h; // 남는 폭(음수 = 그림이 더 크다)
    if (Math.abs(ox) > .5) coverPosEd.x = Math.min(100, Math.max(0, drag.px + (e.clientX - drag.x) / F.k / ox * 100));
    if (Math.abs(oy) > .5) coverPosEd.y = Math.min(100, Math.max(0, drag.py + (e.clientY - drag.y) / F.k / oy * 100));
    drawCoverPos();
  });
  const end = () => { drag = null; frame.classList.remove("is-drag"); };
  frame.addEventListener("pointerup", end); frame.addEventListener("pointercancel", end);
  ed.querySelector("#cover-pos-z").addEventListener("input", e => { if (!coverPosEd) return; coverPosEd.z = Number(e.target.value); drawCoverPos(); });
  // 버튼으로 조금씩 — 미리보기에서 그림이 1px씩 움직이게 (누르고 있으면 계속, 점점 빠르게). 확대 ± 는 1%씩
  const nudge = (dx, dy) => {
    const c = coverPosEd; if (!c || !c.iw) return;
    const F = coverFrameSize(frame), [w, h] = coverFitSize(c.iw, c.ih, F.width, F.height, c.z / 100);
    const ox = F.width - w, oy = F.height - h;
    if (dx && Math.abs(ox) > .5) c.x = Math.min(100, Math.max(0, c.x + dx / ox * 100));
    if (dy && Math.abs(oy) > .5) c.y = Math.min(100, Math.max(0, c.y + dy / oy * 100));
    drawCoverPos();
  };
  const zstep = d => { const c = coverPosEd; if (!c) return; c.z = Math.min(250, Math.max(100, Math.round(c.z) + d)); drawCoverPos(); };
  let rep = 0;
  const stopRep = () => { clearTimeout(rep); rep = 0; };
  ed.addEventListener("pointerdown", e => {
    const b = e.target.closest("[data-nudge], [data-zstep]"); if (!b) return;
    e.preventDefault();
    const act = b.dataset.nudge ? () => { const [x, y] = b.dataset.nudge.split(",").map(Number); nudge(x, y); } : () => zstep(Number(b.dataset.zstep));
    act();
    let n = 0;
    const loop = () => { act(); n++; rep = setTimeout(loop, n > 12 ? 25 : 70); };
    stopRep(); rep = setTimeout(loop, 380);
  });
  ["pointerup", "pointerleave", "pointercancel"].forEach(t => ed.addEventListener(t, e => { if (t !== "pointerleave" || e.target === ed) stopRep(); }));
  document.addEventListener("pointerup", stopRep);
  // 키보드 화살표 (Shift면 5배)
  frame.addEventListener("keydown", e => {
    const m = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key]; if (!m) return;
    e.preventDefault(); const k = e.shiftKey ? 5 : 1; nudge(m[0] * k, m[1] * k);
  });
  ed.addEventListener("click", async e => {
    const b = e.target.closest("[data-cp]"); if (!b || !coverPosEd) return;
    const status = ed.querySelector("#cover-pos-status");
    if (b.dataset.cp === "center"){ Object.assign(coverPosEd, { x: 50, y: 50, z: 100 }); drawCoverPos(); return; }
    if (b.dataset.cp === "mid"){ Object.assign(coverPosEd, { x: 50, y: 50 }); drawCoverPos(); return; }
    if (b.dataset.cp === "close"){ closeCoverPos(); return; }
    b.disabled = true; status.textContent = "저장하는 중…";
    try {
      const { theme, x, y, z, iw, ih } = coverPosEd;
      const F = coverFrameSize(ed.querySelector("#cover-pos-frame"));
      await designPost({ action: "setCoverPos", id: theme.id, x, y, z, w: iw, h: ih, r: F.width && F.height ? F.width / F.height : 0 });
      status.textContent = "저장했어요. 모든 회원 표지에 이렇게 보여요.";
    } catch (err){ status.textContent = err.message; }
    b.disabled = false;
  });
  return ed;
}
function drawCoverPos(){
  const c = coverPosEd; if (!c) return;
  const ed = coverPosBox(), frame = ed.querySelector("#cover-pos-frame");
  const F = coverFrameSize(frame);
  const [w, h] = c.iw ? coverFitSize(c.iw, c.ih, F.width, F.height, c.z / 100) : [0, 0];
  frame.style.backgroundImage = `url("${c.theme.cover}")`;
  frame.style.backgroundSize = w ? `${w}px ${h}px` : "cover";
  frame.style.backgroundPosition = `${c.x}% ${c.y}%`;
  ed.querySelector("#cover-pos-z").value = c.z;
  ed.querySelector("#cover-pos-zv").textContent = `${Math.round(c.z)}%`;
  // 지금 이 디자인이 입혀져 있으면 진짜 표지에도 바로
  if ((designPreview || bookColor()) === c.theme.id) window.bookThemeCoverPos({ x: c.x, y: c.y, z: c.z, w: c.iw, h: c.ih, r: F.width && F.height ? F.width / F.height : 0 });
}
function openCoverPos(theme){
  if (!theme || !theme.cover) return;
  const p = theme.coverPos || { x: 50, y: 50, z: 100 };
  coverPosEd = { theme, x: p.x, y: p.y, z: p.z || 100, iw: 0, ih: 0 };
  const ed = coverPosBox(); ed.hidden = false; ed.dataset.month = designMonthSel;
  ed.querySelector("#cover-pos-status").textContent = "";
  // 미리보기 틀은 진짜 표지와 같은 모양(가로:세로)으로
  // (책을 펼쳐 둔 폰 화면처럼 표지가 숨어 잴 수 없으면 책 크기 값으로)
  const front = document.querySelector(".bk__front"), bs = getComputedStyle(elOf("bk"));
  const fw = front && front.offsetWidth, fh = front && front.offsetHeight;
  const ratio = fw && fh ? `${fw} / ${fh}` : (parseFloat(bs.getPropertyValue("--bk-w")) && parseFloat(bs.getPropertyValue("--bk-h")) ? `${parseFloat(bs.getPropertyValue("--bk-w"))} / ${parseFloat(bs.getPropertyValue("--bk-h"))}` : "");
  if (ratio) ed.querySelector("#cover-pos-frame").style.aspectRatio = ratio;
  const img = new Image();
  img.onload = () => { if (coverPosEd && coverPosEd.theme === theme){ coverPosEd.iw = img.naturalWidth; coverPosEd.ih = img.naturalHeight; drawCoverPos(); } };
  img.src = theme.cover;
  drawCoverPos();
  ed.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
function closeCoverPos(){
  const ed = document.getElementById("cover-pos"); if (ed) ed.hidden = true;
  coverPosEd = null;
  window.bookThemeCoverPos(); // 저장 안 한 것은 되돌린다 (저장했으면 저장한 값)
}
async function designPost(body){
  // 화면이 아는 목록 번호(rev)를 같이 — 서버가 옛 목록을 읽으면 기다렸다 다시 읽는다
  const rev = (window.bookThemeList() || {}).rev || 0;
  const r = await api("/themes", { method: "POST", body: { ...body, rev } });
  if (r.themes){ designAdmin = r; window.bookThemeSetList(r); }
  return r;
}
/* ---------- 관리자: 암기 퍼즐 그림 · 어록 (장마다 그림 2장 + 어록 — 서버: themes.js setMemoArt / clearMemoArt / setMemoQuote) ---------- */
let memoArtCh = null;
function renderMemoArtAdmin(){
  if (!document.getElementById("memo-art-admin")) return;
  if (!memoArtCh) memoArtCh = memoData ? memoMissionChapter() : MEMO_DEFAULT_START_CHAPTER;
  const ch = memoArtCh, all = (window.bookThemeList().memoArt) || {}, a = all[ch] || {};
  document.getElementById("memo-art-ch").innerHTML = `${ch}장 <small>${REVELATION.verses[ch - 1]}조각</small>`;
  document.querySelector('[data-art-nav="-1"]').disabled = ch <= 1;
  document.querySelector('[data-art-nav="1"]').disabled = ch >= REVELATION.verses.length;
  document.querySelectorAll("#memo-art-admin [data-art-kind]").forEach(slot => {
    const url = a[slot.dataset.artKind];
    slot.classList.toggle("has-img", !!url);
    slot.querySelector(".design-img__thumb").style.backgroundImage = url ? `url("${url}")` : "";
  });
  // 넣어 둔 장 한눈에 — 누르면 그 장으로
  const set = Object.keys(all).filter(c => all[c].plain || all[c].title).map(Number).sort((x, y) => x - y);
  document.getElementById("memo-art-list").innerHTML = set.length
    ? `<span class="month-set__list-label">넣어 둔 장</span>` + set.map(c => {
        const o = all[c], bits = [o.plain ? "퍼즐" : "", o.title ? "완성" : ""].filter(Boolean).join("·");
        return `<button type="button" class="month-set__chip${c === ch ? " is-on" : ""}" data-art-go="${c}">${c}장 · ${bits}</button>`;
      }).join("")
    : `<span class="month-set__list-label">아직 넣어 둔 장이 없어요</span>`;
}
// 그림을 1400px 안으로 줄여 jpg로 (서버 한도 4MB — 사진을 그대로 올리면 넘을 수 있다)
function shrinkImage(file, max = 1400){
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); res(c.toDataURL("image/jpeg", .9).split(",")[1]);
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error(`"${file.name}" 그림을 읽지 못했어요.`)); };
    img.src = url;
  });
}
const memoArtKnown = ch => ({ ...(((window.bookThemeList() || {}).memoArt || {})[ch] || {}) });
async function memoArtUpload(slot, file){
  if (!file || !/^image\//.test(file.type)) return;
  const status = document.getElementById("memo-art-status"), ch = memoArtCh, kind = slot.dataset.artKind;
  slot.classList.add("is-busy"); status.textContent = "그림을 올리는 중…";
  try {
    const data = await shrinkImage(file);
    await designPost({ action: "setMemoArt", chapter: ch, kind, file: "art.jpg", data, known: memoArtKnown(ch) });
    status.textContent = `${ch}장 ${kind === "plain" ? "제목 없는 그림(퍼즐)" : "제목 있는 그림(완성)"}을 넣었어요.`;
    renderAllPuzzles();
  } catch (err){ status.textContent = err.message; }
  slot.classList.remove("is-busy");
  renderMemoArtAdmin();
}
const memoArtBox = document.getElementById("memo-art-admin");
if (memoArtBox){
  const box = memoArtBox;
  box.addEventListener("click", async e => {
    const nav = e.target.closest("[data-art-nav]"), go = e.target.closest("[data-art-go]");
    if (nav || go){
      memoArtCh = go ? Number(go.dataset.artGo) : Math.max(1, Math.min(REVELATION.verses.length, memoArtCh + Number(nav.dataset.artNav)));
      document.getElementById("memo-art-status").textContent = "";
      renderMemoArtAdmin(); return;
    }
    const clr = e.target.closest(".design-img__clear");
    if (clr){
      e.preventDefault(); e.stopPropagation();
      const slot = clr.closest("[data-art-kind]"), status = document.getElementById("memo-art-status");
      if (!(await showConfirmModal(`${memoArtCh}장 그림을 뺄까요?`, "빼기"))) return;
      slot.classList.add("is-busy");
      try { await designPost({ action: "clearMemoArt", chapter: memoArtCh, kind: slot.dataset.artKind, known: memoArtKnown(memoArtCh) }); status.textContent = "그림을 뺐어요."; renderAllPuzzles(); }
      catch (err){ status.textContent = err.message; }
      slot.classList.remove("is-busy"); renderMemoArtAdmin(); return;
    }
  });
  box.querySelectorAll("[data-art-kind]").forEach(slot => {
    const input = slot.querySelector("input[type=file]");
    input.addEventListener("change", () => { memoArtUpload(slot, input.files[0]); input.value = ""; });
    slot.addEventListener("dragover", e => { e.preventDefault(); slot.classList.add("is-over"); });
    slot.addEventListener("dragleave", () => slot.classList.remove("is-over"));
    slot.addEventListener("drop", e => { e.preventDefault(); slot.classList.remove("is-over"); memoArtUpload(slot, e.dataTransfer.files[0]); });
  });
}
const fileToBase64 = f => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(",")[1] || "");
  r.onerror = () => rej(new Error(`"${f.name}" 파일을 읽지 못했어요.`));
  r.readAsDataURL(f);
});
/* ===========================================================
   관리자
   =========================================================== */
document.querySelectorAll(".tabs__btn[data-admin-tab]").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs__btn[data-admin-tab]").forEach(b => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    setAdminPick(btn.dataset.adminTab, btn.textContent); // 좁은 화면 목록도 같은 메뉴로
    ["members","content","memoplan","mistakes","gacha","design","stickers","perms"].forEach(t =>
      document.getElementById(`admin-${t}`).hidden = t !== btn.dataset.adminTab);
    if (btn.dataset.adminTab === "content"){ showAdminSec(document.getElementById("admin-content"), 0); if (can("pilsa.text")) jumpToFirstEmptyChapter(); loadAssignCal("pilsa"); }
    if (btn.dataset.adminTab === "memoplan"){ showAdminSec(document.getElementById("admin-memoplan"), 0); loadAssignCal("memo"); loadMemoTitlesAdmin(); if (can("memo.result")) loadAdminMemoTests(); renderMemoArtAdmin(); refreshBookThemes().then(d => { if (d) renderMemoArtAdmin(); }); } // 암기 결과도 암기 안에
    if (btn.dataset.adminTab === "mistakes") Mistake.openAdmin(); // mistake.js
    if (btn.dataset.adminTab === "gacha"){ showAdminSec(document.getElementById("admin-gacha"), 0); loadAdminGacha(); } // gacha.js
    if (btn.dataset.adminTab === "design") loadAdminDesign();
    if (btn.dataset.adminTab === "stickers") loadAdminStickers();
    if (btn.dataset.adminTab === "perms") loadPerms();
  });
});

// 처음 들어오면 맨 앞 메뉴(암기)의 내용을 불러온다. 다시 들어올 때는 보던 메뉴 그대로
var adminOpened = false; // (var — 이 줄보다 먼저 도는 logout에서도 쓴다)
function openFirstAdminTab(){
  const open = adminTabs(), now = document.querySelector(".tabs__btn[data-admin-tab].is-active");
  if ((adminOpened && now && open.includes(now.dataset.adminTab)) || !open.length) return;
  adminOpened = true; document.querySelector(`.tabs__btn[data-admin-tab="${open[0]}"]`).click();
}

/* ---------- 내 권한에 맞춰 보이는 것 ---------- */
// 메뉴마다 하나라도 있으면 열리는 권한. perms(권한 주기)는 전체 관리자만
const ADMIN_TAB_PERMS = {
  memoplan: ["memo.result", "memo.mode", "memo.plan", "memo.title", "memo.art"], mistakes: ["mistake.view"], design: ["design"],
  gacha: ["gacha.set", "gacha.token", "gacha.log"], stickers: ["sticker"], content: ["pilsa.text", "pilsa.plan"],
  members: ["member.approve", "member.nick", "member.active", "mistake.member"], perms: [],
};
function adminTabs(){ return Object.keys(ADMIN_TAB_PERMS).filter(t => can(...ADMIN_TAB_PERMS[t])); }
function applyPerms(){
  const view = document.getElementById("view-admin"), open = adminTabs();
  view.querySelectorAll("[data-admin-tab], [data-pick]").forEach(b => { b.hidden = !open.includes(b.dataset.adminTab || b.dataset.pick); });
  // 칸은 data-perm="권한 …"(하나라도 있으면 보임), 그때그때 그리는 단추는 no-<권한> 이름을 보고 admin.css가 숨긴다
  view.querySelectorAll("[data-perm]").forEach(e => e.classList.toggle("is-noperm", !can(...e.dataset.perm.split(" "))));
  Object.keys(PERM_NEEDS).forEach(p => view.classList.toggle("no-" + p.replace(".", "-"), !can(p)));
  view.querySelectorAll(".admin-panel").forEach(panel => {
    const secs = panel.querySelectorAll(":scope > .admin-fold"), i = [...secs].findIndex(s => s.classList.contains("is-open"));
    panel.querySelectorAll(":scope > .adm-menu > button").forEach((b, k) => { b.hidden = secs[k].classList.contains("is-noperm"); });
    if (i >= 0) showAdminSec(panel, i);
  });
}
// 서버가 알려 준 지금 내 권한 — 권한이 바뀌면 다시 로그인하지 않아도 화면이 따라간다
function updateMyPerms({ role, perms }){
  const u = AUTH.user; if (!u || (u.role === role && JSON.stringify(u.perms || []) === JSON.stringify(perms))) return;
  AUTH.user = { ...u, role, perms };
  if (!document.getElementById("view-admin").hidden){
    if (!adminTabs().length){ showView("view-home"); return; }
    applyPerms(); renderAdmin(); openFirstAdminTab();
  } else if (homeSec === "settings") renderHomeWeek();
}

// 좁은 화면 목록에서 고르면 — 그 탭 단추를 누른 것과 같다
const adminPickBtn = document.getElementById("admin-pick"), adminPickList = document.getElementById("admin-pick-list");
function setAdminPick(key, label){
  document.getElementById("admin-pick-now").textContent = label;
  adminPickList.querySelectorAll("[data-pick]").forEach(li => li.setAttribute("aria-selected", li.dataset.pick === key ? "true" : "false"));
}
function openAdminPick(open){
  adminPickList.hidden = !open; adminPickBtn.setAttribute("aria-expanded", open ? "true" : "false");
}
adminPickBtn.addEventListener("click", e => { e.stopPropagation(); openAdminPick(adminPickList.hidden); });
adminPickList.addEventListener("click", e => {
  const li = e.target.closest("[data-pick]"); if (!li) return;
  openAdminPick(false);
  const b = document.querySelector(`.tabs__btn[data-admin-tab="${li.dataset.pick}"]`); if (b) b.click();
});
document.addEventListener("click", e => { if (!adminPickList.hidden && !e.target.closest(".admin-pick__box")) openAdminPick(false); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !adminPickList.hidden){ openAdminPick(false); adminPickBtn.focus(); } });

// 관리자 화면에 들어온 뒤 "본문 입력" 탭을 처음 열면, 아직 본문이 없는 첫 장으로 바로 띄운다
// (필사 순서: 서신서 → 복음서·사도행전, 그 다음 암기 본문 요한계시록. 요한계시록은 절 수를 알고 있어서 일부만 넣은 장도 "덜 넣은 장"으로 본다)
// 입력하던 내용이 있으면 덮어쓰지 않도록, 관리자 화면에 들어올 때마다 한 번만 하고 입력칸이 비어 있을 때만 한다
let contentAutoPicked = false;
async function jumpToFirstEmptyChapter(){
  if (contentAutoPicked) return;
  contentAutoPicked = true;
  const textarea = document.getElementById("content-textarea");
  if (textarea.value.trim()) return;
  const statusEl = document.getElementById("content-status");
  statusEl.textContent = "아직 입력하지 않은 장을 찾는 중…";

  let list;
  try { list = (await api("/chapters")).chapters; }
  catch (err){ statusEl.textContent = err.message; return; }
  const saved = new Map(list.map(c => [c.book + "|" + c.chapter, c.verses]));

  let target = null;
  // 배정 순서대로 찾는다 (서신서 → 복음서·사도행전), 그 다음 암기 본문(요한계시록)
  for (const b of [...PILSA_BOOKS, { book: REVELATION.book, chapters: REVELATION.verses.length }]){
    for (let c = 1; c <= b.chapters && !target; c++){
      const count = saved.get(b.book + "|" + c) || 0;
      const expected = b.book === REVELATION.book ? REVELATION.verses[c - 1] : 1;
      if (count < expected) target = { book: b.book, chapter: c, count, expected };
    }
    if (target) break;
  }
  if (textarea.value.trim()) return; // 찾는 사이에 입력을 시작했으면 건드리지 않는다
  if (!target){ statusEl.textContent = "모든 장의 본문이 입력되어 있어요."; return; }

  const bookSel = document.getElementById("content-book");
  const chapterInput = document.getElementById("content-chapter");
  bookSel.value = target.book;
  chapterInput.max = CONTENT_BOOKS.find(b => b.book === target.book).chapters;
  chapterInput.value = target.chapter;
  await loadChapterContent();
  statusEl.textContent = target.count
    ? `아직 덜 입력된 첫 장이에요 — ${target.book} ${target.chapter}장 (${target.count} / ${target.expected}절 입력됨).`
    : `아직 입력하지 않은 첫 장이에요 — ${target.book} ${target.chapter}장.`;
}

async function renderAdmin(){
  if (!can(...ADMIN_TAB_PERMS.members)) document.getElementById("admin-members").innerHTML = "";
  contentAutoPicked = false; // 관리자 화면에 다시 들어오면 본문 입력 탭을 열 때 다시 빈 장을 찾는다
  const membersEl = document.getElementById("admin-members");
  if (can(...ADMIN_TAB_PERMS.members)){
    membersEl.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
    try { renderAdminMembers((await api("/admin")).users); }
    catch (err){ membersEl.innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`; return; }
  }
  if (!document.getElementById("admin-mistakes").hidden) Mistake.openAdmin();
  if (can("memo.mode")) loadAdminMemoPlan();
}

/* ---------- 관리자: 권한 ----------
   사람을 누르면 그 자리에서 펼쳐져, 전체 관리자로 하거나 맡길 일을 하나씩 고른다. 저장을 눌러야 바뀐다 */
let permUsers = [], permOpen = "", permEdit = null, permBusy = false; // permEdit: 고치는 중인 { full, perms }
const permNames = list => PERMS.map(([g, items]) => {
  const on = items.filter(([id]) => list.includes(id)); if (!on.length) return "";
  return on.length === items.length ? `${g} 모두` : `${g}: ${on.map(([, t]) => t).join(", ")}`;
}).filter(Boolean);
async function loadPerms(){
  const el = document.getElementById("admin-perms");
  if (!permUsers.length) el.innerHTML = `<p class="form-note is-loading">불러오는 중…</p>`;
  try { permUsers = (await api("/admin")).users.filter(u => u.status === "approved"); }
  catch (err){ el.innerHTML = `<p class="form-error">${escapeHtml(err.message)}</p>`; return; }
  if (!permDirty()) renderPerms();
}
const permOf = name => permUsers.find(u => u.name === name);
function permDirty(){
  const u = permEdit && permOf(permOpen); if (!u) return false;
  return permEdit.full !== (u.role === "admin") || (!permEdit.full && cleanPerms(permEdit.perms).join() !== (u.role === "admin" ? "" : u.perms.join()));
}
function renderPerms(){
  const me = (getCurrentUser() || {}).name, rank = u => u.role === "admin" ? 0 : u.perms.length ? 1 : 2;
  const sorted = permUsers.map((u, i) => [u, i]).sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j).map(([u]) => u); // 권한 있는 사람부터
  document.getElementById("admin-perms").innerHTML = `
    <p class="form-note">이름을 눌러 맡길 일을 고르고 <b>저장</b>을 눌러 주세요. 권한을 받은 사람은 설정의 "관리자 화면"에서 맡은 것만 볼 수 있어요.</p>`
    + sorted.map(u => {
      const full = u.role === "admin", open = permOpen === u.name, mine = u.name === me, names = permNames(u.perms);
      return `<div class="perm-row${open ? " is-open" : ""}" data-name="${escapeHtml(u.name)}">
        <button type="button" class="perm-row__head" data-perm-open aria-expanded="${open}"${mine ? " disabled" : ""}>
          <b>${escapeHtml(u.name)}</b>
          <span class="perm-row__sum">${full ? `<em>전체 관리자</em>${mine ? " 나 (본인 것은 바꿀 수 없어요)" : ""}` : names.length ? names.map(t => `<i>${t}</i>`).join("") : "권한 없음"}</span>
          ${mine ? "" : `<span class="perm-row__go" aria-hidden="true">${open ? "닫기" : "바꾸기"}</span>`}
        </button>${open ? permFormHTML() : ""}</div>`;
    }).join("");
}
function permFormHTML(){
  const { full, perms } = permEdit;
  const box = (attr, on, text, cls = "") => `<label class="perm-check ${cls}"><input type="checkbox" ${attr}${on ? " checked" : ""}><span>${text}</span></label>`;
  return `<div class="perm-form">
    ${box("data-perm-full", full, `<b>전체 관리자</b><small>모든 일을 할 수 있고, 다른 사람에게 권한도 줄 수 있어요</small>`, "is-full")}
    ${full ? "" : `<div class="perm-groups">${PERMS.map(([g, items], i) => `
      <fieldset class="perm-group"><legend>${g}</legend>
        ${items.length > 1 ? box(`data-perm-all="${i}"`, items.every(([id]) => perms.includes(id)), "모두", "is-all") : ""}
        ${items.map(([id, t]) => box(`data-perm-id="${id}"`, perms.includes(id), t)).join("")}
      </fieldset>`).join("")}</div>`}
    <div class="perm-form__foot"><button type="button" class="btn btn--ghost" data-perm-cancel>취소</button><button type="button" class="btn btn--primary" data-perm-save${permDirty() && !permBusy ? "" : " disabled"}>저장</button></div>
  </div>`;
}
{
  const el = document.getElementById("admin-perms");
  el.addEventListener("click", async e => {
    const row = e.target.closest(".perm-row"); if (!row || permBusy) return;
    const name = row.dataset.name;
    if (e.target.closest("[data-perm-cancel]")){ permOpen = ""; permEdit = null; renderPerms(); return; }
    if (e.target.closest("[data-perm-open]")){
      if (permDirty() && !(await showConfirmModal(`${permOpen}의 권한을 바꾸던 중이에요.\n저장하지 않고 넘어갈까요?`, "넘어가기"))) return;
      const u = permOf(name), close = permOpen === name;
      permOpen = close ? "" : name; permEdit = close ? null : { full: u.role === "admin", perms: [...u.perms] };
      renderPerms(); return;
    }
    if (!e.target.closest("[data-perm-save]")) return;
    const u = permOf(name), want = { ...permEdit }, wasFull = u.role === "admin";
    if (want.full && !wasFull && !(await showConfirmModal(`${name}을(를) 전체 관리자로 할까요?\n모든 일을 할 수 있고, 다른 사람의 권한도 바꿀 수 있어요.`, "전체 관리자로"))) return;
    permBusy = true; renderPerms();
    try {
      const r = await api("/admin", { method: "POST", body: { action: "setPerms", name, full: want.full, perms: want.full ? [] : want.perms } });
      Object.assign(u, { role: r.role, perms: r.perms }); permOpen = ""; permEdit = null;
    } catch (err){ showAlertModal(err.message); }
    finally { permBusy = false; renderPerms(); }
  });
  el.addEventListener("change", e => {
    const { permFull, permAll, permId } = e.target.dataset, on = e.target.checked; if (!permEdit) return;
    if (permFull !== undefined) permEdit.full = on;
    else {
      const ids = permAll !== undefined ? PERMS[permAll][1].map(([id]) => id) : [permId];
      // 끄면 그것이 있어야 하는 권한도 함께 꺼진다 (켤 때는 cleanPerms가 채운다)
      permEdit.perms = on ? cleanPerms([...permEdit.perms, ...ids]) : permEdit.perms.filter(p => !ids.includes(p) && !ids.includes(PERM_NEEDS[p]));
    }
    const key = Object.entries({ "data-perm-full": permFull, "data-perm-all": permAll, "data-perm-id": permId }).find(([, v]) => v !== undefined);
    renderPerms();
    const again = key && el.querySelector(key[0] === "data-perm-full" ? "[data-perm-full]" : `[${key[0]}="${key[1]}"]`); if (again) again.focus({ preventScroll: true });
  });
}
function resetPerms(){ permUsers = []; permOpen = ""; permEdit = null; document.getElementById("admin-perms").innerHTML = ""; }

// 승인 대기 회원 한 줄 (전체 회원 탭 맨 아래)
function pendingRowsHTML(pending){
  return pending.map(u => { const name = escapeHtml(u.name); return `
    <div class="admin-row admin-row--pending">
      <span class="admin-row__name">${name} <small class="admin-row__state admin-row__state--pending">승인 대기</small></span>
      <input type="text" placeholder="별명" data-nick="${name}">
      <button class="btn btn--primary" data-approve="${name}">승인</button>
      <button class="btn btn--ghost" data-reject="${name}">거절</button>
    </div>`; }).join("");
}

function bindPendingActions(el){
  el.querySelectorAll("[data-approve]").forEach(btn => btn.addEventListener("click", async () => {
    const name = btn.dataset.approve;
    const nick = btn.closest(".admin-row").querySelector("[data-nick]").value.trim(); // 이름으로 찾으면 따옴표가 든 이름에서 깨진다
    btn.disabled = true;
    try {
      await api("/admin", { method: "POST", body: { action: "approve", name, nickname: nick } });
      renderAdmin();
    } catch (err) { showAlertModal(err.message); btn.disabled = false; }
  }));
  el.querySelectorAll("[data-reject]").forEach(btn => btn.addEventListener("click", async () => {
    const name = btn.dataset.reject;
    btn.disabled = true;
    try {
      await api("/admin", { method: "POST", body: { action: "reject", name } });
      renderAdmin();
    } catch (err) { showAlertModal(err.message); btn.disabled = false; }
  }));
}

function renderAdminMembers(users){
  // 삭제는 없고 활성/비활성만 바꾼다 — 비활성 회원은 로그인과 현황에서 빠지지만 기록은 남는다
  const members = users.filter(u => u.status === "approved" || u.status === "inactive");
  const el = document.getElementById("admin-members");
  el.innerHTML = members.map(u => {
    const active = u.status === "approved";
    const name = escapeHtml(u.name);
    return `
    <div class="admin-row admin-row--draggable${active ? "" : " is-inactive"}" data-name="${name}">
      <span class="drag-handle" title="드래그해서 순서 변경">⠿</span>
      <span class="admin-row__name">${name}${active ? "" : ` <small class="admin-row__state">비활성</small>`}</span>
      <input type="text" value="${escapeHtml(u.nickname)}" placeholder="별명" aria-label="${name} 별명" data-editnick="${name}">
      ${active ? `<button class="btn btn--ghost admin-row__mistake" data-mistake-hide="${name}" data-hidden="${!u.mistakeHidden}">${u.mistakeHidden ? "오답노트에 넣기" : "오답노트에서 빼기"}</button>` : ""}
      <button class="btn btn--ghost" data-set-active="${name}" data-active="${!active}">${active ? "비활성화" : "활성화"}</button>
    </div>`;
  }).join("") || `<p class="form-note">회원이 없어요.</p>`;

  // 새로 가입해 승인을 기다리는 사람은 전체 회원 목록 맨 아래에도 바로 보이게 (여기서 바로 승인/거절)
  const pending = users.filter(u => u.status === "pending");
  if (pending.length){
    el.insertAdjacentHTML("beforeend", `
      <div class="admin-members__pending">
        <p class="admin-members__pending-title">승인 대기 ${pending.length}명</p>
        ${pendingRowsHTML(pending)}
      </div>`);
    bindPendingActions(el.querySelector(".admin-members__pending"));
  }

  el.querySelectorAll("[data-editnick]").forEach(inp => inp.addEventListener("change", async () => {
    try {
      await api("/admin", { method: "POST", body: { action: "setNickname", name: inp.dataset.editnick, nickname: inp.value } });
    } catch (err) { showAlertModal(err.message); }
  }));
  el.querySelectorAll("[data-mistake-hide]").forEach(btn => btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await api("/admin", { method: "POST", body: { action: "setMistakeHidden", name: btn.dataset.mistakeHide, hidden: btn.dataset.hidden === "true" } });
      renderAdmin();
    } catch (err) { showAlertModal(err.message); btn.disabled = false; }
  }));
  el.querySelectorAll("[data-set-active]").forEach(btn => btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await api("/admin", { method: "POST", body: { action: "setActive", name: btn.dataset.setActive, active: btn.dataset.active === "true" } });
      renderAdmin();
    } catch (err) { showAlertModal(err.message); btn.disabled = false; }
  }));

  initMemberDragReorder(el);
}

// 이름 왼쪽 드래그 핸들(⠿)로 순서를 바꾸면 서버에 그 순서를 저장하고,
// 현황 화면도 (같은 회원 목록 순서를 그대로 쓰기 때문에) 같은 순서로 보이게 된다
// HTML5 드래그앤드롭(dragstart 등)은 마우스 전용이라 모바일 터치에서 전혀 동작하지 않으므로,
// 데스크톱·모바일에서 동일하게 동작하는 Pointer Events로 직접 구현한다
function initMemberDragReorder(container){
  let dragRow = null;

  function onPointerMove(e){
    if (!dragRow) return;
    e.preventDefault();
    const rows = Array.from(container.querySelectorAll(".admin-row--draggable")).filter(r => r !== dragRow);
    for (const row of rows){
      const rect = row.getBoundingClientRect();
      if (e.clientY < rect.top || e.clientY > rect.bottom) continue;
      const before = e.clientY < rect.top + rect.height / 2;
      container.insertBefore(dragRow, before ? row : row.nextSibling);
      break;
    }
  }

  async function onPointerUp(){
    if (!dragRow) return;
    dragRow.classList.remove("is-dragging");
    dragRow = null;
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);

    const names = Array.from(container.querySelectorAll(".admin-row--draggable")).map(r => r.dataset.name);
    try {
      await api("/admin", { method: "POST", body: { action: "reorder", names } });
    } catch (err) {
      showAlertModal(err.message);
      renderAdmin();
    }
  }

  container.querySelectorAll(".admin-row--draggable").forEach(row => {
    row.querySelector(".drag-handle").addEventListener("pointerdown", e => {
      e.preventDefault();
      dragRow = row;
      row.classList.add("is-dragging");
      document.addEventListener("pointermove", onPointerMove);
      document.addEventListener("pointerup", onPointerUp);
    });
  });
}

/* ---------- 관리자: 필사 배정 / 암기 배정 달력 ----------
   달마다 날짜 칸에 그 날 배정된 장(절)을 보여주고, 날짜를 누르면 그 날 개수를 바꾼다.
   0 = 배정 안 함(다음 배정이 하루 밀림), 2·3 = 그 날 더 넣음(다음 배정이 당겨짐). 지난 날도 바꿀 수 있다 */
const ASSIGN = {
  pilsa: { unit: "장", month: "", startDate: "", startChapter: 0 },
  memo:  { unit: "절", month: "", startDate: "", startChapter: 0 },
};
const assignOverrides = kind => kind === "memo" ? MEMO_OVERRIDES : PILSA_OVERRIDES;
// 그 날의 "기본대로" 개수 — 필사는 처음부터 정해 둔 제외 날(PILSA_FIXED_SKIPS)도 기본에 들어간다
// (안 그러면 그 날을 "하루 1장"으로 바꿔도 기본과 같다고 보고 저장하지 않아 계속 "제외"로 남는다)
const assignBase = (kind, date) => kind === "pilsa" && PILSA_FIXED_SKIPS.includes(date) ? 0
  : (kind === "memo" ? memoBaseCount : pilsaBaseCount)(ASSIGN[kind].startDate)(date);
// 그 날 배정된 것들의 짧은 이름 ["로마서 3장", …] / ["9:1", …]
function assignItems(kind, date){ return assignRefs(kind, date).map(r => r.label); }
// 그 날 배정된 것들 — 본문을 불러올 때 쓰는 자세한 값까지 [{ label, book, chapter, verse? }]
function assignRefs(kind, date){
  const a = ASSIGN[kind];
  if (kind === "memo") return getMemoVersesForDate(date, a.startDate, a.startChapter)
    .map(v => ({ label: `${v.chapter}:${v.verse}`, book: REVELATION.book, chapter: v.chapter, verse: v.verse }));
  return dateToDayIndices(date, a.startDate).map(i => getAssignmentForDayIndex(i)[0]).filter(Boolean)
    .map(x => ({ label: `${x.book} ${x.chapter}장`, book: x.book, chapter: x.chapter }));
}
async function loadAssignCal(kind){
  const a = ASSIGN[kind], box = document.getElementById(`${kind}-assign`);
  if (!a.month) a.month = toISODate(new Date()).slice(0, 7);
  box.querySelector(".assign-cal__status").textContent = "불러오는 중…";
  try {
    const d = await api(kind === "memo" ? "/memorize" : "/status"); // 응답에 배정 변경값이 함께 온다 (api 참고)
    a.startDate = d.startDate || "";
    a.startChapter = d.startChapter || 0;
    box.querySelector(".assign-cal__status").textContent = a.startDate ? "" : "아직 시작일이 정해지지 않았어요.";
  } catch (err){ box.querySelector(".assign-cal__status").textContent = err.message; }
  renderAssignCal(kind);
}
function renderAssignCal(kind){
  const a = ASSIGN[kind], box = document.getElementById(`${kind}-assign`);
  const [y, m] = a.month.split("-").map(Number);
  box.querySelector(".assign-cal__month").textContent = `${y}년 ${m}월`;
  const first = `${a.month}-01`;
  const lead = new Date(y, m - 1, 1).getDay();
  const days = new Date(y, m, 0).getDate();
  const today = toISODate(new Date());
  const ov = assignOverrides(kind);
  const cells = ["일","월","화","수","목","금","토"].map(d => `<div class="assign-cal__dow">${d}</div>`);
  for (let k = 0; k < lead; k++) cells.push(`<div class="assign-cal__day is-blank"></div>`);
  for (let n = 1; n <= days; n++){
    const date = addDays(first, n - 1);
    const items = a.startDate ? assignItems(kind, date) : [];
    const has = Object.prototype.hasOwnProperty.call(ov, date);
    const cls = [date < today ? "is-past" : "", date === today ? "is-today" : "",
      has && ov[date] === 0 ? "is-skip" : "", has && ov[date] > 1 ? "is-extra" : ""].filter(Boolean).join(" ");
    const editable = a.startDate && date >= a.startDate; // 지난 날도 바꿀 수 있다
    cells.push(`<${editable ? "button type=\"button\"" : "div"} class="assign-cal__day ${cls}${editable ? "" : " is-view"}" data-date="${date}">
      <span class="assign-cal__num">${n}</span>
      ${has && ov[date] === 0 ? `<span class="assign-cal__tag">제외</span>` : ""}
      ${items.map(t => `<span class="assign-cal__item">${escapeHtml(t)}</span>`).join("")}
    </${editable ? "button" : "div"}>`);
  }
  box.querySelector(".assign-cal__grid").innerHTML = cells.join("");
}
document.querySelectorAll(".assign-cal").forEach(box => {
  const kind = box.id.split("-")[0];
  box.addEventListener("click", e => {
    const mv = e.target.closest("[data-cal-move]");
    if (mv){
      const a = ASSIGN[kind];
      const [y, m] = a.month.split("-").map(Number);
      const d = new Date(y, m - 1 + Number(mv.dataset.calMove), 1);
      a.month = toISODate(d).slice(0, 7);
      renderAssignCal(kind);
      return;
    }
    const day = e.target.closest("button.assign-cal__day");
    if (day) openAssignDay(kind, day.dataset.date);
  });
});

// 날짜 하나 바꾸는 창
const assignDay = { kind: "", date: "" };
const assignDayModal = document.getElementById("assign-day-modal");
function openAssignDay(kind, date){
  Object.assign(assignDay, { kind, date });
  const a = ASSIGN[kind], ov = assignOverrides(kind);
  const [, m, d] = date.split("-").map(Number);
  const dow = "일월화수목금토"[new Date(date + "T00:00:00").getDay()];
  document.getElementById("assign-day-title").textContent = `${m}월 ${d}일 (${dow})`;
  const items = assignItems(kind, date);
  document.getElementById("assign-day-now").textContent = items.length ? `지금 배정: ${items.join(", ")}` : "배정 없음";
  const has = Object.prototype.hasOwnProperty.call(ov, date);
  const cur = has ? ov[date] : assignBase(kind, date);
  document.getElementById("assign-day-opts").innerHTML = [0, 1, 2, 3].map(n => `
    <button type="button" class="assign-day__opt${n === cur ? " is-on" : ""}" data-count="${n}">${n === 0 ? "배정 안 함" : `하루 ${n}${a.unit}`}</button>`).join("");
  document.getElementById("btn-assign-day-reset").hidden = !has;
  assignDayModal.hidden = false;
}

async function saveAssignDay(count){
  const { kind, date } = assignDay;
  // 기본 규칙과 같은 개수면 따로 저장하지 않는다 (기본대로)
  const send = count === null || count === assignBase(kind, date) ? null : count;
  assignDayModal.hidden = true;
  const box = document.getElementById(`${kind}-assign`);
  box.querySelector(".assign-cal__status").textContent = "저장하는 중…";
  try {
    const r = kind === "memo"
      ? await api("/memorize", { method: "POST", body: { action: "setMemoOverride", date, count: send } })
      : await api("/admin", { method: "POST", body: { action: "setPilsaOverride", date, count: send } });
    (kind === "memo" ? setMemoOverrides : setPilsaOverrides)(r.overrides);
    box.querySelector(".assign-cal__status").textContent = "저장했어요. 뒤의 배정이 바뀐 대로 이어져요.";
  } catch (err){ box.querySelector(".assign-cal__status").textContent = err.message; }
  renderAssignCal(kind);
}
document.getElementById("assign-day-opts").addEventListener("click", e => {
  const b = e.target.closest("[data-count]"); if (b) saveAssignDay(Number(b.dataset.count));
});
document.getElementById("btn-assign-day-reset").addEventListener("click", () => saveAssignDay(null));
document.getElementById("btn-assign-day-close").addEventListener("click", () => { assignDayModal.hidden = true; });
assignDayModal.addEventListener("click", e => { if (e.target === assignDayModal) assignDayModal.hidden = true; });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !assignDayModal.hidden) assignDayModal.hidden = true; });

/* ---------- 관리자: 본문 입력 ---------- */
// 책/장을 바꾸면(드롭다운 선택이든, 장 번호 직접 입력이든, 이전·다음 장 버튼이든) 그 자리에서
// 바로 원문을 불러온다 — 예전에는 장 번호만 바꿨을 때 "불러오기"를 따로 눌러야 했고,
// 안 누르고 저장하면 이전 장 내용이 새 장에 그대로 저장되는 사고가 날 수 있었다.
(function initContentPicker(){
  const bookSel = document.getElementById("content-book");
  bookSel.innerHTML = CONTENT_BOOKS.map(e => `<option value="${e.book}">${e.book} (총 ${e.chapters}장)</option>`).join("");
  bookSel.addEventListener("change", () => {
    const meta = CONTENT_BOOKS.find(e => e.book === bookSel.value);
    const chapterInput = document.getElementById("content-chapter");
    chapterInput.max = meta.chapters;
    if (Number(chapterInput.value) > meta.chapters) chapterInput.value = 1;
    loadChapterContent();
  });
  document.getElementById("content-chapter").addEventListener("change", loadChapterContent);
})();

// 현재 책의 장 범위를 넘어가면 자동으로 이전/다음 책으로 넘어간다 (책 경계에서는 멈춤)
function moveContentChapter(delta){
  const bookSel = document.getElementById("content-book");
  const chapterInput = document.getElementById("content-chapter");
  const bookIdx = CONTENT_BOOKS.findIndex(e => e.book === bookSel.value);
  let targetIdx = bookIdx;
  let chapter = Number(chapterInput.value) + delta;

  if (chapter < 1){
    targetIdx = bookIdx - 1;
    if (targetIdx < 0) return;
    chapter = CONTENT_BOOKS[targetIdx].chapters;
  } else if (chapter > CONTENT_BOOKS[bookIdx].chapters){
    targetIdx = bookIdx + 1;
    if (targetIdx >= CONTENT_BOOKS.length) return;
    chapter = 1;
  }

  bookSel.value = CONTENT_BOOKS[targetIdx].book;
  chapterInput.max = CONTENT_BOOKS[targetIdx].chapters;
  chapterInput.value = chapter;
  loadChapterContent();
}
document.getElementById("btn-content-prev").addEventListener("click", () => moveContentChapter(-1));
document.getElementById("btn-content-next").addEventListener("click", () => moveContentChapter(1));

async function loadChapterContent(){
  const book = document.getElementById("content-book").value;
  const chapter = Number(document.getElementById("content-chapter").value) || 1;
  const statusEl = document.getElementById("content-status");
  const textarea = document.getElementById("content-textarea");

  statusEl.textContent = "불러오는 중…";
  try {
    const data = await api(`/chapters?book=${encodeURIComponent(book)}&chapter=${chapter}`);
    textarea.value = data.verses.map(v => `${v.verse} ${v.text}`).join("\n");
    statusEl.textContent = data.verses.length ? `${data.verses.length}개 절이 저장되어 있어요.` : "아직 입력된 내용이 없어요.";
  } catch (err) {
    statusEl.textContent = err.message;
  }
}
document.getElementById("btn-content-load").addEventListener("click", loadChapterContent);

document.getElementById("btn-content-save").addEventListener("click", async () => {
  const book = document.getElementById("content-book").value;
  const chapter = Number(document.getElementById("content-chapter").value) || 1;
  const verses = parseTypedRows(document.getElementById("content-textarea").value);
  const statusEl = document.getElementById("content-status");
  const btn = document.getElementById("btn-content-save");

  if (!verses.length){ statusEl.textContent = "입력된 절이 없어요."; return; }

  btn.disabled = true;
  statusEl.textContent = "저장 중…";
  try {
    await api("/chapters", { method: "POST", body: { book, chapter, verses } });
    if (book === REVELATION.book) delete memoTextCache[chapter]; // 암기 화면이 고친 본문을 다시 불러오게
    statusEl.textContent = `저장 완료 — ${book} ${chapter}장, ${verses.length}개 절.`;
  } catch (err) {
    statusEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

/* ===========================================================
   시작
   =========================================================== */
showView(AUTH.token && AUTH.user ? "view-home" : "view-auth");

// 아이폰·아이패드는 화면에 터치 처리기가 하나라도 있어야 단추의 눌림 모양(:active)을 보여 준다
document.addEventListener("touchstart", () => {}, { passive: true });

/* 관리자 화면 — 왼쪽 메뉴에서 고른 칸(section) 하나만 보여 준다. 탭을 열면 늘 첫 칸부터 */
function showAdminSec(panel, i){
  const secs = [...panel.querySelectorAll(":scope > .admin-fold")];
  if (secs[i] && secs[i].classList.contains("is-noperm")) i = secs.findIndex(s => !s.classList.contains("is-noperm")); // 권한이 없는 칸이면 볼 수 있는 첫 칸
  panel.querySelectorAll(":scope > .admin-fold").forEach((s, k) => s.classList.toggle("is-open", k === i));
  panel.querySelectorAll(":scope > .adm-menu > button").forEach((b, k) => { b.classList.toggle("is-on", k === i); b.setAttribute("aria-current", String(k === i)); });
}
document.querySelectorAll(".admin-panel").forEach(panel => {
  const secs = [...panel.querySelectorAll(":scope > section")].filter(s => s.querySelector(":scope > h4")); if (!secs.length) return;
  const menu = document.createElement("nav"); menu.className = "adm-menu"; menu.setAttribute("aria-label", "칸 고르기");
  secs.forEach((s, i) => {
    const h = s.querySelector(":scope > h4"), b = document.createElement("button");
    s.classList.add("admin-fold"); h.classList.add("admin-fold__head");
    b.type = "button"; b.textContent = h.childNodes[0].textContent.trim();
    b.addEventListener("click", () => showAdminSec(panel, i));
    menu.append(b);
  });
  panel.prepend(menu); showAdminSec(panel, 0);
});
