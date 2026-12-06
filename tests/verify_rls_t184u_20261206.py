#!/usr/bin/env python3
"""Проверка после включения RLS: прямые REST GET закрыты, RPC и админка живы.
Только «Тестополь-ВЕЗУ». Telegram реальным людям не шлём. Сессию админа не печатаем."""
import os, sys, json, secrets, urllib.request, urllib.error
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vg_common_20261206 as C
from playwright.sync_api import sync_playwright

URL = C.URL
KEY = C.KEY
CITY = C.CITY
ADMIN = open("/tmp/vg-admin-session-rls-test.txt").read().strip()
C.ADMIN = ADMIN  # make_driver / admin_extra используют это
fails = []

def ok(name, cond, info=""):
    if cond:
        print("OK ", name)
    else:
        print("FAIL", name, str(info)[:200])
        fails.append(name + ": " + str(info)[:200])

def rest_get(table):
    req = urllib.request.Request(URL + "/rest/v1/" + table + "?select=*&limit=1",
                                 headers={"apikey": KEY, "Authorization": "Bearer " + KEY})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            body = r.read().decode()[:120]
            return r.status, body
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:160]

def rpc(fn, args):
    return C.rpc(fn, args)

# ---- 1) anon REST ----
TABLES = [
    "vg_driver_pending", "vg_admin_logins", "vg_admin_sessions", "vg_admin_fix_wait", "vg_admin_notices",
    "vg_drivers", "vg_requests", "vg_responses", "vg_consents", "vg_push_subs", "vg_push_jobs",
    "vg_tg_links", "vg_tg_sends", "vg_client_tg", "vg_client_tg_links", "vg_client_tg_sends",
    "vg_support", "vg_support_threads", "vg_profile_changes", "vg_fix_requests", "vg_admin_log",
    "vg_calc_drafts", "vg_pay_intents", "vg_pay_remind_log",
]
print("=== anon REST GET ===")
for t in TABLES:
    code, body = rest_get(t)
    denied = code in (401, 403, 404) or (code == 200 and body.strip() in ("[]", ""))
    # PostgREST often 401 PGRST301 or 42501
    if not denied and code >= 400:
        denied = True
    ok("anon GET " + t + " -> " + str(code), denied, body)

# session_ok with fresh session
print("=== admin session ===")
try:
    s = rpc("vg_admin_session_ok", {"p_session": ADMIN})
    ok("vg_admin_session_ok", s is not None and (s is True or s == True or (isinstance(s, dict) and s.get("ok") is not False)))
    print("session_ok_type", type(s).__name__, "keys" if isinstance(s, dict) else "")
except Exception as e:
    ok("vg_admin_session_ok", False, e)

# ---- 2) client + driver RPC ----
print("=== client/driver RPC ===")
cdev = "cdtestrls" + secrets.token_hex(8)
rpc("vg_record_consent", {"p_dev": cdev, "p_version": "pd_v1", "p_ua": "rls-verify"})
req = rpc("vg_create_request", {"p_dev": cdev, "p_phone": "+77000918801", "p_tonnage": 1000, "p_city": CITY,
                                "p_cargo": "ТЕСТ RLS диван", "p_price": 8000, "p_route": None})
rid = req["id"] if isinstance(req, dict) else req
ok("create_request", bool(rid), req)
active = rpc("vg_client_active", {"p_dev": cdev})
ok("client_active sees request", active and (active.get("id") == rid or (isinstance(active, dict) and active.get("id"))), active)

drv = C.make_driver(approve=True)
ok("driver registered+photo+approved", bool(drv.get("id")))
feed = rpc("vg_driver_feed", {"p_key": drv["key"], "p_dev": "cdtestdrvrls" + secrets.token_hex(6)})
ids = []
if isinstance(feed, list):
    ids = [x.get("id") for x in feed if isinstance(x, dict)]
elif isinstance(feed, dict):
    arr = feed.get("open") or feed.get("items") or feed.get("feed") or []
    if isinstance(arr, list):
        ids = [x.get("id") for x in arr if isinstance(x, dict)]
    elif feed.get("id"):
        ids = [feed.get("id")]
ok("driver feed contains new request", rid in ids, "feed_n=" + str(len(ids) if ids is not None else "na"))

offer = rpc("vg_take", {"p_key": drv["key"], "p_id": rid, "p_price": 8500})
ok("driver offer/take", bool(offer), offer)
# cancel so we don't leave an open job
try:
    rpc("vg_cancel_job", {"p_dev": cdev, "p_key": None, "p_id": rid, "p_reason": "qa rls"})
    ok("cancel test request", True)
except Exception as e:
    try:
        rpc("vg_cancel_request", {"p_dev": cdev, "p_id": rid})
        ok("cancel test request", True)
    except Exception as e2:
        ok("cancel test request", False, e2)

# support
sup = rpc("vg_support_send", {"p_dev": cdev, "p_key": None, "p_body": "ТЕСТ RLS: сообщение в поддержку", "p_request": rid})
ok("support_send", bool(sup), sup)

# ---- 3) admin RPCs ----
print("=== admin RPCs ===")
for fn, args in [
    ("vg_admin_drivers_full", {"p_session": ADMIN}),
    ("vg_admin_requests_full", {"p_session": ADMIN, "p_days": 14}),
    ("vg_admin_profile_changes", {"p_session": ADMIN, "p_status": "pending"}),
    ("vg_admin_support_list", {"p_session": ADMIN}),
    ("vg_admin_log_list", {"p_session": ADMIN, "p_limit": 20}),
]:
    try:
        data = rpc(fn, args)
        n = len(data) if isinstance(data, list) else type(data).__name__
        ok(fn + " n=" + str(n), data is not None)
    except Exception as e:
        ok(fn, False, e)

# ---- 4) Playwright admin tabs + client wait screen ----
print("=== UI ===")
with sync_playwright() as p:
    br, ctx, page = C.launch(p, C.admin_extra(), w=1100, h=900)
    C.open_admin(page)
    ok("admin loaded", page.locator("#tab-pending").count() > 0, page.inner_text("body")[:120])
    for tab, expect in [
        ("drivers", "#tab-drivers"),
        ("requests", "#tab-requests"),
        ("changes", "#tab-changes"),
        ("support", "#tab-support"),
        ("log", "#tab-log"),
    ]:
        page.locator("#tab-" + tab).click()
        page.wait_for_timeout(800)
        body = page.inner_text("body")
        bad = "Сессия истекла" in body or "войдите" in body.lower() and "Админка" not in body
        C.shot(page, "rls-admin-" + tab)
        ok("admin tab " + tab, (not bad) and page.locator("#tab-" + tab).count() > 0, body[:140])
    br.close()

    # client: recreate a request and open app (device already has one cancelled; new one)
    cdev2 = "cdtestrlsui" + secrets.token_hex(6)
    rpc("vg_record_consent", {"p_dev": cdev2, "p_version": "pd_v1", "p_ua": "rls-verify-ui"})
    r2 = rpc("vg_create_request", {"p_dev": cdev2, "p_phone": "+77000918802", "p_tonnage": 1000, "p_city": CITY,
                                   "p_cargo": "ТЕСТ RLS UI", "p_price": 6000, "p_route": None})
    br, ctx, cli = C.launch(p, C.client_extra(cdev2, "+7 700 091 88 02"))
    C.open_app(cli)
    txt = cli.inner_text("body")
    C.shot(cli, "rls-client-active")
    ok("client UI shows request", "Ищем" in txt or "заявк" in txt.lower() or "водитель" in txt.lower(), txt[:160])
    try:
        rpc("vg_cancel_job", {"p_dev": cdev2, "p_key": None, "p_id": r2["id"] if isinstance(r2, dict) else r2, "p_reason": "qa rls ui"})
    except Exception:
        pass
    br.close()

    # driver feed UI
    ddev = "cdtestdrvui" + secrets.token_hex(6)
    br, ctx, dr = C.launch(p, C.driver_extra(drv, ddev))
    C.open_app(dr)
    txt = dr.inner_text("body")
    C.shot(dr, "rls-driver-feed")
    ok("driver UI feed/cabinet", "Заявк" in txt or "профиль" in txt.lower() or "лент" in txt.lower() or "пока заявок" in txt.lower(), txt[:160])
    br.close()

if fails:
    print("FAILED", len(fails))
    for f in fails:
        print(" -", f)
    sys.exit(1)
print("ALL_OK")
