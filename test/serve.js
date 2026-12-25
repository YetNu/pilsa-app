// 화면까지 눌러 보는 시험용 서버 — npm run dev:fake → http://localhost:8891 (실제 시트를 쓰지 않는다)
const http = require("http"), fs = require("fs"), path = require("path");
const { call } = require("./fake");
const PUBLIC = path.join(__dirname, "../public");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".mp3": "audio/mpeg" };
http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  if (req.url.startsWith("/api/")){
    const r = await call(req.method, req.url, { body: Buffer.concat(chunks).toString(), token: (req.headers.authorization || "").replace(/^Bearer /, "") });
    res.writeHead(r.statusCode, r.headers); res.end(r.isBase64Encoded ? Buffer.from(r.body, "base64") : r.body); return;
  }
  const file = path.join(PUBLIC, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file)){ res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": `${TYPES[path.extname(file)] || "application/octet-stream"}; charset=utf-8`, "Cache-Control": "no-store" }); res.end(fs.readFileSync(file));
}).listen(process.env.PORT || 8891, () => console.log("시험용 서버: http://localhost:8891"));
