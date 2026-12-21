// 모든 요청이 거치는 틀 — 방식(GET·POST) 고르기, 본문 읽기, 오류를 알아볼 수 있는 응답으로 바꾸기.
// 돌려준 값은 그대로 JSON 응답이 된다 (statusCode가 들어 있으면 파일처럼 완성된 응답으로 본다)
const fail = (statusCode, message) => { throw { statusCode, message }; };

const json = (statusCode, body) => ({
  statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body),
});

function endpoint(methods){
  return async event => {
    try {
      const run = methods[event.httpMethod];
      if (!run) return { statusCode: 405, body: "Method Not Allowed" };
      let body = {};
      if (event.httpMethod === "POST"){ try { body = JSON.parse(event.body || "{}") || {}; } catch { fail(400, "잘못된 요청이에요."); } }
      const out = await run(event, body);
      return out.statusCode ? out : json(200, out);
    } catch (err){
      if (!err.statusCode) console.error(err);
      return json(err.statusCode || 500, { error: err.message || "서버 오류가 발생했어요." });
    }
  };
}

// POST { action } → 이름이 같은 함수. 함수는 (로그인한 사람, 본문)을 받는다
function actions(authorize, table){
  return async (event, body) => {
    const user = await authorize(event);
    if (!Object.hasOwn(table, body.action)) fail(400, "알 수 없는 요청이에요.");
    return (await table[body.action](user, body)) || { ok: true };
  };
}

module.exports = { endpoint, actions, fail };
