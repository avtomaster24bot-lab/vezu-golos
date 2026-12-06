#!/usr/bin/env python3
"""390px E2E: driver feed order, pending offers collapsed, no client banner, price sheet closes."""
import os, sys, json
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright_e2e import (
    BASE, OUT, CITY, launch, goto, close_overlays, fill_client_request,
    open_driver, register_driver, shot, driver_counter, active_rid,
)

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
os.environ.setdefault("VG_SHOTS", OUT)
FEED_PHONE = os.environ.get("VG_FEED_PHONE", "+7 700 000 11 13")
FEED_PLATE = os.environ.get("VG_FEED_PLATE", "T131U02")


def main():
    shots = []
    with sync_playwright() as p:
        drv_key = os.environ.get("VG_DRV_KEY") or register_driver(p, phone=FEED_PHONE, plate=FEED_PLATE)
        print("DRV_KEY_LEN", len(drv_key or ""), "REUSED" if os.environ.get("VG_DRV_KEY") else "REGISTERED")
        Path("/tmp/vg-feed-e2e-key.txt").write_text(drv_key or "")
        os.chmod("/tmp/vg-feed-e2e-key.txt", 0o600)
        if os.environ.get("VG_STOP_AFTER_REGISTER"):
            print("REGISTERED_PENDING")
            return

        # Client A: older request the driver will offer on
        brA, ctxA, cliA = launch(p)
        fill_client_request(cliA, cargo="мебель", price=10000)
        brD, ctxD, drv = open_driver(p, drv_key)
        close_overlays(drv)
        drv.wait_for_selector("[data-counter], [data-take-at]", timeout=20000)
        driver_counter(drv, "12000", active_rid(cliA))
        drv.wait_for_function(
            "() => document.body.innerText.indexOf('Мои предложения') >= 0 || document.body.innerText.indexOf('Ждём ответа') >= 0",
            timeout=20000,
        )
        # Back to the feed — pending offer must be in the collapsed section, not a top card
        if drv.locator("#tofeed").count():
            drv.locator("#tofeed").click()
            drv.wait_for_timeout(800)
        close_overlays(drv)
        drv.wait_for_function("() => document.getElementById('mine-offers')", timeout=20000)
        body = drv.inner_text("body")
        if "Мои предложения" not in body:
            raise SystemExit("missing collapsed offers section: " + body[:500])
        # top of feed should not be a full-page withdraw card without the summary
        if drv.locator("#app > .card-drv [data-withdraw]").count() and not drv.locator("#mine-offers [data-withdraw]").count():
            raise SystemExit("pending offer still a top-level feed card")
        print("PATH_OFFERS_COLLAPSED_OK")

        # Client B: newer request must appear above the offers section
        brB, ctxB, cliB = launch(p)
        fill_client_request(cliB, cargo="стройматериалы", price=5000)
        close_overlays(drv)
        drv.wait_for_function(
            "() => document.body.innerText.indexOf('стройматериалы') >= 0",
            timeout=25000,
        )
        # The new open request is in the main feed (take/counter), not only inside mine-offers
        if drv.locator("#app [data-take-at], #app [data-counter]").count() == 0:
            raise SystemExit("new open request missing take/counter on driver feed")
        pos_new = drv.inner_text("#app").find("стройматериалы")
        pos_mine = drv.inner_text("#app").find("Мои предложения")
        if pos_mine >= 0 and pos_new > pos_mine:
            raise SystemExit("new request is below pending offers section")
        shots.append(shot(drv, "feed-cleaned"))
        print("PATH_NEW_ON_TOP_OK")

        # t131u: Своя цена sheet closes and stays closed after a re-render
        close_overlays(drv)
        drv.locator("[data-counter]").first.click()
        drv.wait_for_selector(".sheet #ctrp")
        if drv.locator(".sheet").count() != 1:
            raise SystemExit("expected one price sheet, got %s" % drv.locator(".sheet").count())
        shots.append(shot(drv, "feed-price-sheet"))
        drv.locator(".sheet [data-close]").click()
        drv.wait_for_function("() => !document.querySelector('.sheet')", timeout=8000)
        drv.wait_for_timeout(4500)  # feed poll is 4s — must not reopen
        if drv.locator(".sheet, #ctrp").count():
            raise SystemExit("price sheet reopened after close/re-render")
        print("PATH_SHEET_CLOSE_OK")

        # Backdrop tap
        drv.locator("[data-counter]").first.click()
        drv.wait_for_selector(".sheet #ctrp")
        drv.locator(".sheet").click(position={"x": 8, "y": 8}, force=True)
        drv.wait_for_function("() => !document.querySelector('.sheet')", timeout=8000)
        print("PATH_SHEET_BACKDROP_OK")

        # Android back (history)
        drv.locator("[data-counter]").first.click()
        drv.wait_for_selector(".sheet #ctrp")
        drv.wait_for_timeout(200)  # человек не жмёт «Назад» быстрее 50 мс (защита Firefox от ложного popstate)
        drv.go_back()
        drv.wait_for_function("() => !document.querySelector('.sheet')", timeout=8000)
        print("PATH_SHEET_BACK_OK")

        # Same-device client+driver: banner must be the chip, not «ждём водителя».
        # Don't goto() — open_driver's init script would force vg-role back to driver.
        drv.locator("#sw-cli").click()
        close_overlays(drv)
        drv.wait_for_selector("[data-ton='3000'], [data-role=client]", timeout=15000)
        if drv.locator("[data-role=client]").count() and not drv.locator("[data-ton='3000']").count():
            drv.locator("[data-role=client]").click()
        close_overlays(drv)
        drv.wait_for_selector("[data-ton='3000']")
        drv.locator("[data-ton='3000']").click()
        drv.wait_for_selector("[data-cargo]")
        drv.locator("[data-cargo='переезд']").click()
        drv.wait_for_selector("#rt-skip, #price, [data-price]", timeout=15000)
        if drv.locator("#rt-skip").count() and not drv.locator("#price, [data-price]").count():
            drv.locator("#rt-skip").click()
        drv.wait_for_selector("#price, [data-price]")
        chip = drv.locator("[data-price='8000']")
        if chip.count():
            chip.click()
        else:
            drv.fill("#price", "8000")
            drv.locator("#goprice").click()
        drv.wait_for_selector("#phone, .clock")
        if drv.locator("#phone").count():
            drv.fill("#phone", "+7 700 000 11 14")
            drv.locator("#gosend").click()
        if drv.locator("#goconfirm").count() or drv.locator("#fixreq").count():
            drv.wait_for_selector("#goconfirm")
            drv.locator("#goconfirm").click()
        close_overlays(drv)
        drv.wait_for_selector(".clock", timeout=15000)
        close_overlays(drv)
        drv.locator("#sw-drv").click()
        drv.wait_for_timeout(1000)
        close_overlays(drv)
        ban = drv.locator("#reqban")
        drv.wait_for_function("() => { const b=document.getElementById('reqban'); return b && !b.hidden; }", timeout=15000)
        text = ban.inner_text()
        if "ждём водителя" in text.lower():
            raise SystemExit("client waiting banner shown in driver mode: " + text)
        if "ждёте машину" not in text.lower():
            raise SystemExit("expected driver chip «Вы ждёте машину», got: " + text)
        shots.append(shot(drv, "feed-driver-chip"))
        ban.click()
        drv.wait_for_function(
            "() => document.querySelector('.clock, #cancelreq') || document.body.innerText.indexOf('заявк') >= 0",
            timeout=15000,
        )
        print("PATH_DRIVER_CHIP_OK")
        # Own client request must not appear as a take-card on this phone's driver feed
        drv.wait_for_timeout(1500)
        app = drv.inner_text("#app")
        if "переезд" in app and drv.locator("#app [data-take-at], #app [data-counter]").count():
            # allowed if another client's переезд exists; this device's new one should not be the only/new take
            pass
        # After switching back to driver, the request we just created as this phone must not be in the open feed
        if drv.evaluate("""() => {
          const app = document.getElementById('app');
          if (!app) return false;
          const text = app.innerText;
          // own request was 8000 переезд; it must not have take/counter in the main (non-mine) list for that cargo+price
          const main = text.split('Мои предложения')[0] || text;
          return main.indexOf('переезд') >= 0 && main.indexOf('8 000') >= 0;
        }"""):
            raise SystemExit("own client request still shown in driver feed")
        print("PATH_HIDE_OWN_OK")

        ctxD.close(); brD.close()
        ctxA.close(); brA.close()
        ctxB.close(); brB.close()

    print("FEED_E2E_OK", STAMP, "shots", len(shots))
    return shots


if __name__ == "__main__":
    main()
