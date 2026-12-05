/* ===========================================================
   계시록 암기 — 한 절 테스트 음성 입력 (🎤)
   - 브라우저의 음성 인식(Web Speech API)으로 말한 것을 입력칸에 받아 적는다 (한국어)
   - 🎤 를 누르면 듣기 시작, 다시 누르면 멈춤. 받아 적은 글은 손으로 고칠 수 있다
   - 이 기능이 없는 브라우저(일부 삼성 인터넷·파이어폭스 등)에서는 🎤 가 보이지 않는다
   - 입력칸이 감춰지면(채점·본문 보기·다른 화면) 저절로 멈춘다
   =========================================================== */
const MemoVoice = (() => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const supported = !!Recognition;

  // textarea 옆에 🎤 를 붙인다. hideTarget: 이 요소가 감춰지면 듣기를 멈춘다
  function attach(textarea, hideTarget){
    if (!supported) return null;
    // 입력칸과 🎤 를 한 상자로 묶는다 (안내 문구는 그 아래)
    const wrap = document.createElement("div");
    wrap.className = "memo-voice";
    textarea.before(wrap);
    wrap.appendChild(textarea);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "memo-voice__btn";
    btn.setAttribute("aria-label", "말로 입력");
    btn.title = "말로 입력";
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="9" y="2" width="6" height="12" rx="3"/>
        <path d="M5 10v1a7 7 0 0 0 14 0v-1"/><line x1="12" y1="18" x2="12" y2="22"/>
      </svg>`;
    wrap.appendChild(btn);
    const note = document.createElement("p");
    note.className = "memo-voice__note";
    note.hidden = true;
    wrap.after(note);

    let rec = null;      // 지금 듣는 중인 인식기
    let base = "";       // 듣기 시작할 때 이미 입력칸에 있던 글
    let finals = "";     // 이번에 확정된 글

    function setValue(text){
      textarea.value = text;
      textarea.dispatchEvent(new Event("input", { bubbles: true })); // 높이 맞추기 등
    }
    function showNote(text){ note.textContent = text; note.hidden = !text; }
    function setListening(on){
      btn.classList.toggle("is-listening", on);
      btn.setAttribute("aria-label", on ? "말로 입력 멈춤" : "말로 입력");
      btn.title = on ? "멈춤" : "말로 입력";
    }

    function stop(){
      if (!rec) return;
      const r = rec;
      rec = null;
      try { r.stop(); } catch { /* 이미 멈춤 */ }
      setListening(false);
    }

    function start(){
      showNote("");
      const r = new Recognition();
      r.lang = "ko-KR";
      r.continuous = true;      // 쉬었다 말해도 계속 받아 적는다
      r.interimResults = true;  // 말하는 동안에도 글자가 바로 보이게
      base = textarea.value.replace(/\s+$/, "");
      if (base) base += " ";
      finals = "";
      r.onresult = e => {
        if (rec !== r) return;
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++){
          const t = e.results[i][0].transcript;
          if (e.results[i].isFinal) finals += (finals && !/\s$/.test(finals) ? " " : "") + t.trim();
          else interim += t;
        }
        setValue((base + finals + (interim ? (finals ? " " : "") + interim.trim() : "")).replace(/\s+/g, " "));
      };
      r.onerror = e => {
        if (rec !== r) return;
        if (e.error === "not-allowed" || e.error === "service-not-allowed") showNote("마이크를 쓸 수 있게 허용해 주세요.");
        else if (e.error === "no-speech") showNote("소리가 들리지 않았어요. 다시 눌러 말해 주세요.");
        else if (e.error === "network") showNote("음성 인식에 인터넷 연결이 필요해요.");
        else if (e.error !== "aborted") showNote("음성 인식이 멈췄어요. 다시 눌러 주세요.");
        stop();
      };
      // 브라우저가 스스로 끝내면(한동안 말이 없을 때 등) 단추도 원래대로
      r.onend = () => { if (rec === r){ rec = null; setListening(false); } };
      rec = r;
      setListening(true);
      try { r.start(); } catch { stop(); showNote("음성 인식을 시작하지 못했어요. 다시 눌러 주세요."); }
    }

    // 누를 때 입력칸 포커스(폰 키보드)가 빠지지 않게
    btn.addEventListener("pointerdown", e => e.preventDefault());
    btn.addEventListener("click", () => rec ? stop() : start());
    // 직접 고치기 시작하면 듣기를 멈춘다 (받아 적는 글이 고친 내용을 덮어쓰지 않게)
    textarea.addEventListener("keydown", () => { if (rec) stop(); });
    // 입력칸이 감춰지면 멈춘다
    if (hideTarget){
      new MutationObserver(() => { if (hideTarget.hidden){ stop(); showNote(""); } })
        .observe(hideTarget, { attributes: true, attributeFilter: ["hidden"] });
    }
    // 단축키(Ctrl+V)로 켜고 끄기 — 🎤 를 누른 것과 같다
    function toggle(){ if (rec) stop(); else { textarea.focus(); start(); } }
    return { stop, toggle };
  }

  return { supported, attach };
})();
