const crypto = require("crypto");
const store = require("./_store");
const { requireUser, requirePerm, withPerm } = require("./_auth");
const { hasPerm } = require("../../public/js/data");
const { endpoint, actions, fail } = require("./_http");

// 뽑기 — 종류(세트)마다 이름·항목·회원별 남은 기회가 따로 있다
const MAX = { items: 100, text: 40, tokens: 99, sets: 20, name: 20 };
const GONE = "없어진 뽑기예요. 새로고침 후 다시 해주세요.", NO_LOG = "기록을 찾을 수 없어요. 새로고침 후 다시 해주세요.";
const cleanName = name => String(name || "").trim().slice(0, MAX.name) || fail(400, "뽑기 이름을 적어 주세요.");
const itemsOf = async id => (await store.getGachaItems()).filter(it => it.set === id).map(({ type, text }) => ({ type, text }));
const findSet = async id => (await store.getGachaSets()).find(s => s.id === String(id)) || fail(404, GONE);

// GET → 뽑기마다 항목과 내 남은 기회 / ?recent=1 모두의 최근 20개 (&set=번호 → 그 뽑기 것만) / ?mine=1 내 기록 / ?admin=1 관리자 화면
exports.handler = endpoint({
  async GET(event){
    const q = event.queryStringParameters || {};
    const me = q.admin ? await requirePerm(event, "gacha.set", "gacha.token", "gacha.log") : await requireUser(event);
    if (q.mine) return { log: (await store.getGachaLog()).filter(l => l.name === me.name).map(({ name, ...l }) => l) };
    const users = await store.getUsers();
    if (q.recent){
      // 기록에는 뽑기 이름만 남는다 — 다른 뽑기 이름이 적힌 것만 빼서, 이름이 바뀌거나 없어진 뽑기의 기록도 계속 보이게
      const others = new Set(q.set ? (await store.getGachaSets()).filter(s => s.id !== q.set).map(s => s.name) : []);
      return { log: (await store.getGachaLog()).filter(l => !others.has(l.setName)).slice(0, 20).map(({ name, used, ...l }) => ({ who: (users.find(u => u.name === name) || {}).nickname || name, ...l })) };
    }
    const tokens = await store.getGachaTokens();
    const sets = await Promise.all((await store.getGachaSets()).map(async s => ({ ...s, items: await itemsOf(s.id) })));
    if (!q.admin) return { sets: sets.map(s => ({ ...s, tokens: (tokens[s.id] || {})[me.name] || 0 })) };
    return {
      sets, tokens: hasPerm(me, "gacha.token") ? tokens : {}, log: hasPerm(me, "gacha.log") ? (await store.getGachaLog()).slice(0, 50) : [],
      users: !hasPerm(me, "gacha.token") ? [] : users.filter(u => u.status === "approved").map(({ name, nickname }) => ({ name, nickname })),
    };
  },

  POST: actions(requireUser, {
    // 무엇이 나올지는 서버가 정한다
    async draw(me, { set }){
      await store.refresh();
      const found = await findSet(set), items = await itemsOf(found.id);
      const left = ((await store.getGachaTokens())[found.id] || {})[me.name] || 0;
      if (left < 1) fail(400, "뽑기 기회가 없어요.");
      if (!items.length) fail(400, "아직 뽑기 항목이 없어요.");
      const index = crypto.randomInt(items.length), item = items[index];
      await store.setGachaTokens(found.id, me.name, left - 1);
      await store.addGachaLog({ name: me.name, ...item, setName: found.name });
      return { index, item, items, tokens: left - 1 };
    },
    // 화면이 기다리지 않게 번호는 화면이 정해 보낸다 — 겹치면 거절
    addSet: withPerm("gacha.set", async (_, { id, name }) => {
      const set = { id: String(id), name: cleanName(name) };
      await store.refresh();
      const sets = await store.getGachaSets();
      if (sets.length >= MAX.sets) fail(400, `뽑기는 ${MAX.sets}개까지 만들 수 있어요.`);
      if (!/^\d{1,6}$/.test(set.id) || sets.some(s => s.id === set.id)) fail(409, "뽑기를 만들지 못했어요. 새로고침 후 다시 해주세요.");
      await store.saveGachaSets([...sets, set]);
      return { ok: true, set };
    }),
    renameSet: withPerm("gacha.set", async (_, { set, name }) => {
      const next = { ...(await findSet(set)), name: cleanName(name) };
      await store.saveGachaSets((await store.getGachaSets()).map(s => s.id === next.id ? next : s));
      return { ok: true, set: next };
    }),
    // 항목과 남은 기회도 함께 없앤다 (뽑은 기록은 남는다)
    deleteSet: withPerm("gacha.set", async (_, { set }) => {
      const { id } = await findSet(set);
      if ((await store.getGachaSets()).length < 2) fail(400, "뽑기는 하나 이상 있어야 해요.");
      await store.deleteGachaSet(id);
    }),
    setItems: withPerm("gacha.set", async (_, { set, items }) => {
      const { id } = await findSet(set);
      if (!Array.isArray(items) || items.length > MAX.items) fail(400, `항목은 ${MAX.items}개까지 넣을 수 있어요.`);
      const clean = items.map(it => ({ type: it && ["pen", "love", "lose"].includes(it.type) ? it.type : "win", text: String((it && it.text) || "").trim().slice(0, MAX.text) })).filter(it => it.text);
      await store.setGachaItems(id, clean);
      return { ok: true, items: clean };
    }),
    setTokens: withPerm("gacha.token", async (_, { set, name, count }) => {
      const { id } = await findSet(set);
      if (!Number.isInteger(count) || count < 0 || count > MAX.tokens) fail(400, `뽑기 기회는 0~${MAX.tokens}번으로 정해 주세요.`);
      if (!(await store.getUsers()).some(u => u.name === name && u.status === "approved")) fail(404, "회원을 찾을 수 없어요.");
      await store.setGachaTokens(id, name, count);
      return { ok: true, name, count };
    }),
    setLogUsed: withPerm("gacha.log", async (_, { name, at, used }) => { if (!(await store.setGachaLogUsed(name, at, !!used))) fail(404, NO_LOG); }),
    deleteLog: withPerm("gacha.log", async (_, { name, at }) => { if (!(await store.deleteGachaLog(name, at))) fail(404, NO_LOG); }),
  }),
});
