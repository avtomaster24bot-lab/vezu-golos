#!/usr/bin/env python3
"""390px E2E: moderation and admin panel on test data. No Telegram sends."""
import os, sys, json
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright_e2e import (
    BASE, OUT, launch, goto, close_overlays, fill_client_request,
    open_driver, register_driver_ui, shot, rpc, DRV_PHONE,
)
import random
PLATE = "T%03dQA02" % random.randint(0, 999)

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
ADMIN = os.environ.get("VG_ADMIN_SESSION") or open("/workspace/secrets/vg-admin-session-e2e.txt").read().strip()
ADMIN_BASE = BASE.rstrip("/") + "/admin.html"


def open_admin(p):
    if not ADMIN:
        raise SystemExit("VG_ADMIN_SESSION is missing")
    extras = "try{ localStorage.setItem('vg-admin-session', %s); }catch(e){}\n" % json.dumps(json.dumps(ADMIN))
    br, ctx, page = launch(p, extras=extras)
    page.goto(ADMIN_BASE, wait_until="domcontentloaded")
    page.wait_for_timeout(600)
    return br, ctx, page


def main():
    shots = []
    if not ADMIN:
        raise SystemExit("VG_ADMIN_SESSION is missing")
    with sync_playwright() as p:
        drv_key = register_driver_ui(p, DRV_PHONE, PLATE)
        print("DRV_KEY_LEN", len(drv_key or ""))

        brD, ctxD, drv = open_driver(p, drv_key)
        drv.wait_for_function(
            "() => document.body.innerText.indexOf('проверке') >= 0 || document.body.innerText.indexOf('исправить') >= 0",
            timeout=20000,
        )
        shots.append(shot(drv, "admin-driver-pending"))
        print("PATH_DRIVER_PENDING_OK")

        brA, ctxA, adm = open_admin(p)
        adm.wait_for_selector("#tab-pending, [data-driver], #pending-empty", timeout=20000)
        if adm.locator("#tab-pending").count():
            adm.locator("#tab-pending").click()
            adm.wait_for_timeout(500)
        adm.wait_for_selector("[data-driver]", timeout=20000)
        shots.append(shot(adm, "admin-pending-tab"))
        # approve first pending test card
        card = adm.locator("[data-driver]", has_text=PLATE).first  # только своя тестовая карточка, не реальные
        card.locator("[data-decide=ok]").click()
        adm.wait_for_function(
            "() => document.body.innerText.indexOf('одобрена') >= 0 || document.body.innerText.indexOf('Нет карточек') >= 0 || document.getElementById('pending-empty')",
            timeout=20000,
        )
        shots.append(shot(adm, "admin-after-approve"))
        print("PATH_ADMIN_APPROVE_OK")

        # driver should now see the feed
        drv.reload()
        goto(drv) if False else None
        close_overlays(drv)
        drv.wait_for_timeout(800)
        if drv.locator("[data-role=driver]").count() and drv.locator("[data-take-at], [data-counter], .empty, #dodeliver").count() == 0:
            drv.locator("[data-role=driver]").click()
        drv.wait_for_function(
            "() => document.body.innerText.indexOf('Заявки') >= 0 || document.querySelector('[data-take-at],[data-counter],.empty')",
            timeout=20000,
        )
        shots.append(shot(drv, "admin-driver-approved-feed"))
        print("PATH_DRIVER_APPROVED_OK")

        # client request, admin assigns
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000)
        close_overlays(cli)
        adm.locator("#tab-requests").click()
        adm.wait_for_selector("[data-request]", timeout=20000)
        shots.append(shot(adm, "admin-requests-tab"))
        rid = cli.evaluate("() => { try { return JSON.parse(localStorage.getItem('vg-active-req')||'null').id } catch(e) { return null } }")
        if not rid:
            raise SystemExit("client request id missing")
        row = adm.locator('[data-request="%s"]' % rid)  # только своя тестовая заявка
        row.wait_for(timeout=20000)
        opt = row.locator("[data-assign-driver] option", has_text=PLATE)
        if not opt.count():
            raise SystemExit("test driver not in assign list: " + row.inner_text()[:500])
        row.locator("[data-assign-driver]").select_option(value=opt.first.get_attribute("value"))
        row.locator("[data-assign]").click()
        adm.wait_for_function("() => document.body.innerText.indexOf('в работу') >= 0 || document.body.innerText.indexOf('В работе') >= 0", timeout=20000)
        shots.append(shot(adm, "admin-assigned"))
        print("PATH_ADMIN_ASSIGN_OK")

        cli.wait_for_function(
            "() => document.body.innerText.indexOf('работе') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0",
            timeout=20000,
        )
        drv.wait_for_function(
            "() => document.body.innerText.indexOf('работе') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0 || document.querySelector('#dodeliver,#cancelreq')",
            timeout=20000,
        )
        shots.append(shot(cli, "admin-client-inwork"))
        shots.append(shot(drv, "admin-driver-inwork"))
        print("PATH_ASSIGN_INWORK_OK")

        ctxC.close(); brC.close()
        ctxA.close(); brA.close()
        ctxD.close(); brD.close()

        # login page screenshot (no session)
        brL, ctxL, login = launch(p)
        login.goto(ADMIN_BASE, wait_until="domcontentloaded")
        login.wait_for_selector("#tglogin, #tglink", timeout=15000)
        shots.append(shot(login, "admin-login-page"))
        ctxL.close(); brL.close()

    print("ADMIN_E2E_OK", STAMP, "shots", len(shots))
    return shots


if __name__ == "__main__":
    main()
