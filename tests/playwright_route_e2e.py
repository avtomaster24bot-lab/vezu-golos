#!/usr/bin/env python3
"""390px E2E: optional route (откуда/куда), km + approx price in confirm, driver map with 2 legs; request without route."""
import os, json, re, time, urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = os.environ.get("VG_BASE", "https://avtomaster24bot-lab.github.io/vezu-golos/").rstrip("/") + "/"
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
IMG = os.environ.get("VG_TEST_IMG", "/workspace/vezu-golos/tests/test-car.jpg")
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
CITY = "Тестополь-ВЕЗУ"
DRV_PHONE = __import__("vg_rand").phone()
CLI_PHONE = __import__("vg_rand").phone()
CLI_PHONE2 = __import__("vg_rand").phone()
TZ = ZoneInfo("Asia/Almaty")
os.makedirs(OUT, exist_ok=True)
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
CLIENT_GEO = {"latitude": 49.7783, "longitude": 73.1446}   # Караганда, Юго-Восток
CAR_GEO = {"latitude": 49.8460, "longitude": 73.0640}


def shot(page, name, full=True):
    path = os.path.join(OUT, f"{STAMP}-route-{name}.png")
    page.screenshot(path=path, full_page=full)
    print("SHOT", path)
    return path


def ls_init(extras=""):
    return """
      window.open = function(){ return null; };
      try{
        localStorage.setItem('vg-city', %s);
        localStorage.setItem('vg-city-prompted', '1');
        localStorage.setItem('vg-consent', JSON.stringify({v:'pd_v1', at:'2026-01-01T00:00:00.000Z'}));
        localStorage.setItem('vg-muted', '1');
        localStorage.setItem('vg-push-asked', '1');
      }catch(e){}
    """ % json.dumps(json.dumps(CITY)) + extras


def launch(p, geo, extras=""):
    br = p.chromium.launch(executable_path=CHROME, headless=True,
                           args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"])
    ctx = br.new_context(
        viewport={"width": 390, "height": 844}, device_scale_factor=2,
        is_mobile=True, has_touch=True, locale="ru-RU", service_workers="block",
        geolocation=geo, permissions=["geolocation"] if geo else [],
    )
    ctx.add_init_script(ls_init(extras))
    page = ctx.new_page()
    page.set_default_timeout(30000)
    page.on("dialog", lambda d: d.accept())
    page.on("pageerror", lambda e: print("PAGEERROR", e))
    return br, ctx, page


def goto(page, q=""):
    page.goto(BASE + q, wait_until="domcontentloaded")
    page.wait_for_timeout(600)


def close_overlays(page):
    for _ in range(3):
        if page.locator(".sheet [data-close]").count():
            page.locator(".sheet [data-close]").first.click()
            page.wait_for_timeout(200)
        else:
            break


def register_driver(p):
    br, ctx, page = launch(p, CAR_GEO)
    goto(page)
    page.wait_for_selector("[data-role=driver]")
    close_overlays(page)
    page.locator("[data-role=driver]").click()
    page.wait_for_selector("#dreg", timeout=20000)
    close_overlays(page)
    page.locator("#dreg").click()
    page.fill("#phone", DRV_PHONE)
    page.locator("#gonext").click()
    page.locator("#photo-gal").set_input_files(IMG)
    page.wait_for_selector("#phav img", timeout=10000)
    page.fill("#plate", "777RTE09")
    page.locator("#gonext").click()
    page.locator("[data-ton='5000']").click()
    page.locator("#cons").check()
    page.locator("#gosave").click()
    page.wait_for_function("() => document.body.innerText.indexOf('Заявки') >= 0 || document.body.innerText.indexOf('пока нет') >= 0", timeout=25000)
    key = page.evaluate("() => JSON.parse(localStorage.getItem('vg-key'))")
    ctx.close(); br.close()
    return key


def client_to_route(page):
    goto(page)
    page.wait_for_selector("[data-role=client], [data-ton]")
    close_overlays(page)
    if page.locator("[data-role=client]").count():
        page.locator("[data-role=client]").click()
    page.locator("[data-ton='1000']").click()
    page.locator("[data-cargo='мебель']").click()
    page.wait_for_selector("#rt-here")


def main():
    with sync_playwright() as p:
        # каждый прогон — свежий одобренный тестовый водитель (старый мог остаться с заявкой в работе)
        import vg_common_20261206 as C
        drv_key = C.make_driver(approve=True)["key"]
        print("driver ready")

        # ---- client with route ----
        br, ctx, cli = launch(p, CLIENT_GEO)
        client_to_route(cli)
        cli.wait_for_selector("#rt-cmap .leaflet-container", timeout=20000)
        shot(cli, "01-step")
        cli.locator("#rt-here").click()
        cli.wait_for_function("() => (document.getElementById('rt-from-q')||{}).value && document.getElementById('rt-from-q').value !== ''", timeout=20000)
        cli.fill("#rt-to-q", "Гоголя 51 Караганда")
        cli.wait_for_selector("#rt-to-sug .rt-opt", timeout=25000)
        cli.locator("#rt-to-sug .rt-opt").first.click()
        cli.wait_for_selector("#rt-km", timeout=25000)
        cli.wait_for_selector("#rt-cmap path.leaflet-interactive", timeout=10000)
        cli.wait_for_timeout(1500)
        km_txt = cli.inner_text("#rt-km"); est_txt = cli.inner_text("#rt-est")
        print("ROUTE", km_txt, est_txt)
        shot(cli, "02-picked")
        cli.locator("#rt-next").click()
        cli.wait_for_selector(".rt-estbtn")
        shot(cli, "03-price-suggest", full=False)
        cli.locator("[data-price='10000']").first.click()
        cli.fill("#phone", CLI_PHONE)
        cli.locator("#gosend").click()
        cli.wait_for_selector("#goconfirm")
        assert "км" in cli.inner_text(".summary"), cli.inner_text(".summary")
        assert cli.locator("#rt-estbox").count() == 1
        shot(cli, "04-confirm")
        cli.locator("#rt-useest").click()
        cli.wait_for_timeout(300)
        shot(cli, "05-confirm-est-applied")
        cli.locator("#goconfirm").click()
        cli.wait_for_selector("#clock, .offer-card", timeout=20000)
        req_id = cli.evaluate("() => (JSON.parse(localStorage.getItem('vg-active-req')||'null')||{}).id")
        print("REQ with route", req_id)

        # ---- driver sees map ----
        br2, ctx2, drv = launch(p, CAR_GEO, "try{localStorage.setItem('vg-key', %s);localStorage.setItem('vg-role','\"driver\"');}catch(e){}" % json.dumps(json.dumps(drv_key)))
        goto(drv)
        try:
            drv.wait_for_selector(".rt-box .leaflet-container", timeout=30000)
        except Exception:
            shot(drv, "debug-driver")
            print("APP", drv.inner_text("#app")[:600])
            raise
        drv.wait_for_function("() => { const b=document.querySelector('.rt-box [data-k=car]'); return b && /км/.test(b.textContent); }", timeout=40000)
        drv.wait_for_timeout(2500)
        n_lines = drv.locator(".rt-box path.leaflet-interactive").count()
        dashed = drv.locator(".rt-box path.leaflet-interactive[stroke-dasharray]").count()
        legend = drv.inner_text(".rt-box .rt-legend")
        print("DRIVER lines", n_lines, "dashed", dashed, "legend", legend.replace("\n", " | "))
        assert n_lines >= 2 and dashed >= 1
        # своя карточка по id заявки (в ленте Тестополя есть и другие тестовые заявки с маршрутом)
        card = drv.locator("article.card-drv").filter(has=drv.locator('[data-counter="%s"]' % req_id)).filter(has=drv.locator(".rt-box")).first
        card.scroll_into_view_if_needed()
        card.screenshot(path=os.path.join(OUT, f"{STAMP}-route-06-driver-card.png")); print("SHOT card")
        shot(drv, "07-driver-feed")
        links = drv.eval_on_selector_all(".rt-nav a", "a => a.map(x => x.href)")
        print("NAV", links)

        # ---- client without route ----
        br3, ctx3, cli2 = launch(p, None)
        client_to_route(cli2)
        cli2.locator("#rt-skip").click()
        cli2.wait_for_selector("#goprice")
        assert cli2.locator(".rt-estbtn").count() == 0
        cli2.locator("[data-price='5000']").first.click()
        cli2.fill("#phone", CLI_PHONE2)
        cli2.locator("#gosend").click()
        cli2.wait_for_selector("#goconfirm")
        assert "не указан" in cli2.inner_text(".summary")
        shot(cli2, "08-noroute-confirm")
        cli2.locator("#goconfirm").click()
        cli2.wait_for_selector("#clock, .offer-card", timeout=20000)
        req2 = cli2.evaluate("() => (JSON.parse(localStorage.getItem('vg-active-req')||'null')||{}).id")
        print("REQ without route", req2)
        shot(cli2, "09-noroute-wait", full=False)
        drv.wait_for_timeout(5000)
        shot(drv, "10-driver-feed-both")
        # driver takes the route request -> «В работе» card keeps the map
        drv.locator('[data-take-at="%s"]' % req_id).click()
        drv.wait_for_selector("#dodeliver", timeout=20000)
        drv.wait_for_selector(".rt-box .leaflet-container", timeout=20000)
        drv.wait_for_timeout(2000)
        shot(drv, "11-driver-taken")
        print("RESULT", json.dumps({"drv_key_len": len(drv_key or ""), "req_route": req_id, "req_noroute": req2, "km": km_txt, "est": est_txt, "legend": legend}))
        for c, b in ((ctx, br), (ctx2, br2), (ctx3, br3)):
            c.close(); b.close()


if __name__ == "__main__":
    main()
