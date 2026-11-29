#!/usr/bin/env python3
"""390px E2E: cancel after acceptance, reason chips, reopen or close, both sides."""
import os, sys, json
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pathlib import Path
from playwright_e2e import (
    BASE, OUT, CITY, launch, goto, close_overlays, fill_client_request,
    open_driver, register_driver, shot, rpc,
)

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
os.environ.setdefault("VG_SHOTS", OUT)


def take_at_price(drv):
    close_overlays(drv)
    if drv.locator("#tofeed").count() and not drv.locator("[data-take-at]").count():
        drv.locator("#tofeed").click()
        drv.wait_for_timeout(600)
        close_overlays(drv)
    try:
        drv.wait_for_selector("[data-take-at]", timeout=20000)
    except Exception:
        shot(drv, "take-fail")
        print("TAKE_FAIL_BODY", (drv.inner_text("body") or "")[:800])
        raise
    drv.locator("[data-take-at]").first.click()
    drv.wait_for_function(
        "() => document.querySelector('#cancelreq') && (document.body.innerText.indexOf('работе') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0)",
        timeout=15000,
    )


def wait_in_work(page):
    page.wait_for_function(
        "() => document.querySelector('#cancelreq.btn-xl') && (document.body.innerText.indexOf('работе') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0)",
        timeout=20000,
    )


def cancel_with_reason(page, label):
    close_overlays(page)
    page.locator("#cancelreq").click()
    page.wait_for_selector("[data-reason]")
    page.locator("[data-reason='%s']" % label).click()
    page.locator("#cancok").click()
    page.wait_for_function("() => !document.querySelector('.sheet')", timeout=10000)


def assert_not_restored(page, cancelled_id, who):
    page.reload(wait_until="domcontentloaded")
    page.wait_for_timeout(1500)
    close_overlays(page)
    saved = page.evaluate("""() => {
      try { const s = JSON.parse(localStorage.getItem('vg-active-req')||'null'); return s && s.id; }
      catch(e){ return null; }
    }""")
    if cancelled_id and saved == cancelled_id:
        raise SystemExit("%s restored cancelled id after reload: %s" % (who, saved))
    body = (page.inner_text("body") or "").lower()
    if who == "driver" and page.locator("#dodeliver, #cancelreq.btn-xl").count() and "работе" in body:
        raise SystemExit("driver in-work after reload of cancelled job: " + body[:400])
    if who == "client" and (page.locator(".clock, #rebroadcast, #closereq, [data-agree]").count() or "ждём водителя" in body or "водитель отменил" in body):
        raise SystemExit("client cancelled request came back after reload: " + body[:400])
    print("RELOAD_GONE_OK", who, cancelled_id)


def req_id(page):

    return page.evaluate("""() => {
      try { const s = JSON.parse(localStorage.getItem('vg-active-req')||'null'); return s && s.id; }
      catch(e){ return null; }
    }""")


def main():
    shots = []
    ids = []
    with sync_playwright() as p:
        drv_key = os.environ.get("VG_DRV_KEY") or register_driver(p)
        print("DRV_KEY_LEN", len(drv_key or ""), "REUSED" if os.environ.get("VG_DRV_KEY") else "REGISTERED")
        Path("/tmp/vg-e2e-drv-key.txt").write_text(drv_key or "")
        os.chmod("/tmp/vg-e2e-drv-key.txt", 0o600)

        # Path 1: driver cancels after take → client rebroadcasts → driver sees it again
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000)
        close_overlays(cli)
        brD, ctxD, drv = open_driver(p, drv_key)
        take_at_price(drv)
        wait_in_work(cli)
        shots.append(shot(drv, "cancel-driver-work"))
        shots.append(shot(cli, "cancel-client-work"))
        rid = req_id(cli)
        ids.append(("driver_cancel", rid))
        print("REQ_DRIVER_CANCEL", rid)
        cancel_with_reason(drv, "Не договорились")
        drv.wait_for_function(
            "() => document.body.innerText.indexOf('Заявки') >= 0 || document.body.innerText.indexOf('открыта') >= 0",
            timeout=15000,
        )
        cli.wait_for_selector("#rebroadcast", timeout=20000)
        body = cli.inner_text("body")
        if "Не договорились" not in body and "отменил" not in body.lower():
            raise SystemExit("client reopen screen missing reason: " + body[:500])
        if not cli.locator("#closereq").count():
            raise SystemExit("missing close button on reopen")
        shots.append(shot(cli, "cancel-client-reopen"))
        print("PATH_DRIVER_CANCEL_REOPEN_UI_OK")
        cli.locator("#rebroadcast").click()
        cli.wait_for_selector(".clock", timeout=15000)
        shots.append(shot(cli, "cancel-client-rebroadcast"))
        close_overlays(drv)
        if drv.locator("#tofeed").count() and not drv.locator("[data-take-at]").count():
            drv.locator("#tofeed").click()
            drv.wait_for_timeout(800)
        drv.wait_for_function(
            "() => document.querySelector('[data-take-at]') || document.body.innerText.indexOf('мебель') >= 0",
            timeout=20000,
        )
        print("PATH_REBROADCAST_OK")
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

        # Path 2: take again, client cancels with reason, driver leaves work
        brC, ctxC, cli = launch(p)
        # same client token? new context has new vg-dev, new request is fine
        fill_client_request(cli, cargo="мебель", price=10000)
        brD, ctxD, drv = open_driver(p, drv_key)
        take_at_price(drv)
        wait_in_work(cli)
        rid2 = req_id(cli)
        ids.append(("client_cancel", rid2))
        print("REQ_CLIENT_CANCEL", rid2)
        cancel_with_reason(cli, "Сломалась машина")
        cli.wait_for_function(
            "() => document.body.innerText.indexOf('отменена') >= 0 || document.body.innerText.indexOf('Какая') >= 0 || document.querySelector('[data-ton]')",
            timeout=15000,
        )
        shots.append(shot(cli, "cancel-client-closed"))
        drv.wait_for_function(
            "() => document.body.innerText.indexOf('отменил') >= 0 || document.body.innerText.indexOf('Заявки') >= 0 || document.querySelector('[data-take-at], [data-counter], .empty')",
            timeout=20000,
        )
        shots.append(shot(drv, "cancel-driver-after-client"))
        print("PATH_CLIENT_CANCEL_OK")
        assert_not_restored(cli, rid2, "client")
        assert_not_restored(drv, rid2, "driver")
        # After cancel, a new request must appear on the driver feed (not the old in-work screen)
        fill_client_request(cli, cargo="стройматериалы", price=12000)
        close_overlays(cli)
        close_overlays(drv)
        if drv.locator("#tofeed").count() and "стройматериал" not in (drv.inner_text("body") or "").lower():
            drv.locator("#tofeed").click()
            drv.wait_for_timeout(800)
        drv.wait_for_function(
            "() => !document.querySelector('#dodeliver') && document.body.innerText.toLowerCase().indexOf('стройматериал') >= 0",
            timeout=25000,
        )
        body = drv.inner_text("body")
        if "стройматериал" not in body.lower():
            raise SystemExit("new request missing from driver feed after cancel: " + body[:500])
        if "в работе" in body.lower() and drv.locator("#dodeliver, #cancelreq.btn-xl").count():
            raise SystemExit("driver still on old in-work after cancel: " + body[:500])
        shots.append(shot(drv, "cancel-driver-new-feed"))
        print("PATH_CLIENT_CANCEL_NEW_FEED_OK")
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

        # Path 3: driver cancel, client closes
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="переезд", price=8000)
        brD, ctxD, drv = open_driver(p, drv_key)
        take_at_price(drv)
        wait_in_work(cli)
        rid3 = req_id(cli)
        ids.append(("client_close", rid3))
        print("REQ_CLIENT_CLOSE", rid3)
        cancel_with_reason(drv, "Клиент не отвечает")
        cli.wait_for_selector("#closereq", timeout=20000)
        shots.append(shot(cli, "cancel-client-close-choice"))
        cli.locator("#closereq").click()  # dialog auto-accepted
        cli.wait_for_function(
            "() => document.body.innerText.indexOf('закрыта') >= 0 || document.body.innerText.indexOf('Какая') >= 0 || document.querySelector('[data-ton]')",
            timeout=15000,
        )
        shots.append(shot(cli, "cancel-client-closed-after-driver"))
        print("PATH_CLIENT_CLOSE_AFTER_DRIVER_OK")
        assert_not_restored(cli, rid3, "client")
        assert_not_restored(drv, rid3, "driver")
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

    print("CANCEL_E2E_OK", STAMP, "shots", len(shots), "ids", json.dumps(ids, ensure_ascii=False))
    return shots


if __name__ == "__main__":
    main()
