// ВЕЗУ Голос: загрузка фото машины в bucket vg_photos.
// Клиент не в Auth — пишет через эту функцию (проверка ключа водителя, запись service_role).
// POST { key, image: "data:image/jpeg;base64,...", mode?: "change" } → { photo: "<id>/car.jpg" }
// POST { mode: "admin", session, driver, image } — админ сам загружает/меняет фото водителя (сразу в карточку, с записью в журнал)
// POST { mode: "admin-delete", session, driver } — удалить все фото водителя из хранилища (перед окончательным удалением карточки)
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED = (Deno.env.get("VZ_ALLOWED_ORIGINS") ?? "https://avtomaster24bot-lab.github.io").split(",").map((s) => s.trim());
const MAX = 400 * 1024;

function cors(origin: string | null): Record<string, string> {
  const ok = !!(origin && (ALLOWED.includes(origin) || origin.startsWith("https://avtomaster24bot-lab.github.io") || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)));
  return {
    "Access-Control-Allow-Origin": ok ? origin! : ALLOWED[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    Vary: "Origin",
  };
}
const json = (b: unknown, status: number, h: Record<string, string>) =>
  new Response(JSON.stringify(b), { status, headers: { ...h, "Content-Type": "application/json" } });

async function sha256hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function b64bytes(b64: string) {
  const bin = atob(b64);
  const a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return a;
}

Deno.serve(async (req) => {
  const h = cors(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (req.method !== "POST") return json({ error: "method" }, 405, h);
  let body: { key?: string; image?: string; mode?: string; session?: string; driver?: string };
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400, h); }

  if (body.mode === "admin-delete") {
    const session = String(body.session ?? "");
    const driver = String(body.driver ?? "");
    if (session.length < 24 || session.length > 200) return json({ error: "no_session" }, 401, h);
    if (!/^[0-9a-f-]{36}$/i.test(driver)) return json({ error: "bad_driver" }, 400, h);
    const adb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const { data: okSess, error: se } = await adb.rpc("vg_admin_session_ok", { p_session: session });
    if (se || !okSess) return json({ error: "no_session" }, 401, h);
    const { data: files, error: le } = await adb.storage.from("vg_photos").list(driver, { limit: 100 });
    if (le) { console.error("list", le); return json({ error: "list" }, 500, h); }
    const paths = (files || []).filter((f: { name?: string }) => f.name && !f.name.endsWith("/")).map((f: { name: string }) => driver + "/" + f.name);
    // запасные имена, если каталог уже очищен, а объект в бакете остался
    ["car.jpg"].forEach((n) => { const p = driver + "/" + n; if (!paths.includes(p)) paths.push(p); });
    if (paths.length) {
      const { error: re } = await adb.storage.from("vg_photos").remove(paths);
      if (re) { console.error("remove", re); return json({ error: "remove" }, 500, h); }
    }
    return json({ ok: true, removed: paths.length }, 200, h);
  }

  if (body.mode === "admin") {
    const session = String(body.session ?? "");
    const driver = String(body.driver ?? "");
    if (session.length < 24 || session.length > 200) return json({ error: "no_session" }, 401, h);
    if (!/^[0-9a-f-]{36}$/i.test(driver)) return json({ error: "bad_driver" }, 400, h);
    const am = String(body.image ?? "").match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/]+=*)$/i);
    if (!am) return json({ error: "bad_image" }, 400, h);
    const abytes = b64bytes(am[2]);
    if (abytes.length < 800 || abytes.length > MAX) return json({ error: "bad_size" }, 400, h);
    const adb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const { data: okSess, error: se } = await adb.rpc("vg_admin_session_ok", { p_session: session });
    if (se || !okSess) return json({ error: "no_session" }, 401, h);
    const { data: d0, error: de } = await adb.from("vg_drivers").select("id").eq("id", driver).maybeSingle();
    if (de) return json({ error: "db" }, 500, h);
    if (!d0) return json({ error: "no_driver" }, 404, h);
    const apath = `${driver}/a-${Date.now()}.jpg`;
    const { error: aup } = await adb.storage.from("vg_photos").upload(apath, abytes, { contentType: "image/jpeg", upsert: true });
    if (aup) { console.error("upload", aup); return json({ error: "upload" }, 500, h); }
    const { error: au } = await adb.rpc("vg_admin_driver_update", { p_session: session, p_driver: driver, p_fields: { photo_path: apath } });
    if (au) { console.error("admin_update", au); return json({ error: "db" }, 500, h); }
    return json({ photo: apath, admin: true }, 200, h);
  }

  const key = String(body.key ?? "");
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(key)) return json({ error: "bad_key" }, 400, h);
  const m = String(body.image ?? "").match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/]+=*)$/i);
  if (!m) return json({ error: "bad_image" }, 400, h);
  const bytes = b64bytes(m[2]);
  if (bytes.length < 800 || bytes.length > MAX) return json({ error: "bad_size" }, 400, h);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: drv, error } = await db.from("vg_drivers").select("id, mod_status").eq("key_hash", await sha256hex(key)).maybeSingle();
  if (error) { console.error("select", error); return json({ error: "db" }, 500, h); }
  if (!drv) return json({ error: "no_driver" }, 404, h);

  // mode "change": фото для заявки на изменение профиля — только в хранилище, без старого pending
  // (путь <id>/c-<время>.jpg; к карточке привязывает vg_profile_change_submit, применяет админ)
  if (body.mode === "change") {
    if (drv.mod_status !== "approved") return json({ error: "not_approved" }, 403, h);
    const cpath = `${drv.id}/c-${Date.now()}.jpg`;
    const { error: cup } = await db.storage.from("vg_photos").upload(cpath, bytes, { contentType: "image/jpeg", upsert: true });
    if (cup) { console.error("upload", cup); return json({ error: "upload" }, 500, h); }
    return json({ photo: cpath, change: true }, 200, h);
  }

  const approved = drv.mod_status === "approved";
  const path = approved ? `${drv.id}/p-${Date.now()}.jpg` : `${drv.id}/car.jpg`;
  const { error: up } = await db.storage.from("vg_photos").upload(path, bytes, { contentType: "image/jpeg", upsert: true });
  if (up) { console.error("upload", up); return json({ error: "upload" }, 500, h); }
  const { error: upd } = await db.rpc("vg_set_pending_photo", { p_key: key, p_path: path });
  if (upd) { console.error("pending_photo", upd); return json({ error: "db" }, 500, h); }
  return json({ photo: path, pending: approved }, 200, h);
});
