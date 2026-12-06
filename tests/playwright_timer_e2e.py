#!/usr/bin/env python3
"""390px E2E: client search timer keeps ticking after role and visibility switches."""
import os, sys, time
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright_e2e import (
    BASE, CITY, launch, goto, close_overlays, fill_client_request,
    open_driver, register_driver, shot, driver_counter, rpc, active_rid,
)

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
os.environ["VG_SHOTS"] = OUT
TIMER_PHONE = os.environ.get("VG_TIMER_PHONE", __import__("vg_rand").phone())
TIMER_PLATE = os.environ.get("VG_TIMER_PLATE", "T135U02")


def shot_timer(page, name):
    path = os.path.join(OUT, f"{STAMP}-timer-{name}.png")
    __import__("vg_rand").screenshot(page, path)
    print("SHOT", path)
    return path


def clock_secs(page):
    if page.locator("#clock").count() == 0:
        return None
    t = (page.inner_text("#clock") or "").strip()
    if ":" not in t:
        raise SystemExit("bad clock text: " + t)
    m, s = t.split(":")
    return int(m) * 60 + int(s)


def wait_clock(page, timeout=15000):
    page.wait_for_selector("#clock", timeout=timeout)
    close_overlays(page)
    page.wait_for_function(
        "() => { const el=document.getElementById('clock'); return el && /^\\d+:\\d{2}$/.test(el.textContent.trim()); }",
        timeout=timeout,
    )
    return clock_secs(page)


def assert_ticks(page, label, wait_ms=2200):
    a = wait_clock(page)
    t0 = time.time()
    page.wait_for_timeout(wait_ms)
    b = wait_clock(page)
    elapsed = time.time() - t0
    dropped = a - b
    print("TICK", label, a, "->", b, "elapsed", round(elapsed, 2), "dropped", dropped)
    if b > a:
        raise SystemExit("%s clock went up (%s -> %s)" % (label, a, b))
    if dropped < 1:
        raise SystemExit("%s clock did not tick (%s -> %s after %.1fs)" % (label, a, b, elapsed))
    if dropped > elapsed + 2:
        raise SystemExit("%s clock jumped too far (%s -> %s after %.1fs)" % (label, a, b, elapsed))
    return a, b


def switch_role(page, role):
    close_overlays(page)
    btn = "#sw-drv" if role == "driver" else "#sw-cli"
    page.locator(btn).click()
    page.wait_for_timeout(400)
    close_overlays(page)


def background_foreground(page):
    page.evaluate("""() => {
      Object.defineProperty(document, 'visibilityState', {configurable:true, get:() => 'hidden'});
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    page.wait_for_timeout(800)
    page.evaluate("""() => {
      Object.defineProperty(document, 'visibilityState', {configurable:true, get:() => 'visible'});
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('focus'));
    }""")
    page.wait_for_timeout(400)


def req_id(page):
    return page.evaluate("""() => {
      try { const s = JSON.parse(localStorage.getItem('vg-active-req')||'null'); return s && s.id; }
      catch(e){ return null; }
    }""")


def wait_app(page):
    close_overlays(page)
    page.wait_for_function(
        "() => document.querySelector('[data-role=client], [data-ton], .clock, [data-take-at], [data-counter], #dreg, #cancelreq, [data-agree]')",
        timeout=25000,
    )
    close_overlays(page)


def make_client_request(cli):
    # Wait until startup RPC finishes, then fill — avoids racing the role screen.
    goto(cli)
    wait_app(cli)
    fill_client_request(cli)
    close_overlays(cli)
    wait_clock(cli, timeout=20000)


def cancel_open(page):
    close_overlays(page)
    if page.locator("#sw-cli").count():
        page.locator("#sw-cli").click()
        page.wait_for_timeout(800)
        close_overlays(page)
    if page.locator("#cancelreq").count():
        page.locator("#cancelreq").first.click()
        if page.locator("[data-reason]").count():
            page.locator("[data-reason]").first.click()
            if page.locator("#cancok").count():
                page.locator("#cancok").click()
        page.wait_for_timeout(800)


def main():
    shots = []
    with sync_playwright() as p:
        drv_key = os.environ.get("VG_DRV_KEY")
        if not drv_key:
            for cand in ("/tmp/vg-e2e-drv-key.txt", "/tmp/vg-feed-e2e-key.txt"):
                if Path(cand).exists():
                    drv_key = Path(cand).read_text().strip() or None
                    if drv_key:
                        print("REUSED_KEY_FILE", cand)
                        break
        reused = bool(drv_key)
        if not drv_key:
            drv_key = register_driver(p, phone=TIMER_PHONE, plate=TIMER_PLATE)
        print("DRV_KEY_LEN", len(drv_key or ""), "REUSED" if reused else "REGISTERED", "BASE", BASE)

        brC, ctxC, cli = launch(p)
        make_client_request(cli)
        started = time.time()
        first = wait_clock(cli)
        if first < 160 or first > 180:
            # default WAIT is 180; allow a few seconds for the create rpc
            print("WARN_INITIAL_CLOCK", first)
        if first <= 0 or first > 180:
            raise SystemExit("unexpected initial clock: " + str(first))
        shots.append(shot_timer(cli, "01-created"))
        t_created, t_after = assert_ticks(cli, "after-create")
        rid = req_id(cli)
        print("REQ", rid)

        # several role switches
        for i in range(3):
            switch_role(cli, "driver")
            cli.wait_for_function(
                "() => document.body.innerText.indexOf('Заявки') >= 0 || document.body.innerText.indexOf('Регистрация') >= 0 || document.body.innerText.indexOf('проверке') >= 0 || document.getElementById('reqban')",
                timeout=20000,
            )
            close_overlays(cli)
            if i == 0:
                shots.append(shot_timer(cli, "02-on-driver"))
            # feed polling should be alive (no crash, banner or feed visible)
            body = cli.inner_text("body") or ""
            if "Ошибка" in (cli.locator("#app").inner_text() if cli.locator("#app").count() else ""):
                raise SystemExit("error after switch to driver: " + body[:400])
            switch_role(cli, "client")
            back = wait_clock(cli, timeout=20000)
            elapsed = time.time() - started
            expected = max(0, int(round(180 - elapsed)))
            print("BACK", i, "clock", back, "expected~", expected, "elapsed", round(elapsed, 1))
            if abs(back - expected) > 8:
                raise SystemExit("timer reset or drifted after role switch %s: clock=%s expected~%s" % (i, back, expected))
            if back > t_created:
                raise SystemExit("clock reset upwards after switch %s: %s > %s" % (i, back, t_created))
            assert_ticks(cli, "after-switch-%s" % i)
            if i == 0:
                shots.append(shot_timer(cli, "03-back-client"))

        # background / foreground while on the wait screen
        before_bg = wait_clock(cli)
        background_foreground(cli)
        after_bg = wait_clock(cli)
        print("VIS", before_bg, "->", after_bg)
        if after_bg > before_bg:
            raise SystemExit("clock reset after visibility toggle: %s -> %s" % (before_bg, after_bg))
        assert_ticks(cli, "after-visibility")
        shots.append(shot_timer(cli, "04-after-visibility"))

        # offer still arrives without reload: other phone/driver counters
        brD, ctxD, drv = open_driver(p, drv_key)
        close_overlays(drv)
        # flip this driver page too, then back, to confirm feed poll restarts
        if drv.locator("#sw-cli").count():
            switch_role(drv, "client")
            drv.wait_for_timeout(600)
            close_overlays(drv)
            switch_role(drv, "driver")
            drv.wait_for_function(
                "() => document.body.innerText.indexOf('Заявки') >= 0 || document.querySelector('[data-counter], [data-take-at], .empty')",
                timeout=20000,
            )
            close_overlays(drv)
        shots.append(shot_timer(drv, "05-driver-feed-after-switch"))
        drv.wait_for_selector("[data-counter], [data-take-at]", timeout=25000)
        driver_counter(drv, "12000", active_rid(cli))

        # client may be mid-wait; offer should appear without reload
        cli.wait_for_function(
            "() => document.body.innerText.indexOf('предлагает') >= 0 && document.querySelector('[data-agree]')",
            timeout=20000,
        )
        shots.append(shot_timer(cli, "06-offer-no-reload"))
        print("OFFER_ARRIVED_OK")

        # one more role flip on the offer screen, then back — offer still there, no reload
        switch_role(cli, "driver")
        cli.wait_for_timeout(800)
        close_overlays(cli)
        switch_role(cli, "client")
        cli.wait_for_function(
            "() => document.body.innerText.indexOf('предлагает') >= 0 && document.querySelector('[data-agree]')",
            timeout=20000,
        )
        shots.append(shot_timer(cli, "07-offer-after-another-switch"))
        print("OFFER_SURVIVED_SWITCH_OK")

        cancel_open(cli)
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

    print("TIMER_E2E_OK", STAMP, "shots", len(shots), "base", BASE)
    return shots


if __name__ == "__main__":
    main()
