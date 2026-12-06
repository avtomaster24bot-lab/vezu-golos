// ВЕЗУ: Telegram-бот @vezu_orders_bot — уведомления водителям и админу.
// 1) Вебхук Telegram (заголовок X-Telegram-Bot-Api-Secret-Token = vz_tg_webhook_secret):
//    /start <токен из кабинета> — привязать чат к визитке;
//    /start admin_<токен из админки> — привязать Telegram админа (30 мин);
//    /start vgsub_<токен> — водитель ВЕЗУ — груз включает заявки в Telegram (30 мин);
//    /start vgc_<токен> — клиент ВЕЗУ — груз получает ответы водителей (привязка к устройству);
//    callback: vgtgc:off / vgtgc:on — ответы водителей клиенту.
//    /stop — отключить водителя или админа (если чат совпал), и заявки ВЕЗУ — груз.
//    callback: vgtg:off / vgtg:on — выключить/включить заявки ВЕЗУ — груз в этом чате.
//    callback: admin:ok:<card> / admin:no:<card> — только из чата админа.
//    ВЕЗУ — груз: reply админа на уведомление поддержки → ответ пользователю; vgpc:ok/no:<id> — изменение профиля;
//    уведомления { type: "vg_support", msg }, { type: "vg_profile_change", change }, { type: "vg_undelivered", request } и { type: "vg_new_request", request, drivers, tg } — админу.
// 2) Уведомление (заголовок x-vz-notify = vz_tg_notify_secret):
//    { order, tier } — заказы водителям;
//    { type: "admin_verify", card } — новая заявка админу;
//    { type: "driver_verify", card, decide, note? } — решение водителю.
// Секреты — в Supabase Vault, public.vz_tg_secrets() (только service_role).
import { createClient } from "npm:@supabase/supabase-js@2";

// Платформа переехала: avtomaster24bot-lab.github.io/dogruz → /vezu/ (03.11.2026). Старый VZ_SITE, если задан, не используем.
const SITE = "https://avtomaster24bot-lab.github.io/vezu/";
const GOLOS = "https://avtomaster24bot-lab.github.io/vezu-golos/";
const CARGO: Record<string, string> = { move: "Переезд / мебель", appliance: "Бытовая техника", build: "Стройматериалы", trash: "Вывоз мусора", other: "Другое" };
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

let S: Record<string, string> | null = null, sAt = 0;
async function secrets() {
  if (!S || Date.now() - sAt > 300_000) {
    const { data, error } = await db.rpc("vz_tg_secrets");
    if (error) throw new Error("secrets");
    S = (data ?? {}) as Record<string, string>; sAt = Date.now();
  }
  return S;
}
function eq(a: string, b: string) {   // сравнение без утечки по времени
  if (!a || !b || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function tg(method: string, payload: unknown) {
  const tok = (await secrets()).vz_tg_bot_token;
  if (!tok) return { ok: false, description: "no token" };
  const r = await fetch(`https://api.telegram.org/bot${tok}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({ ok: false, description: "bad_json" }));
  if (!j || !j.ok) console.log("tg_fail", method, j && j.error_code || 0, String((j && j.description) || "").slice(0, 80));
  return j;
}
const esc = (s: string) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
const ok = (b: unknown = { ok: true }) => new Response(JSON.stringify(b), { headers: { "Content-Type": "application/json" } });

function briefWhat(j: Record<string, unknown>) {
  const raw = String(j.what ?? "").replace(/\s+/g, " ").trim();
  const words = raw.split(" ").filter(Boolean).slice(0, 6).join(" ");
  return words.length > 42 ? words.slice(0, 42).replace(/\s+\S*$/, "") : words;
}
function briefLine(j: Record<string, unknown>) {
  const what = briefWhat(j);
  const price = typeof j.price === "number" ? Number(j.price).toLocaleString("ru-RU") + " ₸" : "цена договорная";
  return "Новый заказ. " + (what ? what + ". " : "") + price;
}
function orderText(j: Record<string, unknown>) {
  const lines = [j.scope === "picked" ? "🚚 <b>Заказ лично вам</b>" : "🚚 <b>Новый заказ в ленте ВЕЗУ</b>"];
  lines.push(briefLine(j));
  if (j.cargo && CARGO[j.cargo as string]) lines.push("📦 " + CARGO[j.cargo as string]);
  if (j.city) lines.push("🏙 " + esc(String(j.city)));
  const route = [j.from, j.to].filter(Boolean).map((x) => esc(String(x))).join(" → ");
  if (route) lines.push("📍 " + route);
  let when = String(j.when ?? "");
  if (j.when_at) when = new Date(String(j.when_at)).toLocaleString("ru-RU", { timeZone: "Asia/Almaty", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  if (when) lines.push("🕒 " + esc(when));
  if (typeof j.km === "number") lines.push("🛣 ≈ " + j.km + " км");
  if (typeof j.price === "number") lines.push("💰 Цена клиента: " + j.price.toLocaleString("ru-RU") + " ₸");
  lines.push("", "Телефон клиента увидит только водитель, которого клиент выберет. Откликнуться — в ленте:");
  return lines.join("\n");
}

function chosenText(j: Record<string, unknown>) {
  const lines = ["✅ <b>Вас выбрали на заказ</b>"];
  if (j.what) lines.push("📦 " + esc(String(j.what)));
  else if (j.cargo && CARGO[j.cargo as string]) lines.push("📦 " + CARGO[j.cargo as string]);
  if (j.city) lines.push("🏙 " + esc(String(j.city)));
  const route = [j.from, j.to].filter(Boolean).map((x) => esc(String(x))).join(" → ");
  if (route) lines.push("📍 " + route);
  if (typeof j.price === "number") lines.push("💰 Цена: " + Number(j.price).toLocaleString("ru-RU") + " ₸");
  lines.push("", "Телефон клиента — в ленте ВЕЗУ, в карточке этого заказа.");
  return lines.join("\n");
}

async function notify(order: string, tier: string) {
  const rpc = tier === "chosen" ? "vz_tg_chosen" : "vz_tg_job";
  const args = tier === "chosen" ? { p_order: order } : { p_order: order, p_tier: tier };
  const { data, error } = await db.rpc(rpc, args);
  if (error || !data) return { sent: 0 };
  const j = data as Record<string, unknown>, chats = (j.chats as number[]) ?? [];
  const text = tier === "chosen" ? chosenText(j) : orderText(j);
  let sent = 0;
  for (const chat of chats) {
    const r = await tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [[{ text: "Открыть ленту заказов", url: SITE + "app.html#feed" }]] } });
    if (r.ok) sent++;
    else if (r.error_code === 403) await db.rpc("vz_tg_unbind_chat", { p_chat: chat });   // водитель заблокировал бота — забываем chat_id
    await new Promise((res) => setTimeout(res, 40));
  }
  return { sent };
}

async function notifyAdmin(card: string) {
  const { data: chat } = await db.rpc("vz_tg_admin_chat");
  if (!chat) { console.log("admin telegram not linked, skip notify"); return { sent: 0, skipped: "not_linked" }; }
  const { data: c } = await db.from("vz_cards").select("id, slug, phone, city, veh, data").eq("id", card).maybeSingle();
  if (!c) return { sent: 0, skipped: "no_card" };
  const { data: v } = await db.from("vz_verify_req").select("plate, created_at").eq("card_id", card).maybeSingle();
  const d = (c.data ?? {}) as Record<string, unknown>;
  const name = String(d.n ?? "Водитель");
  const car = [d.c, d.w, c.veh].filter(Boolean).map(String);
  const lines = [
    "🪪 <b>Визитка на проверке</b>",
    "👤 " + esc(name),
    "📞 +" + esc(String(c.phone ?? "")),
  ];
  if (c.city) lines.push("🏙 " + esc(String(c.city)));
  if (car.length) lines.push("🚚 " + esc(car.filter((x, i, a) => a.indexOf(x) === i).join(" · ")));
  if (v && v.plate) lines.push("🔢 Госномер: " + esc(String(v.plate)));
  const url = c.slug ? SITE + c.slug : SITE + "admin.html";
  lines.push("", "Открыть визитку: " + url, "Список заявок: " + SITE + "admin.html");
  const r = await tg("sendMessage", {
    chat_id: chat,
    text: lines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "✅ Одобрить", callback_data: "admin:ok:" + card },
          { text: "❌ Отклонить", callback_data: "admin:no:" + card },
        ],
        [{ text: "Открыть админку", url: SITE + "admin.html" }],
      ],
    },
  });
  if (!r.ok) { console.log("admin notify failed", r.error_code || r.description || "unknown"); return { sent: 0 }; }
  return { sent: 1 };
}

async function notifyDriver(card: string, decide: string, note?: string) {
  const { data: t } = await db.from("vz_tg").select("chat_id, enabled").eq("card_id", card).maybeSingle();
  if (!t || !t.enabled || !t.chat_id) { console.log("driver telegram not linked, skip notify"); return { sent: 0, skipped: "not_linked" }; }
  const okDecide = decide === "ok";
  const text = okDecide
    ? "✅ <b>Ваша визитка одобрена</b>\nЗначок «Одобрена» уже в приложении. Открыть визитку: " + SITE + "app.html#mycard"
    : "✏️ <b>Визитку нужно исправить</b>\n" + esc((note || "Проверьте данные и фото машины, затем отправьте ещё раз.").slice(0, 200)) + "\nОткрыть: " + SITE + "app.html#mycard";
  const r = await tg("sendMessage", {
    chat_id: t.chat_id,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: "Моя визитка", url: SITE + "app.html#mycard" }]] },
  });
  if (r.ok) return { sent: 1 };
  if (r.error_code === 403) await db.rpc("vz_tg_unbind_chat", { p_chat: t.chat_id });
  console.log("driver notify failed", r.error_code || r.description || "unknown");
  return { sent: 0 };
}

async function notifyGolosAdmin(driver: string) {
  const { data: chat } = await db.rpc("vz_tg_admin_chat");
  if (!chat) { console.log("admin telegram not linked, skip vg notify"); return { sent: 0, skipped: "not_linked" }; }
  const { data: d } = await db.from("vg_drivers").select("id, phone, plate, city, tonnage_kg, photo_path, mod_status, mod_reason").eq("id", driver).maybeSingle();
  if (!d) return { sent: 0, skipped: "no_driver" };
  const { data: pend } = await db.from("vg_driver_pending").select("phone, plate, city, tonnage_kg, photo_path").eq("driver_id", driver).maybeSingle();
  const phone = String((pend && pend.phone) || d.phone || "");
  const plate = String((pend && pend.plate) || d.plate || "");
  const city = String((pend && pend.city) || d.city || "");
  const tons = (pend && pend.tonnage_kg) || d.tonnage_kg;
  const lines = [
    "🪪 <b>ВЕЗУ — груз: карточка на проверке</b>",
    "📞 +" + esc(phone),
    "🔢 " + esc(plate || "без номера"),
    "🏙 " + esc(city) + (tons ? " · " + tons + " кг" : ""),
    pend ? "Это правки к уже одобренной карточке. Живые данные пока прежние." : "Новая карточка.",
    "",
    "Админка: " + GOLOS + "admin.html",
  ];
  const r = await tg("sendMessage", {
    chat_id: chat,
    text: lines.join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "✅ Одобрить", callback_data: "vg:ok:" + driver },
          { text: "❌ Отклонить", callback_data: "vg:no:" + driver },
        ],
        [{ text: "✏️ Исправить", callback_data: "vg:fix:" + driver }],
        [{ text: "Открыть админку", url: GOLOS + "admin.html" }],
      ],
    },
  });
  if (!r.ok) { console.log("vg admin notify failed", r.error_code || r.description || "unknown"); return { sent: 0 }; }
  return { sent: 1 };
}

// ---------- ВЕЗУ — груз: поддержка и заявки на изменение профиля (админу) ----------
const fmtPh = (p: unknown) => { const d = String(p ?? "").replace(/\D/g, ""); return d ? "+" + d : ""; };
async function notifyAdminSupport(msgId: string) {
  const { data: chat } = await db.rpc("vz_tg_admin_chat");
  if (!chat) { console.log("admin telegram not linked, skip support notify"); return { sent: 0, skipped: "not_linked" }; }
  const { data: m } = await db.from("vg_support").select("id, thread_id, body, request_id").eq("id", msgId).maybeSingle();
  if (!m) return { sent: 0, skipped: "no_msg" };
  const { data: t } = await db.from("vg_support_threads").select("id, role, driver_id, dev_hash").eq("id", m.thread_id).maybeSingle();
  if (!t) return { sent: 0, skipped: "no_thread" };
  let who = "👤 Клиент";
  if (t.driver_id) {
    const { data: d } = await db.from("vg_drivers").select("phone, plate, name, city").eq("id", t.driver_id).maybeSingle();
    if (d) who = "🚚 Водитель " + esc([d.name, fmtPh(d.phone), d.plate, d.city].filter(Boolean).join(" · "));
    else who = "🚚 Водитель";
  } else {
    const { data: q } = await db.from("vg_requests").select("phone, city").eq("dev_hash", t.dev_hash).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (q) who = "👤 Клиент " + esc([fmtPh(q.phone), q.city].filter(Boolean).join(" · "));
  }
  const lines = ["💬 <b>Поддержка · ВЕЗУ — груз</b>", who];
  if (m.request_id) {
    const { data: r } = await db.from("vg_requests").select("city, tonnage_kg, cargo, price_tenge, status").eq("id", m.request_id).maybeSingle();
    if (r) lines.push("📦 Заявка: " + esc([r.city, r.tonnage_kg ? r.tonnage_kg + " кг" : "", r.cargo, r.price_tenge ? r.price_tenge + " ₸" : "", r.status].filter(Boolean).join(" · ")) + " (" + String(m.request_id).slice(0, 8) + ")");
  }
  lines.push("", esc(String(m.body).slice(0, 1500)), "", "↩️ Ответьте (Reply) на это сообщение — ответ уйдёт пользователю в приложение и в Telegram.");
  const r = await tg("sendMessage", {
    chat_id: chat, text: lines.join("\n"), parse_mode: "HTML", disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: "Открыть в админке", url: GOLOS + "admin.html?tab=support&thread=" + t.id }]] },
  });
  if (!r.ok) { console.log("support notify failed", r.error_code || r.description || "unknown"); return { sent: 0 }; }
  const mid = r.result && r.result.message_id;
  if (mid) await db.from("vg_support").update({ tg_msg_id: mid }).eq("id", msgId);
  return { sent: 1 };
}

async function notifyAdminProfileChange(changeId: string) {
  const { data: chat } = await db.rpc("vz_tg_admin_chat");
  if (!chat) return { sent: 0, skipped: "not_linked" };
  const { data: c } = await db.from("vg_profile_changes").select("id, driver_id, fields, status").eq("id", changeId).maybeSingle();
  if (!c || c.status !== "pending") return { sent: 0, skipped: "not_pending" };
  const { data: d } = await db.from("vg_drivers").select("name, car, phone, plate, tonnage_kg, city, photo_path").eq("id", c.driver_id).maybeSingle();
  const f = (c.fields ?? {}) as Record<string, unknown>;
  const L: Record<string, string> = { name: "Имя", car: "Авто", phone: "Телефон", plate: "Госномер", tonnage_kg: "Тоннаж, кг", city: "Город", photo_path: "Фото" };
  const lines = ["✏️ <b>ВЕЗУ — груз: изменение профиля водителя</b>", "🚚 " + esc([fmtPh(d?.phone), d?.plate, d?.city].filter(Boolean).join(" · "))];
  for (const k of Object.keys(f)) {
    if (k === "photo_path") { lines.push("• Фото: новое"); continue; }
    const was = (d as Record<string, unknown> | null)?.[k];
    lines.push("• " + (L[k] ?? k) + ": " + esc(String(was ?? "—")) + " → <b>" + esc(String(f[k] ?? "")) + "</b>");
  }
  lines.push("", "Пока не одобрено, у водителя остаются прежние данные.");
  const r = await tg("sendMessage", {
    chat_id: chat, text: lines.join("\n"), parse_mode: "HTML", disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [
      [{ text: "✅ Одобрить", callback_data: "vgpc:ok:" + changeId }, { text: "❌ Отклонить", callback_data: "vgpc:no:" + changeId }],
      [{ text: "Открыть админку", url: GOLOS + "admin.html?tab=changes" }],
    ] },
  });
  if (!r.ok) { console.log("profile change notify failed", r.error_code || r.description || "unknown"); return { sent: 0 }; }
  return { sent: 1 };
}

async function notifyAdminUndelivered(requestId: string) {
  const { data: chat } = await db.rpc("vz_tg_admin_chat");
  if (!chat) { console.log("admin telegram not linked, skip undelivered notify"); return { sent: 0, skipped: "not_linked" }; }
  const { data: r } = await db.from("vg_requests").select("id, city, cargo, price_tenge, agreed_price, tonnage_kg, status, done_note, cancel_reason, taken_by, taken_at, expired_at").eq("id", requestId).maybeSingle();
  if (!r) return { sent: 0, skipped: "no_request" };
  if (r.city === "Тестополь-ВЕЗУ") return { sent: 0, skipped: "simulated", simulated: true };
  let drv = "";
  if (r.taken_by) {
    const { data: d } = await db.from("vg_drivers").select("phone, plate, name, city").eq("id", r.taken_by).maybeSingle();
    if (d) drv = [d.name, d.plate, d.phone ? "+" + String(d.phone) : "", d.city].filter(Boolean).join(" · ");
  }
  const price = r.agreed_price ?? r.price_tenge;
  const lines = [
    "⚠️ <b>ВЕЗУ — груз: водитель не отметил доставку за 12 часов</b>",
    "Заявка закрыта (не выполнена).",
    "🏙 " + esc(String(r.city || "")),
    "📦 " + esc([r.cargo, r.tonnage_kg ? r.tonnage_kg + " кг" : "", price != null ? price + " ₸" : ""].filter(Boolean).join(" · ")),
  ];
  if (drv) lines.push("🚚 " + esc(drv));
  lines.push("🆔 " + String(r.id).slice(0, 8), "", "Админка: " + GOLOS + "admin.html");
  const res = await tg("sendMessage", {
    chat_id: chat, text: lines.join("\n"), parse_mode: "HTML", disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: "Открыть админку", url: GOLOS + "admin.html" }]] },
  });
  if (!res.ok) { console.log("undelivered admin notify failed", res.error_code || res.description || "unknown"); return { sent: 0 }; }
  return { sent: 1 };
}

async function noDriversText(city: string, tons: number) {
  const { data: ds } = await db.from("vg_drivers").select("tonnage_kg").eq("city", city).eq("mod_status", "approved").not("photo_path", "is", null);
  const max = Math.max(0, ...((ds ?? []) as Array<{ tonnage_kg: number }>).map((d) => Number(d.tonnage_kg) || 0));
  if (max > 0 && max < tons) return "⚠️ В городе есть одобренные водители (" + (ds ?? []).length + "), но их грузоподъёмность максимум " + max + " кг, а заявка на " + tons + " кг — в ленте водителей она НЕ появится.";
  return "⚠️ В этом городе нет подходящих одобренных водителей — заявку пока никто не увидит.";
}

async function notifyAdminNewRequest(requestId: string, drivers: number, tgN: number) {
  const { data: chat } = await db.rpc("vz_tg_admin_chat");
  if (!chat) { console.log("admin telegram not linked, skip new request notify"); return { sent: 0, skipped: "not_linked" }; }
  const { data: r } = await db.from("vg_requests").select("id, city, cargo, price_tenge, calc_price, tonnage_kg, phone, status, from_addr, to_addr, route_km").eq("id", requestId).maybeSingle();
  if (!r) return { sent: 0, skipped: "no_request" };
  if (r.city === "Тестополь-ВЕЗУ") return { sent: 0, skipped: "simulated", simulated: true };
  const lines = [
    "🆕 <b>ВЕЗУ — груз: новая заявка</b>",
    "🏙 " + esc(String(r.city || "")),
    "📦 " + esc([r.cargo, r.tonnage_kg ? r.tonnage_kg + " кг" : "", r.price_tenge != null ? r.price_tenge + " ₸" : "цена договорная", r.calc_price ? "калькулятор ≈ " + r.calc_price + " ₸" : ""].filter(Boolean).join(" · ")),
  ];
  if (r.from_addr || r.to_addr) lines.push("🧭 " + esc([r.from_addr, r.to_addr].filter(Boolean).join(" → ") + (r.route_km ? " · " + r.route_km + " км" : "")));
  if (r.phone) lines.push("📞 " + esc(fmtPh(r.phone)));
  lines.push(drivers > 0
    ? "🚚 Подходящих водителей: " + drivers + (tgN > 0 ? " (в Telegram: " + tgN + ")" : " (в Telegram никто не подключён)")
    : await noDriversText(String(r.city || ""), Number(r.tonnage_kg || 0)));
  lines.push("🆔 " + String(r.id).slice(0, 8));
  const res = await tg("sendMessage", {
    chat_id: chat, text: lines.join("\n"), parse_mode: "HTML", disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[{ text: "Открыть админку", url: GOLOS + "admin.html?tab=requests" }]] },
  });
  if (!res.ok) { console.log("new request admin notify failed", res.error_code || res.description || "unknown"); return { sent: 0 }; }
  return { sent: 1 };
}

async function onCallback(q: Record<string, any>) {
  const id = String(q.id ?? "");
  const chat = q.message && q.message.chat ? q.message.chat.id : q.from && q.from.id;
  const data = String(q.data ?? "");
  const vg = data.match(/^vg:(ok|no|fix):([0-9a-f-]{36})$/);
  const m = data.match(/^admin:(ok|no):([0-9a-f-]{36})$/);
  const ack = (text: string) => tg("answerCallbackQuery", { callback_query_id: id, text, show_alert: true });
  const vgtgc = data.match(/^vgtgc:(on|off)$/);
  if (vgtgc) {
    const on = vgtgc[1] === "on";
    const { data: changed } = await db.rpc("vg_internal_tgc_toggle", { p_chat: Number(chat), p_on: on });
    if (!changed) { await ack("Этот Telegram не подключён к ВЕЗУ — груз. Включите в приложении на экране «Ищем машину»."); return; }
    await ack(on ? "Ответы водителей снова будут приходить сюда" : "Ответы водителей в Telegram отключены");
    await tg("sendMessage", {
      chat_id: chat,
      text: on ? "🔔 Ответы водителей ВЕЗУ — груз снова приходят в этот чат." : "🔕 Ответы водителей больше не приходят в Telegram. Включить снова — кнопкой ниже.",
      reply_markup: { inline_keyboard: [[on ? { text: "🔕 Отключить", callback_data: "vgtgc:off" } : { text: "🔔 Включить снова", callback_data: "vgtgc:on" }], [{ text: "Открыть ВЕЗУ — груз", url: GOLOS + "?role=client" }]] },
    });
    return;
  }
  const vgtg = data.match(/^vgtg:(on|off)$/);
  if (vgtg) {
    const on = vgtg[1] === "on";
    const { data: changed } = await db.rpc("vg_internal_tg_toggle", { p_chat: Number(chat), p_on: on });
    if (!changed) { await ack("Этот Telegram не подключён к ВЕЗУ — груз. Включите в приложении: Профиль → «Получать заявки в Telegram»."); return; }
    await ack(on ? "Заявки снова будут приходить сюда" : "Заявки в Telegram отключены");
    await tg("sendMessage", {
      chat_id: chat,
      text: on ? "🔔 Заявки ВЕЗУ — груз снова приходят в этот чат." : "🔕 Заявки ВЕЗУ — груз больше не приходят в Telegram. Включить снова — кнопкой ниже или в приложении.",
      reply_markup: { inline_keyboard: [[on ? { text: "🔕 Отключить", callback_data: "vgtg:off" } : { text: "🔔 Включить снова", callback_data: "vgtg:on" }], [{ text: "Открыть ВЕЗУ — груз", url: GOLOS + "?role=driver" }]] },
    });
    return;
  }
  const vgpc = data.match(/^vgpc:(ok|no):([0-9a-f-]{36})$/);
  if (vgpc) {
    const { data: adm } = await db.rpc("vz_tg_admin_chat");
    if (!adm || Number(chat) !== Number(adm)) { await ack("Нет прав — это только для админа ВЕЗУ"); return; }
    const okd = vgpc[1] === "ok";
    const { error } = await db.rpc("vg_internal_profile_change_decide", { p_id: vgpc[2], p_decide: vgpc[1], p_comment: okd ? null : "Данные не подтверждены. Проверьте и отправьте ещё раз." });
    if (error) { await ack(/already/.test(error.message) ? "Уже решено" : "Не удалось сохранить решение"); return; }
    await ack(okd ? "Изменения применены" : "Отклонено");
    if (q.message && q.message.chat && q.message.message_id) {
      await tg("editMessageReplyMarkup", { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [[{ text: okd ? "✅ Одобрено" : "❌ Отклонено", callback_data: "done" }]] } });
    }
    return;
  }
  if (vg) {
    const { data: admin } = await db.rpc("vz_tg_admin_chat");
    if (!admin || Number(chat) !== Number(admin)) { await ack("Нет прав — это только для админа ВЕЗУ"); return; }
    const decide = vg[1], driver = vg[2];
    if (decide === "fix") {
      const { data: armed } = await db.rpc("vg_admin_fix_arm", { p_chat: Number(chat), p_driver: driver });
      if (!armed) { await ack("Не удалось начать исправление"); return; }
      await ack("Напишите в этот чат, что исправить");
      await tg("sendMessage", { chat_id: chat, text: "Напишите, что исправить в карточке ВЕЗУ — груз. Следующее сообщение станет комментарием водителю." });
      return;
    }
    const { error } = await db.rpc("vg_internal_mod_decide", { p_driver: driver, p_decide: decide, p_reason: decide === "no" ? "Проверьте данные и фото машины, затем отправьте ещё раз." : null });
    if (error) { console.error("vg decide", error); await ack("Не удалось сохранить решение"); return; }
    await ack(decide === "ok" ? "Одобрено" : "Отклонено");
    if (q.message && q.message.chat && q.message.message_id) {
      await tg("editMessageReplyMarkup", { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [[{ text: decide === "ok" ? "✅ Одобрено" : "❌ Отклонено", callback_data: "done" }]] } });
    }
    return;
  }
  if (!m) { if (id) await ack("Неизвестная команда"); return; }
  const { data: admin } = await db.rpc("vz_tg_admin_chat");
  if (!admin || Number(chat) !== Number(admin)) { await ack("Нет прав — это только для админа ВЕЗУ"); return; }
  const decide = m[1], card = m[2];
  const note = decide === "no" ? "Проверьте данные и фото машины, затем отправьте ещё раз." : "";
  const upd = decide === "ok"
    ? { verified_at: new Date().toISOString(), verify_note: "" }
    : { verify_note: note };
  const { error } = await db.from("vz_cards").update(upd).eq("id", card);
  if (error) { console.error("decide", error); await ack("Не удалось сохранить решение"); return; }
  const { data: files } = await db.storage.from("vz_verify").list(card);
  if (files && files.length) await db.storage.from("vz_verify").remove(files.map((f: { name: string }) => card + "/" + f.name));
  await db.from("vz_verify_req").delete().eq("card_id", card);
  try { await notifyDriver(card, decide, note); } catch (e) { console.log("driver notify error"); }
  await ack(decide === "ok" ? "Одобрено" : "Отклонено");
  if (q.message && q.message.chat && q.message.message_id) {
    await tg("editMessageReplyMarkup", { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [[{ text: decide === "ok" ? "✅ Одобрено" : "❌ Отклонено", callback_data: "done" }]] } });
  }
}

async function onUpdate(u: Record<string, any>) {
  if (u.callback_query) { try { await onCallback(u.callback_query); } catch (_) { /* ignore */ } return; }
  const m = u.message; if (!m || !m.chat || m.chat.type !== "private") return;
  const chat = m.chat.id as number, text = String(m.text ?? "").trim();
  if (text && !text.startsWith("/") && m.reply_to_message && m.reply_to_message.message_id) {
    const { data: rep } = await db.rpc("vg_internal_support_reply_tg", { p_chat: chat, p_reply_to: m.reply_to_message.message_id, p_text: text });
    if (rep) return tg("sendMessage", { chat_id: chat, reply_to_message_id: m.message_id, text: "✅ Ответ отправлен пользователю: «" + text.slice(0, 80) + (text.length > 80 ? "…" : "") + "»" });
  }
  if (text && !text.startsWith("/")) {
    const { data: fixed } = await db.rpc("vg_admin_fix_apply", { p_chat: chat, p_reason: text });
    if (fixed) return tg("sendMessage", { chat_id: chat, text: "Комментарий отправлен водителю. Карточка ВЕЗУ — груз ждёт исправления." });
  }
  const vglogin = text.match(/^\/start\s+vglogin_([a-f0-9]{32})$/i);
  if (vglogin) {
    const { data } = await db.rpc("vg_admin_login_confirm", { p_nonce: vglogin[1].toLowerCase(), p_chat: chat });
    if (data) return tg("sendMessage", { chat_id: chat, text: "Вход в админку ВЕЗУ — груз подтверждён. Вернитесь на сайт — страница войдёт сама." });
    return tg("sendMessage", { chat_id: chat, text: "Ссылка входа устарела или нет прав. Откройте админку ВЕЗУ — груз ещё раз. Сначала нужно подключить Telegram админа." });
  }
  if (/^\/admin\b/i.test(text)) {
    try {
      const { data, error } = await db.rpc("vg_admin_login_from_command", { p_chat: chat });
      if (error || !data) return tg("sendMessage", { chat_id: chat, text: "Нет прав. Сначала подключите Telegram в админке ВЕЗУ — груз." });
      const url = String((data as { url?: string }).url || GOLOS + "admin.html");
      return tg("sendMessage", {
        chat_id: chat,
        text: "Админка ВЕЗУ — груз. Ссылка действует 15 минут.",
        reply_markup: { inline_keyboard: [[{ text: "Открыть админку", url }]] },
      });
    } catch (_) {
      return tg("sendMessage", { chat_id: chat, text: "Нет прав. Сначала подключите Telegram в админке ВЕЗУ — груз." });
    }
  }
  const vgc = text.match(/^\/start\s+vgc_([a-f0-9]{32})$/i);
  if (vgc) {
    const { data } = await db.rpc("vg_internal_tgc_bind", { p_token: vgc[1].toLowerCase(), p_chat: chat });
    if (!data) return tg("sendMessage", { chat_id: chat, text: "Ссылка устарела. Откройте ВЕЗУ — груз → «✈️ Получать ответы в Telegram» ещё раз (ссылка действует 30 минут).", reply_markup: { inline_keyboard: [[{ text: "Открыть ВЕЗУ — груз", url: GOLOS + "?role=client" }]] } });
    return tg("sendMessage", {
      chat_id: chat,
      text: "✅ Готово! Когда водитель откликнется, предложит цену или примет заявку — напишу сюда, даже если телефон заблокирован или приложение закрыто.\nЭто работает и для следующих заявок с этого телефона. Отключить — /stop или кнопкой.",
      reply_markup: { inline_keyboard: [[{ text: "Открыть ВЕЗУ — груз", url: GOLOS + "?role=client" }], [{ text: "🔕 Отключить", callback_data: "vgtgc:off" }]] },
    });
  }
  const vgsub = text.match(/^\/start\s+vgsub_([a-f0-9]{32})$/i);
  if (vgsub) {
    const { data } = await db.rpc("vg_internal_tg_bind", { p_token: vgsub[1].toLowerCase(), p_chat: chat });
    if (!data) return tg("sendMessage", { chat_id: chat, text: "Ссылка устарела. Откройте ВЕЗУ — груз → Профиль → «Получать заявки в Telegram» ещё раз (ссылка действует 30 минут).", reply_markup: { inline_keyboard: [[{ text: "Открыть ВЕЗУ — груз", url: GOLOS + "?role=driver" }]] } });
    const d = data as { city?: string; tonnage_kg?: number; plate?: string };
    const t = Number(d.tonnage_kg || 0);
    const tons = t ? (t < 1000 ? `до ${t} кг` : `до ${String(t / 1000).replace(".", ",")} т`) : "";
    return tg("sendMessage", {
      chat_id: chat,
      parse_mode: "HTML",
      text: `✅ Готово! Новые заявки ВЕЗУ — груз будут приходить сюда${d.city ? ` — город <b>${esc(d.city)}</b>` : ""}${tons ? `, ${tons}` : ""}.\nСвои заявки сюда не приходят. Отключить — /stop или кнопкой.`,
      reply_markup: { inline_keyboard: [[{ text: "Открыть ВЕЗУ — груз", url: GOLOS + "?role=driver" }], [{ text: "🔕 Отключить", callback_data: "vgtg:off" }]] },
    });
  }
  const adminStart = text.match(/^\/start\s+admin_([a-f0-9]{32})$/i);
  if (adminStart) {
    const { data } = await db.rpc("vz_tg_admin_bind", { p_token: adminStart[1].toLowerCase(), p_chat: chat });
    if (data) return tg("sendMessage", { chat_id: chat, text: "✅ Telegram админа ВЕЗУ подключён. Сюда будут приходить заявки на проверку визиток — можно одобрить или отклонить прямо в этом чате. Отключить — /stop" });
    return tg("sendMessage", { chat_id: chat, text: "Ссылка устарела. Откройте админку ВЕЗУ → «Подключить Telegram админа» ещё раз (действует 30 минут)." });
  }
  const start = text.match(/^\/start(?:\s+([a-f0-9]{32}))?$/i);
  if (start && start[1]) {
    const { data } = await db.rpc("vz_tg_bind", { p_token: start[1].toLowerCase(), p_chat: chat });
    if (data) return tg("sendMessage", { chat_id: chat, parse_mode: "HTML", text: `✅ Готово! Telegram подключён к визитке <b>${esc((data as any).name || "водителя")}</b>.\nНовые заказы из ленты ВЕЗУ будут приходить сюда. Города можно выбрать в кабинете. Отключить — /stop` });
    return tg("sendMessage", { chat_id: chat, text: "Ссылка устарела. Откройте кабинет ВЕЗУ → «Уведомления в Telegram» → «Подключить» ещё раз." });
  }
  if (/^\/stop\b/i.test(text)) {
    const { data: adm } = await db.rpc("vz_tg_admin_unbind", { p_chat: chat });
    const { data } = await db.rpc("vz_tg_unbind_chat", { p_chat: chat });
    let vgOff = false;
    try { const r = await db.rpc("vg_internal_tg_toggle", { p_chat: chat, p_on: false }); vgOff = !!r.data; } catch (_) { /* ignore */ }
    let vgcOff = false;
    try { const r = await db.rpc("vg_internal_tgc_toggle", { p_chat: chat, p_on: false }); vgcOff = !!r.data; } catch (_) { /* ignore */ }
    if (vgcOff && !vgOff && !adm && !data) return tg("sendMessage", { chat_id: chat, text: "🔕 Ответы водителей ВЕЗУ — груз больше не приходят в Telegram.", reply_markup: { inline_keyboard: [[{ text: "🔔 Включить снова", callback_data: "vgtgc:on" }]] } });
    if (vgOff && !adm && !data) return tg("sendMessage", { chat_id: chat, text: "🔕 Заявки ВЕЗУ — груз больше не приходят в Telegram. Включить снова — в приложении: Профиль → «Получать заявки в Telegram».", reply_markup: { inline_keyboard: [[{ text: "🔔 Включить снова", callback_data: "vgtg:on" }]] } });
    if (adm) return tg("sendMessage", { chat_id: chat, text: "Telegram админа отключён. Заявки больше не будут приходить в этот чат. Подключить снова можно в админке." });
    return tg("sendMessage", { chat_id: chat, text: data ? "Уведомления отключены, ваш Telegram отвязан от визитки." : "Этот Telegram не был подключён к визитке." });
  }
  return tg("sendMessage", { chat_id: chat, text: "Это бот уведомлений ВЕЗУ. Водитель подключает его в кабинете визитки: " + SITE + "app.html#settings. Админ — в админке. Отключить — /stop" });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  let s: Record<string, string>;
  try { s = await secrets(); } catch { return new Response("unavailable", { status: 503 }); }
  const hook = req.headers.get("x-telegram-bot-api-secret-token") ?? "", nt = req.headers.get("x-vz-notify") ?? "";
  const body = await req.json().catch(() => null);
  if (!body) return new Response("bad", { status: 400 });
  if (hook && eq(hook, s.vz_tg_webhook_secret ?? "")) { try { await onUpdate(body); } catch (_) { /* Telegram не должен повторять */ } return ok(); }
  if (nt && eq(nt, s.vz_tg_notify_secret ?? "")) {
    const typ = String(body.type ?? "");
    if (typ === "vg_admin_profile") {
      if (!/^[0-9a-f-]{36}$/.test(String(body.driver ?? ""))) return new Response("bad", { status: 400 });
      return ok(await notifyGolosAdmin(String(body.driver)));
    }
    if (typ === "vg_undelivered") {
      if (!/^[0-9a-f-]{36}$/.test(String(body.request ?? ""))) return new Response("bad", { status: 400 });
      return ok(await notifyAdminUndelivered(String(body.request)));
    }
    if (typ === "vg_new_request") {
      if (!/^[0-9a-f-]{36}$/.test(String(body.request ?? ""))) return new Response("bad", { status: 400 });
      return ok(await notifyAdminNewRequest(String(body.request), Number(body.drivers ?? 0) || 0, Number(body.tg ?? 0) || 0));
    }
    if (typ === "vg_support") {
      if (!/^[0-9a-f-]{36}$/.test(String(body.msg ?? ""))) return new Response("bad", { status: 400 });
      return ok(await notifyAdminSupport(String(body.msg)));
    }
    if (typ === "vg_profile_change") {
      if (!/^[0-9a-f-]{36}$/.test(String(body.change ?? ""))) return new Response("bad", { status: 400 });
      return ok(await notifyAdminProfileChange(String(body.change)));
    }
    if (typ === "admin_verify") {
      if (!/^[0-9a-f-]{36}$/.test(String(body.card ?? ""))) return new Response("bad", { status: 400 });
      return ok(await notifyAdmin(String(body.card)));
    }
    if (typ === "driver_verify") {
      if (!/^[0-9a-f-]{36}$/.test(String(body.card ?? "")) || !["ok", "no"].includes(String(body.decide ?? ""))) return new Response("bad", { status: 400 });
      return ok(await notifyDriver(String(body.card), String(body.decide), body.note ? String(body.note) : undefined));
    }
    if (!/^[0-9a-f-]{36}$/.test(String(body.order ?? "")) || !["pro", "all", "chosen"].includes(body.tier)) return new Response("bad", { status: 400 });
    return ok(await notify(body.order, body.tier));
  }
  return new Response("forbidden", { status: 403 });
});
