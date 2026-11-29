// ВЕЗУ Голос: Web Push. Приватный VAPID-ключ только из Vault, в ответ не попадает.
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
  new_request: () => ({ title: "ВЕЗУ Голос", body: "Новая заявка в вашем городе" }),
  new_offer: (p) => ({ title: "ВЕЗУ Голос", body: p.price ? `Водитель предлагает ${p.price}` : "Водитель предложил цену" }),
  taken: () => ({ title: "ВЕЗУ Голос", body: "Ваша заявка принята. Водитель едет" }),
  agreed: () => ({ title: "ВЕЗУ Голос", body: "Клиент согласился" }),
  declined: (p) => ({ title: "ВЕЗУ Голос", body: p.request_status === "taken" || p.request_status === "cancelled" ? "Заявку уже закрыли" : "Клиент отказался" }),
  cancelled: (p) => ({ title: "ВЕЗУ Голос", body: p.by === "client" ? (p.reason ? `Клиент отменил: ${p.reason}` : "Клиент отменил заявку") : (p.reason ? `Заявку отменили: ${p.reason}` : "Заявку отменили") }),
  delivered: () => ({ title: "ВЕЗУ Голос", body: "Водитель отметил доставку — подтвердите" }),
  done: () => ({ title: "ВЕЗУ Голос", body: "Клиент подтвердил: заявка выполнена" }),
  reopened: (p) => ({ title: "ВЕЗУ Голос", body: p.reason ? `Водитель отменил: ${p.reason}. Заявка снова открыта` : "Водитель отменил, заявка снова открыта" }),
  mod_approved: () => ({ title: "ВЕЗУ Голос", body: "Ваш профиль одобрен. Можно брать заявки" }),
  mod_rejected: (p) => ({ title: "ВЕЗУ Голос", body: p.reason ? `Нужно исправить профиль: ${p.reason}` : "Нужно исправить данные профиля" }),
};

function fmtPrice(n: unknown) {
  if (n == null || n === "") return "";
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " ₸";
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
      title: String(body.title || "ВЕЗУ Голос"),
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
    const { data: subs, error: se } = await client.rpc("vg_internal_subs_for_job", { p_job_id: id });
    if (se) { console.error("subs", se); await client.rpc("vg_internal_mark_job", { p_id: id, p_result: { error: "subs" } }); continue; }
    const arr: Sub[] = Array.isArray(subs) ? subs : [];
    recipients += arr.length;
    const msgFn = TITLES[kind] || TITLES.new_request;
    const msg = msgFn({ ...payloadIn, price: fmtPrice(payloadIn.price_tenge ?? reqRow.agreed_price), request_status: payloadIn.request_status });
    const payload = { title: msg.title, body: msg.body, url: SITE, kind, request_id: job.request_id };
    const results = [];
    for (const sub of arr) {
      const r = await sendOne(sub, payload);
      results.push({ status: r.status, ok: r.ok, test: r.test || false });
      if (r.ok) sent++; else failed++;
    }
    await client.rpc("vg_internal_mark_job", { p_id: id, p_result: { sent: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length, n: arr.length } });
    details.push({ id, kind, n: arr.length });
    console.log("push_job", kind, "n", arr.length);
  }

  return json({ ok: true, drained: list.length, recipients, sent, failed, jobs: details.map((d) => ({ kind: (d as { kind: string }).kind, n: (d as { n: number }).n })) }, 200, h);
});
