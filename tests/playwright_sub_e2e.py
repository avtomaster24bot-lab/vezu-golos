#!/usr/bin/env python3
"""390px E2E: driver subscription card and admin paid-until, test city only. No Telegram/pushes."""
import os, sys, json, hashlib, secrets
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright_e2e import (
    BASE, launch, goto, close_overlays, open_driver, register_driver, shot, rpc, CITY,
)

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
# Force live screenshot folder (helpers already imported OUT; we wrap shot).
os.environ.setdefault("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
LIVE_OUT = "/workspace/vezu-golos/tests/screenshots/live"
os.makedirs(LIVE_OUT, exist_ok=True)
ADMIN_BASE = BASE.rstrip("/") + "/admin.html"
PLATE = "SUB%05d" % __import__("random").randint(0, 99999)
PHONE = __import__("vg_rand").phone()
TARGET = "2028-03-01"
TARGET_RU = "01.03.2028"
SESSION_FILE = "/workspace/secrets/vg-admin-session-e2e.txt"


def shot_live(page, name, full=True):
    path = os.path.join(LIVE_OUT, f"{STAMP}-{name}.png")
    try:
        page.screenshot(path=path, full_page=full)
    except Exception as e:  # Firefox: страница длиннее 32767px — только экран
        if "32767" not in str(e):
            raise
        page.screenshot(path=path, full_page=False)
    print("SHOT", path)
    return path


def load_or_make_session():
    env = os.environ.get("VG_ADMIN_SESSION") or ""
    if env:
        return env
    if os.path.isfile(SESSION_FILE):
        raw = open(SESSION_FILE).read().strip()
        if raw:
            return raw
    raise SystemExit("VG_ADMIN_SESSION is missing")


def open_admin(p, session):
    extras = "try{ localStorage.setItem('vg-admin-session', %s); }catch(e){}\n" % json.dumps(json.dumps(session))
    br, ctx, page = launch(p, extras=extras)
    page.goto(ADMIN_BASE, wait_until="domcontentloaded")
    page.wait_for_timeout(600)
    return br, ctx, page


def open_profile(drv):
    close_overlays(drv)
    if drv.locator("#opengprof").count():
        drv.locator("#opengprof").click()
    elif drv.locator("#profbtn").count():
        drv.locator("#profbtn").click()
    else:
        raise SystemExit("no profile button: " + drv.locator("body").inner_text()[:400])
    drv.wait_for_selector("#sub-card, #saveprof", timeout=20000)
    close_overlays(drv)
    drv.wait_for_selector("#sub-card", timeout=10000)


def main():
    shots = []
    session = load_or_make_session()
    print("ADMIN_SESSION_LEN", len(session))
    with sync_playwright() as p:
        drv_key = register_driver(p, phone=PHONE, plate=PLATE)
        print("DRV_KEY_LEN", len(drv_key or ""))

        brD, ctxD, drv = open_driver(p, drv_key)
        open_profile(drv)
        body = drv.locator("#sub-card").inner_text()
        if "Подписка" not in body or "Оплачено до" not in body:
            raise SystemExit("subscription card missing: " + body)
        if "Оплатить сервис" not in body:
            raise SystemExit("pay button missing: " + body)
        shots.append(shot_live(drv, "sub-driver-card"))
        print("PATH_DRIVER_CARD_OK")

        drv.locator("#paysvc").click()
        drv.wait_for_selector(".sheet #plan-month, .sheet #plan-year", timeout=10000)
        sheet_txt = drv.locator(".sheet").inner_text()
        if "Месяц" not in sheet_txt or "Год" not in sheet_txt:
            raise SystemExit("plans missing: " + sheet_txt)
        shots.append(shot_live(drv, "sub-sheet-open"))
        print("PATH_SHEET_OPEN_OK")

        drv.locator("#plan-month").click()
        drv.wait_for_function("() => { const n=document.getElementById('pay-soon'); return n && !n.hidden && n.innerText.indexOf('подключена позже') >= 0; }", timeout=8000)
        shots.append(shot_live(drv, "sub-sheet-note"))
        print("PATH_SHEET_NOTE_OK")

        drv.locator(".sheet [data-close]").first.click()
        drv.wait_for_function("() => !document.querySelector('.sheet')", timeout=8000)
        shots.append(shot_live(drv, "sub-sheet-closed-btn"))
        print("PATH_SHEET_CLOSE_BTN_OK")

        drv.locator("#paysvc").click()
        drv.wait_for_selector(".sheet", timeout=8000)
        drv.locator(".sheet").click(position={"x": 8, "y": 8})
        drv.wait_for_function("() => !document.querySelector('.sheet')", timeout=8000)
        print("PATH_SHEET_CLOSE_BACKDROP_OK")

        drv.locator("#paysvc").click()
        drv.wait_for_selector(".sheet", timeout=8000)
        drv.wait_for_timeout(200)  # человек не жмёт «Назад» быстрее 50 мс (защита Firefox от ложного popstate)
        drv.go_back()
        drv.wait_for_function("() => !document.querySelector('.sheet')", timeout=8000)
        print("PATH_SHEET_CLOSE_BACK_OK")

        brA, ctxA, adm = open_admin(p, session)
        adm.wait_for_selector("#tab-drivers, [data-driver]", timeout=20000)
        def find_card():
            c = adm.locator("article[data-driver]").filter(has_text=PLATE).filter(has_text=CITY)
            if c.count() == 0:
                c = adm.locator("article[data-driver]").filter(has_text=PLATE)
            return c
        if adm.locator("#tab-drivers").count():
            adm.locator("#tab-drivers").click()
            adm.wait_for_timeout(800)
        adm.wait_for_selector("[data-driver], #tab-pending", timeout=20000)
        card = find_card()
        for _ in range(30):  # список водителей грузится не мгновенно (в Firefox дольше 0.8 с)
            if card.count():
                break
            adm.wait_for_timeout(500)
            card = find_card()
        if card.count() == 0 and adm.locator("#tab-pending").count():
            adm.locator("#tab-pending").click()
            adm.wait_for_timeout(800)
            card = find_card()
        if card.count() == 0:
            raise SystemExit("test driver not in admin: " + adm.locator("#app").inner_text()[:800])
        card = card.first
        card.scroll_into_view_if_needed()
        date_inp = card.locator('input[data-f="paid_until"]')
        date_inp.fill(TARGET)
        card.locator("[data-paid-set]").click()
        adm.wait_for_function(
            "() => document.body.innerText.indexOf(%s) >= 0 || document.body.innerText.indexOf('Дата оплаты') >= 0"
            % json.dumps(TARGET_RU),
            timeout=20000,
        )
        shots.append(shot_live(adm, "sub-admin-date"))
        print("PATH_ADMIN_SET_OK")

        # driver should see the new date without us changing other data
        drv.reload()
        goto(drv)
        close_overlays(drv)
        open_profile(drv)
        drv.wait_for_function(
            "() => { const el=document.getElementById('sub-until'); return el && el.innerText.indexOf(%s) >= 0; }"
            % json.dumps(TARGET_RU),
            timeout=20000,
        )
        shots.append(shot_live(drv, "sub-driver-updated"))
        print("PATH_DRIVER_UPDATED_OK")

        ctxA.close(); brA.close()
        ctxD.close(); brD.close()

    print("SUB_E2E_OK", STAMP, "shots", len(shots))
    return shots


if __name__ == "__main__":
    main()
