#!/usr/bin/env python3
"""После RLS (t190u): клиент создаёт заявку в «Тестополе», лента водителя показывает её, всплывашка и голос срабатывают."""
import os, sys, secrets, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vg_common_20261206 as C
from playwright.sync_api import sync_playwright
C.ADMIN = open("/tmp/vgs.txt").read().strip()
drv = C.make_driver(approve=True)   # 3000 кг
print("driver", drv["plate"])
ddev = "cdtestfeedrls" + secrets.token_hex(6)
hook = """
window.__spoken=[]; try{var o=speechSynthesis.speak.bind(speechSynthesis); speechSynthesis.speak=function(u){window.__spoken.push(u.text); try{return o(u)}catch(e){}}}catch(e){}
"""
with sync_playwright() as p:
    br, ctx, dr = C.launch(p, C.driver_extra(drv, ddev) + hook)
    C.open_app(dr)
    dr.wait_for_timeout(2500)
    print("DRIVER_SCREEN", dr.inner_text("body")[:100].replace("\n"," / "))
    cdev = "cdtestclirls" + secrets.token_hex(6)
    C.rpc("vg_record_consent", {"p_dev": cdev, "p_version": "pd_v1", "p_ua": "rls-feed"})
    t0 = time.time()
    r = C.rpc("vg_create_request", {"p_dev": cdev, "p_phone": "+77000919911", "p_tonnage": 2000, "p_city": C.CITY, "p_cargo": "ТЕСТ лента RLS", "p_price": 9000, "p_route": None})
    rid = r["id"]
    print("created", rid[:8], "drivers_in_response", r.get("drivers"))
    dr.wait_for_function("() => document.body.innerText.indexOf('ТЕСТ лента RLS') >= 0", timeout=20000)
    print("FEED_SHOWS_REQUEST after %.1fs" % (time.time() - t0))
    dr.wait_for_timeout(1500)
    print("ALERT_SHOWN", dr.evaluate("window.__vgAlerts||0"), "| card:", (dr.evaluate("(document.getElementById(\"vg-alert\")||{}).innerText||null") or "")[:80].replace(chr(10)," / "))
    C.shot(dr, "feed-rls-driver")
    # 5000 кг: не подходит 3000-кг водителю — ожидаемо не показывается
    r2 = C.rpc("vg_create_request", {"p_dev": cdev + "x", "p_phone": "+77000919912", "p_tonnage": 5000, "p_city": C.CITY, "p_cargo": "ТЕСТ 5т", "p_price": 9000, "p_route": None})
    print("5t request drivers_in_response(177 test drivers incl big?)", r2.get("drivers"))
    for x in (rid, r2["id"]):
        try: C.rpc("vg_cancel_job", {"p_dev": cdev if x == rid else cdev + "x", "p_key": None, "p_id": x, "p_reason": "qa"})
        except Exception as e: print("cancel", e)
    br.close()
