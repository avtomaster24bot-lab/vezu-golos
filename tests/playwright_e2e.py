#!/usr/bin/env python3
"""390px E2E for ВЕЗУ Голос: cargo/price, counter-agree, accept-at-price, decline, fallback list."""
import os, json, time
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = os.environ.get("VG_BASE", "https://avtomaster24bot-lab.github.io/vezu-golos/").rstrip("/") + "/"
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots")
IMG = os.environ.get("VG_TEST_IMG", "/workspace/vezu-golos/tests/test-car.jpg")
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
CITY = "Тестополь-ВЕЗУ"
DRV_PHONE = "+7 700 091 06 01"
CLI_PHONE = "+7 700 091 06 02"
TZ = ZoneInfo("Asia/Almaty")
os.makedirs(OUT, exist_ok=True)
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")


def shot(page, name, full=True):
    path = os.path.join(OUT, f"{STAMP}-{name}.png")
    page.screenshot(path=path, full_page=full)
    print("SHOT", path)
    return path


def launch(p, extras=""):
    br = p.chromium.launch(executable_path=CHROME, headless=True,
                           args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"])
    ctx = br.new_context(
        viewport={"width": 390, "height": 844}, device_scale_factor=2,
        is_mobile=True, has_touch=True, locale="ru-RU", service_workers="block",
    )
    ctx.add_init_script("""
      window.open = function(){ return null; };
      try{
        localStorage.setItem('vg-city', %s);
        localStorage.setItem('vg-city-prompted', '1');
        localStorage.setItem('vg-muted', '1');
      }catch(e){}
    """ % json.dumps(json.dumps(CITY)) + extras)
    page = ctx.new_page()
    page.set_default_timeout(30000)
    return br, ctx, page


def goto(page, q=""):
    page.goto(BASE + q, wait_until="domcontentloaded")
    page.wait_for_timeout(500)


def close_city_if_open(page):
    if page.locator(".sheet").count() and page.locator(".sheet #citygo").count():
        page.locator(".sheet [data-close]").click()
        page.wait_for_timeout(200)


def open_driver(p, drv_key):
    extras = "try{ if(%r){ localStorage.setItem('vg-key', %r); localStorage.setItem('vg-role', %s);} }catch(e){}\n" % (
        drv_key, drv_key, json.dumps(json.dumps("driver"))
    )
    br, ctx, page = launch(p, extras=extras)
    goto(page)
    close_city_if_open(page)
    page.wait_for_timeout(800)
    if page.locator("[data-role=driver]").count() and page.locator("[data-take-at], [data-counter], .empty").count() == 0:
        page.locator("[data-role=driver]").click()
        page.wait_for_timeout(800)
    return br, ctx, page


def fill_client_request(cli, *, cargo="мебель", price=10000, wait_q="", shots=None, shot_cargo=False, shot_price=False):
    goto(cli, wait_q)
    close_city_if_open(cli)
    if cli.locator("[data-role=client]").count():
        cli.locator("[data-role=client]").click()
    cli.wait_for_selector("[data-ton='3000']")
    cli.locator("[data-ton='3000']").click()
    cli.wait_for_selector("[data-cargo]")
    if shot_cargo and shots is not None:
        shots.append(shot(cli, "cargo-step"))
    cli.locator("[data-cargo='%s']" % cargo).click()
    cli.wait_for_selector("#price, [data-price], [data-price-neg]")
    if shot_price and shots is not None:
        shots.append(shot(cli, "price-step"))
    if price is None:
        cli.locator("[data-price-neg]").click()
    else:
        chip = cli.locator("[data-price='%s']" % price)
        if chip.count():
            chip.click()
        else:
            cli.fill("#price", str(price))
            cli.locator("#goprice").click()
    cli.wait_for_selector("#phone, .clock")
    if cli.locator("#phone").count():
        cli.fill("#phone", CLI_PHONE)
        cli.locator("#gosend").click()
    cli.wait_for_selector(".clock", timeout=15000)


def main():
    shots = []
    with sync_playwright() as p:
        # ----- role + install button -----
        br, ctx, page = launch(p)
        goto(page)
        page.wait_for_selector("[data-role=driver]")
        close_city_if_open(page)
        assert page.locator("#installbtn").is_visible(), "install button must be visible before install"
        assert page.locator("#sharebtn").is_hidden(), "share should be hidden before install"
        shots.append(shot(page, "role-install"))

        # ----- driver registration -----
        page.locator("[data-role=driver]").click()
        page.wait_for_selector("#dreg, [data-take-at], [data-counter], .empty", timeout=20000)
        close_city_if_open(page)
        if page.locator("#dreg").count():
            page.locator("#dreg").click()
        page.wait_for_selector("#phone", timeout=15000)
        page.fill("#phone", DRV_PHONE)
        page.locator("#gonext").click()
        page.wait_for_selector("#phav, label:has(#photo-gal)")
        shots.append(shot(page, "driver-photo"))
        page.locator("#photo-gal").set_input_files(IMG)
        page.wait_for_selector("#phav img", timeout=10000)
        if page.locator("#plate").count():
            page.fill("#plate", "123ABC02")
        page.locator("#gonext").click()
        page.wait_for_selector("[data-ton='3000']")
        page.locator("[data-ton='3000']").click()
        page.wait_for_selector("#cons")
        page.locator("#cons").check()
        page.locator("#gosave").click()
        page.wait_for_selector("#app", timeout=20000)
        page.wait_for_function("() => document.body.innerText.indexOf('Заявки') >= 0 || document.body.innerText.indexOf('пока нет') >= 0 || document.body.innerText.indexOf('Ошибка') >= 0", timeout=20000)
        body = page.inner_text("body")
        if "Ошибка" in page.locator("#app").inner_text() and "Заявки" not in body:
            raise SystemExit("driver save failed: " + page.locator("#app").inner_text()[:400])
        drv_key = page.evaluate("() => localStorage.getItem('vg-key') || ''")
        Path("/tmp/vg-e2e-driver-key").write_text(drv_key, encoding="utf-8")
        Path("/tmp/vg-e2e-driver-key").chmod(0o600)
        print("driver registered, key len", len(drv_key or ""))
        ctx.close(); br.close()

        # ----- A: 3 т + Мебель + 10 000 → driver counters 12 000 → client agrees -----
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000, shots=shots, shot_cargo=True, shot_price=True)
        brD, ctxD, drv = open_driver(p, drv_key)
        drv.wait_for_selector("[data-take-at], [data-counter]", timeout=20000)
        feed_txt = drv.locator("#app").inner_text()
        if "Мебель" not in feed_txt and "мебель" not in feed_txt.lower():
            raise SystemExit("cargo missing on driver card: " + feed_txt[:400])
        if "10 000" not in feed_txt and "10000" not in feed_txt:
            raise SystemExit("price missing on driver card: " + feed_txt[:400])
        if drv.locator("[data-take-at]").count() == 0 or drv.locator("[data-counter]").count() == 0:
            raise SystemExit("driver card missing two buttons: " + feed_txt[:400])
        shots.append(shot(drv, "driver-card-buttons"))
        drv.locator("[data-counter]").first.click()
        drv.wait_for_selector("#ctrp")
        drv.fill("#ctrp", "12000")
        drv.locator("#ctrok").click()
        drv.wait_for_function("() => !document.querySelector('.sheet') && document.body.innerText.indexOf('Ждём ответа') >= 0", timeout=15000)

        cli.wait_for_function("() => document.body.innerText.indexOf('предлагает') >= 0", timeout=20000)
        shots.append(shot(cli, "client-counter"))
        cli.locator("[data-agree]").first.click()
        cli.wait_for_function("() => document.body.innerText.indexOf('принята') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0", timeout=20000)
        shots.append(shot(cli, "client-accepted"))
        accepted = cli.locator("#app").inner_text()
        if "123ABC02" not in accepted and "Позвонить" not in accepted:
            raise SystemExit("client match missing driver: " + accepted[:400])

        drv.wait_for_function("() => document.body.innerText.indexOf('согласился') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0", timeout=20000)
        print("PATH_A_OK counter-agree")
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

        # ----- B: driver accepts at the client's price -----
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000)
        brD, ctxD, drv = open_driver(p, drv_key)
        drv.wait_for_selector("[data-take-at]", timeout=20000)
        drv.locator("[data-take-at]").first.click()
        drv.wait_for_function("() => document.body.innerText.indexOf('взяли') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0", timeout=15000)
        cli.wait_for_function("() => document.body.innerText.indexOf('принята') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0", timeout=20000)
        print("PATH_B_OK accept-at-price")
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

        # ----- C: decline path -----
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000)
        brD, ctxD, drv = open_driver(p, drv_key)
        drv.wait_for_selector("[data-counter]", timeout=20000)
        drv.locator("[data-counter]").first.click()
        drv.wait_for_selector("#ctrp")
        drv.fill("#ctrp", "12000")
        drv.locator("#ctrok").click()
        drv.wait_for_function("() => !document.querySelector('.sheet') && document.body.innerText.indexOf('Ждём ответа') >= 0", timeout=15000)
        cli.wait_for_function("() => document.body.innerText.indexOf('предлагает') >= 0", timeout=20000)
        cli.locator("[data-decline]").first.click()
        cli.wait_for_function("() => document.body.innerText.indexOf('Ищем') >= 0 || document.body.innerText.indexOf('машины') >= 0 || document.body.innerText.indexOf('предлагает') < 0", timeout=15000)
        drv.wait_for_function("() => document.body.innerText.indexOf('отказался') >= 0", timeout=20000)
        print("PATH_C_OK decline")
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

        # ----- no-response list (?wait=5) -----
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000, wait_q="?wait=5")
        cli.wait_for_function("() => document.body.innerText.indexOf('Все машины') >= 0 || document.body.innerText.indexOf('звоните напрямую') >= 0 || document.body.innerText.indexOf('пока нет') >= 0", timeout=20000)
        if cli.locator(".card-drv img").count():
            try: cli.locator(".card-drv img").first.evaluate("el => el.complete && el.naturalWidth > 0")
            except Exception: pass
            cli.wait_for_timeout(800)
        shots.append(shot(cli, "driver-list"))
        listing = cli.locator("#app").inner_text()
        if "123ABC02" not in listing and "06 01" not in listing and "700 091" not in listing and "77000910601" not in listing:
            raise SystemExit("test driver missing from list: " + listing[:400])
        ctxC.close(); brC.close()

        # ----- share state (standalone) + share sheet QR -----
        br, ctx, page = launch(p, extras="try{ localStorage.setItem('vg-installed','1'); }catch(e){}\n")
        goto(page, "?standalone=1")
        page.wait_for_selector("[data-role=driver]")
        close_city_if_open(page)
        page.wait_for_timeout(300)
        if not page.locator("#sharebtn").is_visible():
            raise SystemExit("share button hidden in standalone")
        if page.locator("#installbtn").is_visible():
            raise SystemExit("install button still visible in standalone")
        shots.append(shot(page, "installed-share"))
        page.locator("#sharebtn").click()
        page.wait_for_selector("#sh-qr svg, .qr-box svg", timeout=8000)
        shots.append(shot(page, "share-sheet-qr"))
        ctx.close(); br.close()

    print("E2E_OK", STAMP, "shots", len(shots))
    return shots


if __name__ == "__main__":
    main()
