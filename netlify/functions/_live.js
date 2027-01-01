// 나눔 실시간 전달 — 새 글·댓글·반응을 Pusher로 접속한 회원에게 바로 보낸다.
// 기록은 늘 구글 시트에 남는다. 환경변수(PUSHER_APP_ID·KEY·SECRET·CLUSTER)가 없거나 Pusher가 멈추면 화면이 예전처럼 주기적으로 확인한다
const crypto = require("crypto");
const CHANNEL = "private-board"; // private- : 서버가 도장을 찍어 준(로그인한) 사람만 들을 수 있다
const MAX_BYTES = 9000; // Pusher는 한 번에 10KB까지

function config(){
  const [appId, key, secret, cluster] = ["APP_ID", "KEY", "SECRET", "CLUSTER"].map(k => (process.env[`PUSHER_${k}`] || "").trim());
  return appId && key && secret && /^[a-z0-9-]+$/.test(cluster) ? { appId, key, secret, cluster } : null;
}
const sign = (secret, text) => crypto.createHmac("sha256", secret).update(text).digest("hex");

// 화면에 알려 줄 것 — 비밀(secret)은 절대 담지 않는다
function publicConfig(){ const c = config(); return c && { key: c.key, cluster: c.cluster, channel: CHANNEL }; }

// 들어도 되는 사람이라는 도장
function authorize(socketId){
  const c = config();
  return c && /^\d+\.\d+$/.test(socketId || "") ? `${c.key}:${sign(c.secret, `${socketId}:${CHANNEL}`)}` : null;
}

// 보내기 — 실패해도 글은 이미 저장됐으므로 오류를 내지 않는다
async function send(change, socketId){
  const c = config(); if (!c) return;
  try {
    let data = JSON.stringify(change);
    if (Buffer.byteLength(data) > MAX_BYTES) data = JSON.stringify({ type: "refresh" }); // 너무 길면 "새로 받아 가라"고만
    const body = JSON.stringify({ name: "change", channel: CHANNEL, data, ...(/^\d+\.\d+$/.test(socketId || "") ? { socket_id: socketId } : {}) }); // 보낸 화면은 빼고
    const path = `/apps/${c.appId}/events`;
    const query = `auth_key=${c.key}&auth_timestamp=${Math.floor(Date.now() / 1000)}&auth_version=1.0&body_md5=${crypto.createHash("md5").update(body).digest("hex")}`;
    const res = await fetch(`https://api-${c.cluster}.pusher.com${path}?${query}&auth_signature=${sign(c.secret, `POST\n${path}\n${query}`)}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(2000) });
    if (!res.ok) console.error("실시간 전달 실패:", res.status);
  } catch (err){ console.error("실시간 전달 실패:", err.name); }
}

module.exports = { publicConfig, authorize, send };
