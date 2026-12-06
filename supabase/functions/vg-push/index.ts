// ВЕЗУ — груз: Web Push + заявки в Telegram (@vezu_orders_bot). Приватный VAPID-ключ и токен бота только из Vault, в ответ не попадают.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const ALLOWED = (Deno.env.get("VZ_ALLOWED_ORIGINS") ?? "https://avtomaster24bot-lab.github.io").split(",").map((s) => s.trim());
const PUBLIC = Deno.env.get("VG_VAPID_PUBLIC") ?? "BMSscuonlsOpZ7vugCp7hPztw7oN60zlLuwN30aNgzBXxD-_iuIb-iDdIdqwsMkILvk_rBxb-4xzoe4wWea8RXQ";
const SUBJECT = "mailto:avtomaster24bot-lab@users.noreply.github.com";
const SITE = "https://avtomaster24bot-lab.github.io/vezu-golos/";

function cors(origin: string | null): Record<string, string> {
  const ok = !!(origin && (ALLOWED.includes(origin) || origin.startsWith("https://avtomaster24bot-lab.github.io") || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : ALLOWED[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-vg-hook",
    Vary: "Origin",
  };
}
const json = (b: unknown, status: number, h: Record<string, string>) =>
  new Response(JSON.stringify(b), { status, headers: { ...h, "Content-Type": "application/json" } });

type Sub = { endpoint: string; p256dh: string; auth: string };

function db() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
}

async function secrets(client: ReturnType<typeof db>) {
  const { data, error } = await client.rpc("vg_internal_get_vapid");
  if (error) throw new Error("vapid_rpc");
  const priv = data && (data as { private?: string }).private;
  const hook = data && (data as { hook?: string }).hook;
  if (!priv) throw new Error("no_vapid");
  return { priv: String(priv), hook: hook ? String(hook) : "" };
}

function setup(priv: string) {
  webpush.setVapidDetails(SUBJECT, PUBLIC, priv);
}

function copy(sub: Sub) {
  return { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } };
}

const TITLES: Record<string, (p: Record<string, unknown>) => { title: string; body: string }> = {
  new_request: () => ({ title: "ВЕЗУ — груз", body: "Новая заявка в вашем городе" }),
  new_offer: (p) => ({ title: "ВЕЗУ — груз", body: p.price ? `Водитель откликнулся: ${p.price}. Откройте и выберите` : "Водитель откликнулся. Откройте и выберите" }),
  taken: () => ({ title: "ВЕЗУ — груз", body: "Ваша заявка принята. Водитель едет" }),
  agreed: () => ({ title: "ВЕЗУ — груз", body: "Клиент согласился" }),
  declined: (p) => ({ title: "ВЕЗУ — груз", body: p.request_status === "taken" || p.request_status === "cancelled" ? "Заявку уже закрыли" : "Клиент отказался" }),
  cancelled: (p) => ({ title: "ВЕЗУ — груз", body: p.by === "client" ? (p.reason ? `Клиент отменил: ${p.reason}` : "Клиент отменил заявку") : (p.reason ? `Заявку отменили: ${p.reason}` : "Заявку отменили") }),
  delivered: () => ({ title: "ВЕЗУ — груз", body: "Водитель отметил доставку — подтвердите" }),
  confirm_remind: () => ({ title: "ВЕЗУ — груз", body: "Напоминаем: подтвердите доставку. Если не подтвердите, заявка закроется автоматически" }),
  done: (p) => ({ title: "ВЕЗУ — груз", body: p.auto ? "Заявка закрыта автоматически: заказчик не подтвердил за 60 минут" : "Клиент подтвердил: заявка выполнена" }),
  feed_open: (p) => ({ title: "ВЕЗУ — груз", body: Number(p.n) > 1 ? `Лента снова открыта: ${p.n} заявок в вашем городе` : "Лента снова открыта: есть заявка в вашем городе" }),
  expired: () => ({ title: "ВЕЗУ — груз", body: "Водитель не отметил доставку за 12 часов, заявка закрыта. Если груз не доставлен — создайте заявку заново / напишите в поддержку" }),
  reopened: (p) => ({ title: "ВЕЗУ — груз", body: p.reason ? `Водитель отменил: ${p.reason}. Заявка снова открыта` : "Водитель отменил, заявка снова открыта" }),
  mod_approved: () => ({ title: "ВЕЗУ — груз", body: "Ваш профиль одобрен. Можно брать заявки" }),
  mod_rejected: (p) => ({ title: "ВЕЗУ — груз", body: p.reason ? `Нужно исправить профиль: ${p.reason}` : "Нужно исправить данные профиля" }),
  support_reply: (p) => ({ title: "Ответ поддержки · ВЕЗУ — груз", body: String(p.body || "Новое сообщение от поддержки").slice(0, 140) }),
  profile_ok: () => ({ title: "ВЕЗУ — груз", body: "Изменения в профиле одобрены" }),
  profile_no: (p) => ({ title: "ВЕЗУ — груз", body: p.comment ? `Изменения в профиле отклонены: ${p.comment}` : "Изменения в профиле отклонены" }),
  pay_remind: (p) => {
    const d = Number(p.days);
    return { title: "ВЕЗУ — груз", body: d < 0 ? "Сервис отключён, оплатите, чтобы брать заявки" : d === 0 ? "Сегодня последний день оплаты сервиса. Продлите, чтобы брать заявки" : `Оплата сервиса заканчивается через ${d} дн. Продлите, чтобы брать заявки` };
  },
  fix_request: (p) => ({ title: "ВЕЗУ — груз", body: p.reason ? `Админ просит исправить профиль: ${p.reason}` : "Админ просит исправить профиль" }),
};

function fmtPrice(n: unknown) {
  if (n == null || n === "") return "";
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " ₸";
}


// ---------- Telegram: новая заявка водителям, которые сами включили «Получать заявки в Telegram» ----------
let TGTOK = "", tgAt = 0;
async function tgToken(client: ReturnType<typeof db>) {
  if (!TGTOK || Date.now() - tgAt > 300_000) {
    const { data, error } = await client.rpc("vz_tg_secrets");
    if (error) throw new Error("tg_secrets");
    TGTOK = String((data as Record<string, string> | null)?.vz_tg_bot_token || ""); tgAt = Date.now();
  }
  return TGTOK;
}
const escH = (s: unknown) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
function tonText(kg: unknown) {
  const n = Number(kg) || 0;
  if (!n) return "";
  return n < 1000 ? `до ${n} кг` : `до ${String(n / 1000).replace(".", ",")} т`;
}
export function tgRequestText(r: Record<string, unknown>) {
  const lines = ["🚚 <b>Новая заявка · ВЕЗУ — груз</b>"];
  if (r.city) lines.push("🏙 " + escH(r.city));
  const t = tonText(r.tonnage_kg); if (t) lines.push("⚖️ " + t);
  if (r.cargo) lines.push("📦 " + escH(r.cargo));
  const route = [r.from_addr, r.to_addr].filter(Boolean).map((x) => escH(String(x).slice(0, 80))).join(" → ");
  if (route) lines.push("📍 " + route);
  if (r.route_km != null && r.route_km !== "") lines.push("🛣 ≈ " + Math.round(Number(r.route_km)) + " км");
  if (r.calc_price != null && r.calc_price !== "") lines.push("📊 Ориентир по калькулятору: ≈ " + fmtPrice(r.calc_price));
  lines.push("💰 " + (r.price_tenge != null && r.price_tenge !== "" ? "Цена клиента: " + fmtPrice(r.price_tenge) : "Цена договорная"));
  lines.push("", "Телефон клиента откроется, когда клиент выберет вас. Откликнуться — в приложении:");
  return lines.join("\n");
}
export function tgRequestPayload(chat: number | string, r: Record<string, unknown>) {
  return {
    chat_id: chat,
    parse_mode: "HTML",
    text: tgRequestText(r),
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [
      [{ text: "Открыть заявку", url: SITE + "?req=" + encodeURIComponent(String(r.id || "")) + "&role=driver" }],
      [{ text: "🔕 Не присылать в Telegram", callback_data: "vgtg:off" }],
    ] },
  };
}
// «Ориентир по калькулятору» (calc_price) для заявки: читаем из vg_requests сервисным ключом, в RPC тарджетов его нет.
async function addCalc(client: ReturnType<typeof db>, reqs: Record<string, unknown>[]) {
  const ids = reqs.map((r) => String(r.id || "")).filter(Boolean);
  if (!ids.length) return;
  try {
    const { data } = await client.from("vg_requests").select("id,calc_price").in("id", ids);
    const m = new Map((data || []).map((x: { id: string; calc_price: number | null }) => [String(x.id), x.calc_price]));
    for (const r of reqs) { const v = m.get(String(r.id)); if (v != null) r.calc_price = v; }
  } catch (_) { /* без ориентира сообщение всё равно уйдёт */ }
}
async function tgForJob(client: ReturnType<typeof db>, jobId: string) {
  const { data, error } = await client.rpc("vg_internal_tg_targets", { p_job_id: jobId });
  if (error) { console.error("tg_targets", error.message); return { n: 0, sent: 0 }; }
  const d = (data || {}) as { mode?: string; request?: Record<string, unknown>; requests?: Record<string, unknown>[]; chats?: Array<{ driver_id: string; chat_id: number }> };
  const chats = Array.isArray(d.chats) ? d.chats : [];
  const reqs: Record<string, unknown>[] = d.mode === "catchup"
    ? (Array.isArray(d.requests) ? d.requests : [])
    : (d.request ? [d.request] : []);
  if (!chats.length || !reqs.length) return { n: 0, sent: 0 };
  await addCalc(client, reqs);
  const tok = await tgToken(client);
  if (!tok) return { n: chats.length * reqs.length, sent: 0 };
  let sent = 0;
  let n = 0;
  for (const req of reqs) {
    for (const c of chats) {
      n++;
      let res: Record<string, unknown> = {};
      try {
        const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(tgRequestPayload(c.chat_id, req)),
        });
        res = await r.json().catch(() => ({ ok: false, error_code: r.status }));
      } catch (_) { res = { ok: false, error_code: 0 }; }
      const okSend = !!res.ok;
      if (okSend) sent++;
      const code = Number(res.error_code || 0);
      // 403 — водитель заблокировал бота; 400 chat not found — чата нет. Отвязываем, чтобы не слать снова.
      const unbind = !okSend && (code === 403 || (code === 400 && /chat not found|user not found/i.test(String(res.description || ""))));
      await client.rpc("vg_internal_tg_result", { p_driver: c.driver_id, p_request: String(req.id), p_result: okSend ? "ok" : ("err " + code), p_unbind: unbind });
      if (!okSend) console.log("tg_send_fail", code);
    }
  }
  return { n, sent };
}

// ---------- Telegram клиенту: ответ водителя / принятие / доставка / отмена водителем ----------
const CLIENT_KINDS = new Set(["new_offer", "taken", "delivered", "reopened", "confirm_remind", "expired"]);
export function tgClientText(t: Record<string, unknown>) {
  const kind = String(t.kind || "");
  const r = (t.request || {}) as Record<string, unknown>;
  const d = (t.driver || null) as Record<string, unknown> | null;
  const price = t.price != null && t.price !== "" ? fmtPrice(t.price) : "";
  const head: Record<string, string> = {
    new_offer: "💬 <b>Водитель откликнулся на вашу заявку</b>",
    taken: "✅ <b>Водитель принял вашу заявку и едет</b>",
    delivered: "📦 <b>Водитель отметил доставку — подтвердите</b>",
    confirm_remind: "⏰ <b>Напоминаем: подтвердите доставку</b>",
    expired: "⚠️ <b>Водитель не отметил доставку за 12 часов, заявка закрыта</b>",
    reopened: "⚠️ <b>Водитель отменил. Заявка снова открыта</b>",
  };
  const lines = [head[kind] || "ВЕЗУ — груз"];
  if (d) {
    const car = [d.plate ? "машина " + escH(d.plate) : "", tonText(d.tonnage_kg)].filter(Boolean).join(", ");
    if (car) lines.push("🚚 " + car);
    if (d.phone) lines.push("📞 " + escH(d.phone));
  }
  if (price) lines.push("💰 " + (kind === "new_offer" ? "Предлагает: " : "Цена: ") + price);
  if (kind === "reopened" && r.cancel_reason) lines.push("Причина: " + escH(String(r.cancel_reason).slice(0, 120)));
  if (kind === "expired") lines.push("Если груз не доставлен — создайте заявку заново или напишите в поддержку.");
  const sum = [tonText(r.tonnage_kg), r.cargo ? escH(r.cargo) : "", r.city ? escH(r.city) : ""].filter(Boolean).join(" · ");
  if (sum) lines.push("", "Ваша заявка: " + sum);
  const route = [r.from_addr, r.to_addr].filter(Boolean).map((x) => escH(String(x).slice(0, 80))).join(" → ");
  if (route) lines.push("📍 " + route);
  if (r.price_tenge != null && r.price_tenge !== "" && kind === "new_offer") lines.push("Ваша цена была: " + fmtPrice(r.price_tenge));
  return lines.join("\n");
}
export function tgClientPayload(chat: number | string, t: Record<string, unknown>) {
  const kind = String(t.kind || "");
  const label = kind === "new_offer" ? "Открыть и выбрать" : (kind === "delivered" || kind === "confirm_remind") ? "Открыть и подтвердить" : "Открыть заявку";
  return {
    chat_id: chat,
    parse_mode: "HTML",
    text: tgClientText(t),
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [
      [{ text: label, url: SITE + "?role=client&creq=" + encodeURIComponent(String(((t.request || {}) as Record<string, unknown>).id || "")) }],
      [{ text: "🔕 Не присылать ответы", callback_data: "vgtgc:off" }],
    ] },
  };
}
async function tgClientForJob(client: ReturnType<typeof db>, jobId: string) {
  const { data, error } = await client.rpc("vg_internal_tgc_target", { p_job_id: jobId });
  if (error) { console.error("tgc_target", error.message); return 0; }
  const t = data as Record<string, unknown> | null;
  if (!t || t.chat_id == null) return 0;
  const tok = await tgToken(client);
  if (!tok) return 0;
  let res: Record<string, unknown> = {};
  try {
    const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(tgClientPayload(t.chat_id as number, t)),
    });
    res = await r.json().catch(() => ({ ok: false, error_code: r.status }));
  } catch (_) { res = { ok: false, error_code: 0 }; }
  const okSend = !!res.ok;
  const code = Number(res.error_code || 0);
  const unbind = !okSend && (code === 403 || (code === 400 && /chat not found|user not found/i.test(String(res.description || ""))));
  await client.rpc("vg_internal_tgc_result", { p_send_id: t.send_id, p_result: okSend ? "ok" : ("err " + code), p_unbind: unbind });
  if (!okSend) console.log("tgc_send_fail", code);
  return 1;
}

// ---------- Telegram: ответ поддержки, решение по профилю, запрос «исправить» ----------
const SUP_KINDS = new Set(["support_reply", "profile_ok", "profile_no", "fix_request", "pay_remind"]);
async function tgSupportForJob(client: ReturnType<typeof db>, jobId: string, kind: string) {
  const { data, error } = await client.rpc(kind === "pay_remind" ? "vg_internal_pay_tg_target" : "vg_internal_support_tg_target", { p_job_id: jobId });
  if (error) { console.error("tgs_target", error.message); return { n: 0, sent: 0 }; }
  const t = (data || {}) as { chats?: number[]; text?: string };
  const chats = Array.isArray(t.chats) ? t.chats : [];
  if (!chats.length || !t.text) return { n: 0, sent: 0 };
  const tok = await tgToken(client);
  if (!tok) return { n: chats.length, sent: 0 };
  const label = kind === "support_reply" ? "Открыть чат поддержки" : kind === "pay_remind" ? "Оплатить сервис" : "Открыть профиль";
  const url = SITE + (kind === "support_reply" ? "?support=1" : kind === "pay_remind" ? "?pay=1&role=driver" : "?profile=1&role=driver");
  let sent = 0;
  for (const chat of chats) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chat, parse_mode: "HTML", text: t.text, disable_web_page_preview: true,
          reply_markup: { inline_keyboard: [[{ text: label, url }]] } }),
      });
      const j = await r.json().catch(() => ({ ok: false }));
      if (j.ok) sent++; else console.log("tgs_send_fail", j.error_code || 0);
    } catch (_) { console.log("tgs_send_fail", 0); }
  }
  return { n: chats.length, sent };
}

async function sendOne(sub: Sub, payload: Record<string, unknown>) {
  if (!sub.endpoint || /example\.invalid|^test:\/\//i.test(sub.endpoint)) {
    return { ok: true, test: true, status: 201 };
  }
  try {
    const res = await webpush.sendNotification(copy(sub), JSON.stringify(payload), { TTL: 3600, urgency: "high" });
    return { ok: true, status: res.statusCode };
  } catch (e: unknown) {
    const err = e as { statusCode?: number; message?: string };
    return { ok: false, status: err.statusCode || 0, error: err.statusCode === 410 || err.statusCode === 404 ? "gone" : "send_failed" };
  }
}

Deno.serve(async (req) => {
  const h = cors(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (req.method !== "POST") return json({ error: "method" }, 405, h);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400, h); }

  const client = db();
  let priv: string, hook: string;
  try {
    const s = await secrets(client);
    priv = s.priv; hook = s.hook;
  } catch (e) {
    console.error("secrets", e);
    return json({ error: "server" }, 500, h);
  }
  setup(priv);

  const headerHook = req.headers.get("x-vg-hook") || "";
  const hookOk = !!(hook && headerHook && headerHook === hook);
  const testSend = !!body.test_send;
  const drain = !!body.drain || hookOk;

  if (testSend) {
    const ep = String(body.endpoint || "https://example.invalid/vg-test");
    const dummy = /example\.invalid|^test:\/\//i.test(ep);
    if (!dummy && !hookOk) return json({ error: "forbidden" }, 403, h);
    const sub = {
      endpoint: ep,
      p256dh: String(body.p256dh || PUBLIC),
      auth: String(body.auth || "dGVzdGF1dGg"),
    };
    const payload = {
      title: String(body.title || "ВЕЗУ — груз"),
      body: String(body.body || "Тестовое уведомление"),
      url: SITE,
      kind: "test",
    };
    // For dummy keys on example.invalid, only check that VAPID setup works.
    if (/example\.invalid|^test:\/\//i.test(sub.endpoint)) {
      try {
        setup(priv);
        return json({ ok: true, test: true, signed: true, event: "test", recipients: 1, sent: 1, failed: 0 }, 200, h);
      } catch (e) {
        console.error("sign", e);
        return json({ ok: false, error: "sign" }, 500, h);
      }
    }
    const r = await sendOne(sub, payload);
    return json({ ok: r.ok, test: true, signed: true, event: "test", recipients: 1, sent: r.ok ? 1 : 0, failed: r.ok ? 0 : 1, status: r.status }, r.ok ? 200 : 502, h);
  }

  if (body.tg_preview && hookOk) {
    const r = (body.request || {}) as Record<string, unknown>;
    return json({ ok: true, payload: tgRequestPayload(Number(body.chat_id || 0), r) }, 200, h);
  }

  if (!drain && !hookOk) return json({ error: "forbidden" }, 403, h);

  const { data: jobs, error: je } = await client.rpc("vg_internal_claim_jobs", { p_limit: 20 });
  if (je) { console.error("jobs", je); return json({ error: "db" }, 500, h); }
  const list = Array.isArray(jobs) ? jobs : [];
  let sent = 0, failed = 0, recipients = 0;
  const details: unknown[] = [];

  for (const job of list as Array<Record<string, unknown>>) {
    const id = String(job.id);
    const kind = String(job.kind || "");
    const payloadIn = (job.payload || {}) as Record<string, unknown>;
    const reqRow = (job.request || {}) as Record<string, unknown>;
    const { data: subs, error: se } = await client.rpc(SUP_KINDS.has(kind) ? "vg_internal_subs_for_support" : "vg_internal_subs_for_job", { p_job_id: id });
    if (se) { console.error("subs", se); await client.rpc("vg_internal_mark_job", { p_id: id, p_result: { error: "subs" } }); continue; }
    const arr: Sub[] = Array.isArray(subs) ? subs : [];
    recipients += arr.length;
    const msgFn = TITLES[kind] || TITLES.new_request;
    const msg = msgFn({ ...payloadIn, price: fmtPrice(payloadIn.price_tenge ?? reqRow.agreed_price), request_status: payloadIn.request_status, auto: payloadIn.auto, n: payloadIn.n, days: payloadIn.days });
    const url = SUP_KINDS.has(kind) ? SITE + (kind === "support_reply" ? "?support=1" : kind === "pay_remind" ? "?pay=1&role=driver" : "?profile=1&role=driver")
      : (kind === "new_request" || kind === "feed_open") && job.request_id ? SITE + "?req=" + job.request_id + "&role=driver"
      : CLIENT_KINDS.has(kind) && job.request_id ? SITE + "?role=client&creq=" + job.request_id : SITE;
    const payload = { title: msg.title, body: msg.body, url, kind, request_id: job.request_id };
    const results = [];
    for (const sub of arr) {
      const r = await sendOne(sub, payload);
      results.push({ status: r.status, ok: r.ok, test: r.test || false });
      if (r.ok) sent++; else failed++;
    }
    let tgRes = { n: 0, sent: 0 };
    if (kind === "new_request" || kind === "feed_open") {
      try { tgRes = await tgForJob(client, id); } catch (e) { console.error("tg", (e as Error).message); }
    }
    if (SUP_KINDS.has(kind)) {
      try { tgRes = await tgSupportForJob(client, id, kind); } catch (e) { console.error("tgs", (e as Error).message); }
    }
    if (CLIENT_KINDS.has(kind)) {
      try { tgRes = { n: await tgClientForJob(client, id), sent: 0 }; } catch (e) { console.error("tgc", (e as Error).message); }
    }
    await client.rpc("vg_internal_mark_job", { p_id: id, p_result: { sent: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length, n: arr.length, tg_n: tgRes.n, tg_sent: tgRes.sent } });
    details.push({ id, kind, n: arr.length, tg: tgRes.n });
    console.log("push_job", kind, "n", arr.length);
  }

  return json({ ok: true, drained: list.length, recipients, sent, failed, jobs: details.map((d) => ({ kind: (d as { kind: string }).kind, n: (d as { n: number }).n, tg: (d as { tg: number }).tg })) }, 200, h);
});
