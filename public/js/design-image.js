/* ===========================================================
   관리자: 그림 2장으로 책 디자인 만들기
   ① 바탕 그림(세로 2:3, 테두리·모서리 장식 없이) — 표지 끝(책등·박음질 자리)까지 채우고, 책 속 그림 있는 쪽은 이것을 연하게
   ② 모서리 문양(왼쪽 위 장식 하나, 투명 배경) — 서버가 뒤집어 네 모서리(corner-tl/tr/bl/br.svg)를 만든다
   금색 테두리 선과 바느질은 앱이 흰색 책과 같은 자리에 긋는다 → 그림을 어떻게 뽑든 테두리 자리·크기가 늘 같다.
   그림에서 가죽·종이·장식 색을 뽑아 빈 도안(_도안/*.css)에 덧붙여 도안 3개를 만들고, 한 번에(createFull) 올린다
   =========================================================== */
(function(){
  const form = document.getElementById("design-img-form");
  if (!form) return;
  const status = document.getElementById("design-img-status");
  const SLOTS = { "cover": "바탕 그림", "corner": "모서리 문양" };
  const picked = {}; // slot → { canvas, name }
  const MAX_W = 1024;

  /* ---------- 그림 읽기 ---------- */
  function loadCanvas(file){
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const s = Math.min(1, MAX_W / img.naturalWidth);
        const c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); res(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error(`"${file.name}" 그림을 읽지 못했어요.`)); };
      img.src = url;
    });
  }
  const pixels = c => c.getContext("2d").getImageData(0, 0, c.width, c.height);
  // 바탕 그림에 투명한 곳이 있으면(AI가 "비워 둬"를 투명으로 그린 때) 밝은 바탕색으로 채운다 — 투명은 화면에 검게 보인다
  function flatten(c){
    const d = pixels(c), a = d.data; let clear = 0; const keep = [[], [], []];
    for (let i = 0; i < a.length; i += 16){
      if (a[i + 3] < 250) clear++;
      else if (.299 * a[i] + .587 * a[i + 1] + .114 * a[i + 2] > 170){ keep[0].push(a[i]); keep[1].push(a[i + 1]); keep[2].push(a[i + 2]); }
    }
    if (clear < a.length / 16 * .01) return { canvas: c, filled: false };
    const col = keep[0].length > 50 ? keep.map(v => { v.sort((p, q) => p - q); return v[v.length >> 1]; }) : [251, 243, 234];
    const o = document.createElement("canvas"); o.width = c.width; o.height = c.height;
    const g = o.getContext("2d"); g.fillStyle = `rgb(${col.join(",")})`; g.fillRect(0, 0, o.width, o.height); g.drawImage(c, 0, 0);
    return { canvas: o, filled: true };
  }
  // 책 속 쪽 — 바탕 그림을 조금 연하게 (종이 위에 글자가 잘 읽히게). 종이색은 그 위쪽, 쪽 풍경은 그 아래 절반
  const LIGHTEN = .45; // 쪽 전체에 깔리므로 글자가 잘 읽히게 넉넉히
  function artFrom(cover){
    const c = document.createElement("canvas");
    c.width = cover.width; c.height = cover.height;
    const g = c.getContext("2d");
    g.drawImage(cover, 0, 0);
    g.fillStyle = `rgba(255,252,246,${LIGHTEN})`;
    g.fillRect(0, 0, c.width, c.height);
    return c;
  }
  const artCanvas = () => picked["cover"].art || (picked["cover"].art = artFrom(picked["cover"].canvas));
  // 모서리 문양 — 바탕(흰색 등)을 투명하게 지우고 문양만 남게 잘라 360px 안으로
  function cornerFrom(c){
    const d = pixels(c), a = d.data, w = c.width, h = c.height;
    let opaque = true; // 이미 투명 배경이면 그대로
    for (let x = 0; x < w && opaque; x += 4){ if (a[x * 4 + 3] < 200 || a[((h - 1) * w + x) * 4 + 3] < 200) opaque = false; }
    let k = c;
    if (opaque){
      // 바탕색 = 가장자리 띠의 가운데 값 (네 변)
      const edge = [median(d, 0, 0, 1, .03), median(d, 0, .97, 1, 1), median(d, 0, 0, .03, 1), median(d, .97, 0, 1, 1)];
      const bg = [0, 1, 2].map(i => edge.map(e => e[i]).sort((p, q) => p - q)[2]);
      k = keyOut(c, bg);
    }
    // 문양이 있는 곳만 남기기
    const kd = pixels(k).data; let x0 = w, y0 = h, x1 = 0, y1 = 0;
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (kd[(y * w + x) * 4 + 3] > 40){
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 <= x0 || y1 <= y0) throw new Error("모서리 문양에서 장식을 찾지 못했어요. 배경이 한 가지 색인 그림으로 해 주세요.");
    // 왼쪽 위 모서리에 붙여 쓰므로 왼쪽·위는 문양 끝에서 자르고, 크기는 360px 안으로
    const cw = x1 - x0 + 3, ch = y1 - y0 + 3, z = Math.min(1, 360 / Math.max(cw, ch));
    const o = document.createElement("canvas"); o.width = Math.round(cw * z); o.height = Math.round(ch * z);
    o.getContext("2d").drawImage(k, x0, y0, cw, ch, 0, 0, o.width, o.height);
    return o;
  }
  const cornerCanvas = () => picked["corner"].cut || (picked["corner"].cut = cornerFrom(picked["corner"].canvas));


  /* ---------- 색 ---------- */
  // 영역(비율)의 가운데 값 — 무늬가 조금 있어도 바탕색이 나온다
  function median(d, x0, y0, x1, y1){
    const { width: w, height: h, data } = d, ch = [[], [], []];
    const step = Math.max(1, Math.round(Math.sqrt((x1 - x0) * w * (y1 - y0) * h / 4000)));
    for (let y = Math.round(y0 * h); y < y1 * h; y += step)
      for (let x = Math.round(x0 * w); x < x1 * w; x += step){
        const i = (y * w + x) * 4; ch[0].push(data[i]); ch[1].push(data[i + 1]); ch[2].push(data[i + 2]);
      }
    return ch.map(a => { a.sort((p, q) => p - q); return a[a.length >> 1]; });
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const lum = c => (.2126 * c[0] + .7152 * c[1] + .0722 * c[2]) / 255;
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const hex = c => "#" + c.map(v => v.toString(16).padStart(2, "0")).join("").toUpperCase();
  const rgb = c => c.join(",");

  /* ---------- 쪽 그림: 종이색을 투명하게 (테두리·모서리·아래 그림만 남김) ---------- */
  function keyOut(c, paper){
    const out = document.createElement("canvas");
    out.width = c.width; out.height = c.height;
    const d = pixels(c), a = d.data;
    for (let i = 0; i < a.length; i += 4){
      const t = (dist([a[i], a[i + 1], a[i + 2]], paper) - 12) / 30; // 12 이하 = 종이, 42 이상 = 그림
      a[i + 3] = Math.round(a[i + 3] * Math.max(0, Math.min(1, t)));
    }
    out.getContext("2d").putImageData(d, 0, 0);
    return out;
  }
  const toBlob = (c, q = .9) => new Promise(res => c.toBlob(b => {
    if (b && b.type === "image/webp") return res({ blob: b, ext: "webp" });
    c.toBlob(p => res({ blob: p, ext: "png" }), "image/png"); // webp를 못 만드는 브라우저
  }, "image/webp", q));
  function shrink(c, k){
    const o = document.createElement("canvas");
    o.width = Math.round(c.width * k); o.height = Math.round(c.height * k);
    o.getContext("2d").drawImage(c, 0, 0, o.width, o.height);
    return o;
  }
  // 그림 3개를 한 번에 보낼 수 있는 크기로 (서버가 한 번에 받는 양은 6MB쯤 — 넉넉히 합쳐 3.3MB 안으로)
  async function encodeAll(canvases){
    const LIMIT = 3.3 * 1024 * 1024;
    let cs = canvases, out = null;
    for (const k of [1, .8, .65]){
      if (k < 1) cs = canvases.map(c => shrink(c, k));
      for (const q of [.9, .8, .7]){
        out = await Promise.all(cs.map(c => toBlob(c, q)));
        if (out.reduce((n, o) => n + o.blob.size, 0) <= LIMIT) return out;
      }
    }
    throw new Error("그림이 너무 커서 올릴 수 없어요. 더 작은 그림으로 해 주세요.");
  }

  /* ---------- 도안 만들기 ---------- */
  async function template(name){
    const r = await fetch(encodeURI(`/themes/_도안/${name}`), { cache: "no-store" });
    if (!r.ok) throw new Error(`빈 도안(${name})을 불러오지 못했어요.`);
    return (await r.text()).replace(/\r\n/g, "\n");
  }
  function analyse(){
    const cov = pixels(picked["cover"].canvas), plain = pixels(artCanvas());
    const leather = median(cov, .3, .4, .7, .55);
    const paper = median(plain, .3, .2, .7, .45);
    // 금색 선·바느질 색 — 표지 바탕에 맞춘 금빛 (그림 속 꽃 색이 아니라)
    const gold = c => mix([201, 156, 88], lum(c) > .5 ? [120, 85, 40] : [240, 205, 140], .25);
    const coverAcc = gold(leather), pageAcc = gold(paper);
    return { leather, paper, coverAcc, pageAcc, darkCover: lum(leather) < .5, darkPaper: lum(paper) < .5 };
  }
  function coverCss(base, c, file){
    const L = c.leather, L2 = mix(L, [0, 0, 0], .1), A = c.coverAcc;
    const text = c.darkCover ? [255, 246, 236] : [58, 46, 34];
    return base + `

/* ===== 그림으로 만든 표지 — 관리자 화면이 그림에서 뽑은 색과 바탕 그림 (위 값을 덮어씀) =====
   바탕 그림은 표지 끝까지(책등·박음질 자리 포함), 모서리 문양·금박 선·바느질은 흰색 책과 같은 자리 */
.bk-theme--새이름 .bk{
  --bk-leather: ${hex(L)}; --bk-leather-2: ${hex(L2)}; --bk-stitch: rgba(${rgb(A)},.75);
  --bk-gold: ${hex(A)}; --bk-foil: rgba(${rgb(A)},.85);
  --bk-cream: ${hex(text)}; --bk-cream-soft: rgba(${rgb(text)},.75);
  --bk-cover-art: url(/themes/새이름/${file}); --bk-cover-mount: none; --bk-cover-emblem: block; --bk-cover-frame: none;
}
.bk-theme--새이름 .bk__front{ --bk-cover-shadow: 0 18px 40px rgba(0,0,0,.22), 0 4px 10px rgba(0,0,0,.08); }
.bk-theme--새이름 .bk__emblem{ --cr-glow: ${rgb(A)}; }
.bk-theme--새이름 .bk__photo{ border-color: ${hex(A)}; }
.bk-theme--새이름 .bk__mission{ background: rgba(${rgb(L)},.82); }
.bk-theme--새이름 .bk__mission:hover{ background: rgba(${rgb(L)},.95); }
/* 로그인 칸이 풍경 위에 놓여도 잘 읽히게 — 바탕색 반투명 판 */
.bk-theme--새이름 .bk__front .auth-form,
.bk-theme--새이름 .bk__front .auth-card__switch{ background: rgba(${rgb(L)},.72); -webkit-backdrop-filter: blur(4px); backdrop-filter: blur(4px); border-radius: 12px; }
.bk-theme--새이름 .bk__front .auth-form{ padding: 10px 12px 12px; }
.bk-theme--새이름 .bk__front .auth-card__switch{ padding: 4px 10px; }
.bk-theme--새이름 .bk__front .auth-form .btn{ background: ${hex(A)}; color: ${lum(A) > .6 ? "#2E2418" : "#fff"}; }
${c.darkCover ? `.bk-theme--새이름 .bk__front .bk__quote-text{ text-shadow: 0 1px 4px rgba(0,0,0,.45); }
.bk-theme--새이름 .bk__front .auth-form input{ background: rgba(255,255,255,.94); color: #2E2418; }
.bk-theme--새이름 .bk__front .form-error{ color: #FFD9D4; background: rgba(0,0,0,.25); }` : ""}
`;
  }
  function plainCss(base, c){
    const P = c.paper, A = c.pageAcc;
    if (c.darkPaper){ // 빈 도안의 "어두운 종이" 묶음 주석을 푼다
      const start = base.indexOf("\n/*\n.bk-theme--새이름 .bk,"), end = base.lastIndexOf("*/");
      if (start >= 0 && end > start) base = base.slice(0, start) + "\n" + base.slice(start + 3, end) + base.slice(end + 2);
    }
    return base + `

/* ===== 그림으로 만든 쪽 — 관리자 화면이 그림에서 뽑은 색 (위 값을 덮어씀). 모서리 문양은 위 corner-*.svg ===== */
.bk-theme--새이름 .bk,
.bk-theme--새이름 .modal-overlay .modal-box{
  --bk-paper: ${hex(P)}; --bk-paper-edge: ${hex(mix(P, A, .3))}; --bk-stack-end: ${hex(mix(P, [0, 0, 0], .18))};
  --bk-shade: ${c.darkPaper ? "0,0,0" : "120,80,40"}; --bk-gold-rgb: ${rgb(A)};
}
.bk-theme--새이름 .modal-overlay .modal-box{ border-color: rgba(${rgb(A)},.5); }
`;
  }
  function artCss(base, file){
    return base + `

/* ===== 그림으로 만든 그림 있는 쪽 — 바탕 그림 전체를 연하게, 쪽을 꽉 채워 (아래 기준) ===== */
.bk-theme--새이름 .bk{
  --bk-page-art: url(/themes/새이름/${file}); --bk-page-art-pos: center bottom; --bk-page-art-size: cover;
}
`;
  }

  /* ---------- 칸 3개 ---------- */
  function showColors(){
    const box = document.getElementById("design-img-colors");
    if (!SLOTS_READY()){ box.hidden = true; return; }
    const c = analyse(), dot = (col, label) => `<span class="design-img__dot" style="background:${hex(col)}"></span>${label}`;
    box.innerHTML = `그림에서 뽑은 색: ${dot(c.leather, "표지 바탕")} ${dot(c.paper, "종이")} ${dot(c.coverAcc, "금색 선")}`;
    box.hidden = false;
  }
  const SLOTS_READY = () => Object.keys(SLOTS).every(k => picked[k]);
  async function pick(slotEl, file){
    const key = slotEl.dataset.slot;
    status.textContent = "";
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)){ status.textContent = `${SLOTS[key]}: png · jpg · webp 그림만 넣을 수 있어요.`; return; }
    try {
      const canvas = await loadCanvas(file), r = canvas.height / canvas.width;
      if (key === "cover" && (r < 1.25 || r > 1.75)){ status.textContent = `${SLOTS[key]}: 세로로 긴 그림(가로:세로 2:3, 예: 1024×1536)이어야 해요. 지금 그림은 ${canvas.width}×${canvas.height}예요.`; return; }
      let use = canvas, note = "";
      if (key === "cover"){
        const f = flatten(canvas); use = f.canvas;
        if (f.filled) note = "바탕 그림에 투명한 곳이 있어서 밝은 바탕색으로 채웠어요. ";
        // 위쪽(글자 자리)이 어두우면 알려 준다 — AI가 검게·회색으로 그린 때
        if (lum(median(pixels(use), .3, .05, .7, .4)) < .55)
          note += "바탕 그림 위쪽이 어두워요. 글자가 잘 안 보일 수 있으니, 위쪽이 밝은 그림으로 다시 뽑는 걸 권해요.";
      }
      picked[key] = { canvas: use, name: file.name };
      if (key === "corner") cornerCanvas(); // 장식을 못 찾으면 여기서 알려 준다
      slotEl.classList.add("has-img");
      const thumb = key === "corner" ? cornerCanvas().toDataURL("image/png") : use.toDataURL("image/jpeg", .7);
      slotEl.querySelector(".design-img__thumb").style.backgroundImage = `url(${thumb})`;
      status.textContent = note;
      slotEl.querySelector("small").textContent = file.name;
      showColors();
    } catch (err){ status.textContent = err.message; }
  }
  form.querySelectorAll("[data-slot]").forEach(slot => {
    const input = slot.querySelector("input[type=file]");
    // 고른 뒤 바로 칸을 비워 둔다 — 같은 그림을 다시 골라도 다시 읽히게
    input.addEventListener("change", () => { const f = input.files[0]; input.value = ""; pick(slot, f); });
    // ✕ — 넣은 그림 빼기 (칸 전체가 파일 고르기 단추라, 누를 때 파일 창이 열리지 않게 막는다)
    slot.querySelector(".design-img__clear").addEventListener("click", e => {
      e.preventDefault(); e.stopPropagation();
      clearSlot(slot); showColors(); status.textContent = "";
    });
    ["dragenter", "dragover"].forEach(t => slot.addEventListener(t, e => { e.preventDefault(); slot.classList.add("is-over"); }));
    ["dragleave", "drop"].forEach(t => slot.addEventListener(t, () => slot.classList.remove("is-over")));
    slot.addEventListener("drop", e => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) pick(slot, f); });
  });
  function clearSlot(s){
    delete picked[s.dataset.slot];
    s.querySelector("input[type=file]").value = "";
    s.classList.remove("has-img");
    s.querySelector(".design-img__thumb").style.backgroundImage = "";
    s.querySelector("small").textContent = "눌러서 고르거나 끌어다 놓기";
  }
  function reset(){
    form.reset();
    form.querySelectorAll("[data-slot]").forEach(clearSlot);
    document.getElementById("design-img-colors").hidden = true;
  }

  /* ---------- 등록 ---------- */
  form.addEventListener("submit", async e => {
    e.preventDefault();
    // 지금 고른 달(관리자 화면의 ‹ ›)에 바로 넣는다 — 이름을 비우면 "○월 디자인"
    const month = (typeof designMonthSel === "string" && designMonthSel) || "";
    const nameEl = document.getElementById("design-img-name");
    const name = nameEl.value.trim() || (month ? `${+month.split("-")[1]}월 디자인` : "새 디자인");
    const missing = Object.keys(SLOTS).filter(k => !picked[k]).map(k => SLOTS[k]);
    if (missing.length){ status.textContent = `그림이 빠졌어요: ${missing.join(", ")}`; return; }
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      status.textContent = "그림에서 색을 뽑는 중…";
      const c = analyse();
      // 쪽 그림 — 연하게 한 바탕 그림 전체
      const keyed = artCanvas();
      const [cov, art] = await encodeAll([picked["cover"].canvas, keyed]);
      const corner = await new Promise(r => cornerCanvas().toBlob(r, "image/png"));
      const files = [["cover." + cov.ext, cov.blob], ["page-art." + art.ext, art.blob], ["corner-tl.png", corner]];
      const [tc, tp, ta] = await Promise.all(["cover.css", "page-plain.css", "page-art.css"].map(template));
      const css = n => new Blob([n], { type: "text/css" });
      files.push(["cover.css", css(coverCss(tc, c, files[0][0]))]);
      files.push(["page-plain.css", css(plainCss(tp, c))]);
      files.push(["page-art.css", css(artCss(ta, files[1][0]))]);
      status.textContent = "올리는 중…";
      const payload = await Promise.all(files.map(async ([file, blob]) => ({ file, data: await fileToBase64(blob) })));
      // 한 번에 보낸다 — 나눠 보내면 서버가 방금 만든 디자인을 못 찾을 때가 있다
      await designPost({ action: "createFull", name, swatch: [hex(c.leather), hex(c.coverAcc)], files: payload, month });
      reset();
      document.getElementById("month-set-new").open = false;
      status.textContent = "";
      if (month){ const [y, m] = month.split("-"); document.getElementById("design-admin-status").textContent = `"${name}" 디자인을 ${y}년 ${+m}월에 넣었어요.`; }
    } catch (err){
      status.textContent = err.message;
    }
    btn.disabled = false;
    renderAdminDesign();
  });
})();

/* ---------- 그림 프롬프트 — _도안/그림-프롬프트.md의 ``` 칸 두 개를 보여 주고 복사한다. 적은 분위기는 ①의 【 】 자리에 들어간다 ---------- */
(function(){
  const box = document.getElementById("design-prompts");
  if (!box) return;
  const areas = [...box.querySelectorAll("textarea")], btns = [...box.querySelectorAll("[data-prompt-copy]")];
  const mood = document.getElementById("design-prompt-mood"), status = document.getElementById("design-prompt-status");
  let texts = null;
  const fill = () => {
    if (!texts) return;
    const m = mood.value.trim();
    areas.forEach((a, i) => { a.value = m ? texts[i].replace(/【[^】]*】/, () => m) : texts[i]; });
  };
  async function load(){
    if (texts) return;
    try {
      const r = await fetch(encodeURI("/themes/_도안/그림-프롬프트.md"), { cache: "no-store" });
      const found = r.ok ? [...(await r.text()).replace(/\r/g, "").matchAll(/^```\n([\s\S]*?)\n```$/gm)].map(x => x[1]) : [];
      if (found.length < 2) throw new Error();
      texts = found.slice(0, 2);
      fill();
      btns.forEach(b => { b.disabled = false; });
      status.textContent = "";
    } catch { status.textContent = "프롬프트를 불러오지 못했어요. 책 디자인을 다시 눌러 주세요."; }
  }
  document.querySelector('[data-admin-tab="design"]').addEventListener("click", load);
  mood.addEventListener("input", fill);
  box.addEventListener("click", async e => {
    const b = e.target.closest("[data-prompt-copy]"); if (!b) return;
    const i = +b.dataset.promptCopy, a = areas[i];
    let ok = true;
    try { await navigator.clipboard.writeText(a.value); }
    catch { a.focus(); a.select(); ok = document.execCommand("copy"); }
    if (!ok){ status.textContent = "복사하지 못했어요. 글을 길게 눌러 직접 복사해 주세요."; return; }
    status.textContent = i === 0 && !mood.value.trim() ? "복사했어요. 분위기를 적지 않아서, 붙여 넣은 뒤 【 】 안을 바꿔 주세요." : "복사했어요. AI 대화창에 붙여 넣어 주세요.";
    b.textContent = "복사됨";
    clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = "복사"; }, 2000);
  });
})();
