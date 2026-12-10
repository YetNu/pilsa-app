/* ===========================================================
   관리자: 그림 3장으로 책 디자인 만들기
   AI로 만든 그림 2장(표지 · 그림 있는 쪽, 세로 2:3)을 넣으면 — 그림 없는 쪽은 그림 있는 쪽의 위 절반으로 만든다
   ① 그림에서 가죽·종이·장식 색을 뽑고
   ② 쪽 그림은 종이색을 투명하게 지워 테두리·모서리·아래 그림만 남기고
   ③ 빈 도안(_도안/*.css)에 그 색과 그림을 덧붙여 도안 3개를 만든 뒤
   기존 올리기 흐름(create → upload → finish)으로 올린다.
   화면에서는 그림을 9칸으로 나눠(border-image) 모서리·아래 그림은 비율 그대로, 가운데만 늘어난다.
   =========================================================== */
(function(){
  const form = document.getElementById("design-img-form");
  if (!form) return;
  const status = document.getElementById("design-img-status");
  const SLOTS = { "cover": "표지", "page-art": "그림 있는 쪽" };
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
  // 그림 없는 쪽 — 그림 있는 쪽의 위 절반(깨끗한 종이·테두리 선·위 모서리)을 위아래로 뒤집어 아래 절반에 붙인다.
  // 그래서 두 쪽의 종이 색·장식이 늘 똑같다 (AI에게 따로 그리게 하면 색이 달라진다)
  function plainFrom(art){
    const w = art.width, h = art.height, top = Math.ceil(h / 2), c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    g.drawImage(art, 0, 0, w, top, 0, 0, w, top);
    g.translate(0, h); g.scale(1, -1);
    g.drawImage(art, 0, 0, w, h - top, 0, 0, w, h - top);
    return c;
  }
  const plainCanvas = () => picked["page-art"].plain || (picked["page-art"].plain = plainFrom(picked["page-art"].canvas));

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
  // 모서리 장식 색 — 네 모서리에서 바탕과 많이 다른 점들의 평균
  function accent(d, base){
    const { width: w, height: h, data } = d, sum = [0, 0, 0];
    let n = 0;
    const cw = Math.round(w * .2), chh = Math.round(h * .2);
    for (const [ox, oy] of [[0, 0], [w - cw, 0], [0, h - chh], [w - cw, h - chh]])
      for (let y = oy; y < oy + chh; y += 2)
        for (let x = ox; x < ox + cw; x += 2){
          const i = (y * w + x) * 4, p = [data[i], data[i + 1], data[i + 2]];
          if (dist(p, base) > 70){ sum[0] += p[0]; sum[1] += p[1]; sum[2] += p[2]; n++; }
        }
    if (n < 50) return null;
    return sum.map(v => Math.round(v / n));
  }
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
  const toBlob = c => new Promise(res => c.toBlob(b => {
    if (b && b.type === "image/webp") return res({ blob: b, ext: "webp" });
    c.toBlob(p => res({ blob: p, ext: "png" }), "image/png"); // webp를 못 만드는 브라우저
  }, "image/webp", .9));

  /* ---------- 도안 만들기 ---------- */
  async function template(name){
    const r = await fetch(encodeURI(`/themes/_도안/${name}`), { cache: "no-store" });
    if (!r.ok) throw new Error(`빈 도안(${name})을 불러오지 못했어요.`);
    return (await r.text()).replace(/\r\n/g, "\n");
  }
  function analyse(){
    const cov = pixels(picked["cover"].canvas), plain = pixels(plainCanvas());
    const leather = median(cov, .3, .4, .7, .55);
    const paper = median(plain, .3, .35, .7, .6);
    const coverAcc = accent(cov, leather) || mix(leather, lum(leather) > .5 ? [120, 90, 40] : [230, 200, 140], .6);
    const pageAcc = accent(plain, paper) || mix(paper, lum(paper) > .5 ? [150, 110, 60] : [220, 190, 130], .6);
    return { leather, paper, coverAcc, pageAcc, darkCover: lum(leather) < .5, darkPaper: lum(paper) < .5 };
  }
  function coverCss(base, c, file){
    const L = c.leather, L2 = mix(L, [0, 0, 0], .1), A = c.coverAcc;
    const text = c.darkCover ? [255, 246, 236] : [58, 46, 34];
    return base + `

/* ===== 그림으로 만든 표지 — 관리자 화면이 그림에서 뽑은 색 (위 값을 덮어씀) =====
   표지 그림을 9칸으로 나눠: 모서리·아래 풍경(45%)은 비율 그대로, 가운데 가죽만 늘어난다. 십자가만 그대로 둔다 */
.bk-theme--새이름 .bk{
  --bk-leather: ${hex(L)}; --bk-leather-2: ${hex(L2)}; --bk-stitch: rgba(${rgb(A)},.6);
  --bk-gold: ${hex(A)}; --bk-foil: rgba(${rgb(A)},.8);
  --bk-cream: ${hex(text)}; --bk-cream-soft: rgba(${rgb(text)},.75);
  --bk-cover-corner-tl: none; --bk-cover-corner-tr: none; --bk-cover-corner-bl: none; --bk-cover-corner-br: none;
  --bk-cover-frame: none; --bk-cover-art: none; --bk-cover-mount: none; --bk-cover-emblem: block;
}
.bk-theme--새이름 .bk__front{
  isolation: isolate; background: ${hex(L)};
  --bk-cover-shadow: 0 18px 40px rgba(0,0,0,.22), 0 4px 10px rgba(0,0,0,.08);
}
.bk-theme--새이름 .bk__front::before{
  inset: 0; z-index: -1; border-radius: inherit; box-shadow: none; outline: none; background: none;
  border-image: url(/themes/새이름/${file}) 20% 20% 45% 20% fill / calc(var(--bk-w) * .3) calc(var(--bk-w) * .2) calc(var(--bk-w) * .675) / 0 stretch;
}
.bk-theme--새이름 .bk__front::after{ display: none; }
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
  function plainCss(base, c, file){
    const P = c.paper, A = c.pageAcc;
    if (c.darkPaper){ // 빈 도안의 "어두운 종이" 묶음 주석을 푼다
      const start = base.indexOf("\n/*\n.bk-theme--새이름 .bk,"), end = base.lastIndexOf("*/");
      if (start >= 0 && end > start) base = base.slice(0, start) + "\n" + base.slice(start + 3, end) + base.slice(end + 2);
    }
    const frame = `url(/themes/새이름/${file}) 20%`;
    return base + `

/* ===== 그림으로 만든 쪽 — 관리자 화면이 그림에서 뽑은 색 (위 값을 덮어씀) =====
   쪽 그림에서 종이색을 지운 테두리 그림을 9칸으로 나눠 붙인다: 모서리는 그대로, 변은 늘어난다 */
.bk-theme--새이름 .bk,
.bk-theme--새이름 .modal-overlay .modal-box{
  --bk-paper: ${hex(P)}; --bk-paper-edge: ${hex(mix(P, A, .3))}; --bk-stack-end: ${hex(mix(P, [0, 0, 0], .18))};
  --bk-shade: ${c.darkPaper ? "0,0,0" : "120,80,40"}; --bk-gold-rgb: ${rgb(A)};
  --bk-corner-tl: none; --bk-corner-tr: none; --bk-corner-bl: none; --bk-corner-br: none; --bk-frame: none;
}
.bk-theme--새이름 .bk__page::before{
  inset: 0; border-radius: inherit; box-shadow: none; background: none;
  border-image: ${frame} fill / calc(var(--bk-w) * .3) calc(var(--bk-w) * .2) / 0 stretch;
}
.bk-theme--새이름 .bk__reader-frame{
  box-shadow: none; background: none;
  border-image: ${frame} / calc(var(--bk-w) * .28) calc(var(--bk-w) * .19) / 0 stretch;
}
.bk-theme--새이름 .modal-overlay .modal-box{ border-color: rgba(${rgb(A)},.5); }
.bk-theme--새이름 .modal-overlay .modal-box::before{
  inset: 0; border-radius: inherit; box-shadow: none; background: none;
  border-image: ${frame} fill / 72px 48px / 0 stretch;
}
`;
  }
  function artCss(base, file){
    return base + `

/* ===== 그림으로 만든 그림 있는 쪽 — 아래 40%(풍경)는 비율 그대로, 가운데만 늘어난다 ===== */
.bk-theme--새이름 .bk{ --bk-page-art: none; }
.bk-theme--새이름 .bk__back::before{
  inset: 0; border-radius: inherit; box-shadow: none; background: none;
  border-image: url(/themes/새이름/${file}) 20% 20% 40% 20% fill / calc(var(--bk-w) * .3) calc(var(--bk-w) * .2) calc(var(--bk-w) * .6) / 0 stretch;
}
`;
  }

  /* ---------- 칸 3개 ---------- */
  function showColors(){
    const box = document.getElementById("design-img-colors");
    if (!SLOTS_READY()){ box.hidden = true; return; }
    const c = analyse(), dot = (col, label) => `<span class="design-img__dot" style="background:${hex(col)}"></span>${label}`;
    box.innerHTML = `그림에서 뽑은 색: ${dot(c.leather, "가죽")} ${dot(c.coverAcc, "표지 장식")} ${dot(c.paper, "종이")} ${dot(c.pageAcc, "쪽 장식")}`;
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
      if (r < 1.25 || r > 1.75){ status.textContent = `${SLOTS[key]}: 세로로 긴 그림(가로:세로 2:3, 예: 1024×1536)이어야 해요. 지금 그림은 ${canvas.width}×${canvas.height}예요.`; return; }
      picked[key] = { canvas, name: file.name };
      slotEl.classList.add("has-img");
      slotEl.querySelector(".design-img__thumb").style.backgroundImage = `url(${canvas.toDataURL("image/jpeg", .7)})`;
      slotEl.querySelector("small").textContent = file.name;
      showColors();
    } catch (err){ status.textContent = err.message; }
  }
  form.querySelectorAll("[data-slot]").forEach(slot => {
    const input = slot.querySelector("input[type=file]");
    input.addEventListener("change", () => pick(slot, input.files[0]));
    ["dragenter", "dragover"].forEach(t => slot.addEventListener(t, e => { e.preventDefault(); slot.classList.add("is-over"); }));
    ["dragleave", "drop"].forEach(t => slot.addEventListener(t, () => slot.classList.remove("is-over")));
    slot.addEventListener("drop", e => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) pick(slot, f); });
  });
  function reset(){
    Object.keys(picked).forEach(k => delete picked[k]);
    form.reset();
    form.querySelectorAll("[data-slot]").forEach(s => {
      s.classList.remove("has-img");
      s.querySelector(".design-img__thumb").style.backgroundImage = "";
      s.querySelector("small").textContent = "눌러서 고르거나 끌어다 놓기";
    });
    document.getElementById("design-img-colors").hidden = true;
  }

  /* ---------- 등록 ---------- */
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const nameEl = document.getElementById("design-img-name"), name = nameEl.value.trim();
    if (!name){ nameEl.focus(); status.textContent = "디자인 이름을 적어 주세요."; return; }
    const missing = Object.keys(SLOTS).filter(k => !picked[k]).map(k => SLOTS[k]);
    if (missing.length){ status.textContent = `그림이 빠졌어요: ${missing.join(", ")}`; return; }
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    let id = null;
    try {
      status.textContent = "그림에서 색을 뽑는 중…";
      const c = analyse();
      const [cov, frame, art] = await Promise.all([
        toBlob(picked["cover"].canvas),
        toBlob(keyOut(plainCanvas(), c.paper)),
        toBlob(keyOut(picked["page-art"].canvas, c.paper)),
      ]);
      const files = [
        ["cover." + cov.ext, cov.blob], ["page-frame." + frame.ext, frame.blob], ["page-art." + art.ext, art.blob],
      ];
      const [tc, tp, ta] = await Promise.all(["cover.css", "page-plain.css", "page-art.css"].map(template));
      const css = n => new Blob([n], { type: "text/css" });
      files.push(["cover.css", css(coverCss(tc, c, files[0][0]))]);
      files.push(["page-plain.css", css(plainCss(tp, c, files[1][0]))]);
      files.push(["page-art.css", css(artCss(ta, files[2][0]))]);
      const big = files.find(([, b]) => b.size > 4 * 1024 * 1024);
      if (big) throw new Error(`"${big[0]}" 그림이 너무 커요 (4MB까지). 더 작은 그림으로 해 주세요.`);

      status.textContent = "올리는 중…";
      ({ id } = await api("/themes", { method: "POST", body: { action: "create", name, swatch: [hex(c.leather), hex(c.coverAcc)] } }));
      for (let i = 0; i < files.length; i++){
        status.textContent = `올리는 중… (${i + 1}/${files.length})`;
        await api("/themes", { method: "POST", body: { action: "upload", id, file: files[i][0], data: await fileToBase64(files[i][1]) } });
      }
      await designPost({ action: "finish", id });
      reset();
      status.textContent = `"${name}" 디자인을 등록했어요. 목록에서 "이 기기에 입혀 보기"로 확인해 보세요.`;
    } catch (err){
      status.textContent = err.message;
      if (id) api("/themes", { method: "POST", body: { action: "delete", id } }).catch(() => {}); // 올리다 만 것은 치운다
    }
    btn.disabled = false;
    renderAdminDesign();
  });
})();
