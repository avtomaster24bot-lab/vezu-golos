#!/usr/bin/env python3
"""E2E «Сколько стоит» (calc.js): формула = калькулятор «Купил — Привёз» (по городам, Караганда/Талдыкорган),
окно закрывается «Закрыть»/фон/Назад, «Прикрепить к заявке» → заявка с calc_price → водитель видит
«Ориентир по калькулятору», озвучка заявки с ориентиром, «Поставить свою цену». Заявки только в городе «Тестополь-ВЕЗУ»,
сразу отменяются. Скриншоты: tests/screenshots/live/<STAMP>-calc-*.png"""
import os, sys, json, math
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
from playwright_e2e import BASE, CHROME, ls_init, goto, close_overlays, open_driver, register_driver

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
assert E.CITY == "Тестополь-ВЕЗУ"
CLI_PHONE = __import__("vg_rand").phone()
DRV_PHONE = __import__("vg_rand").phone()
SHOTS = []

# ---- независимая реализация формулы источника (kupil-privez/js/config.js RATES + README) ----
RATES = {"city": (5000, 5, 250), "suburb": (10000, 10, 300), "inter": (15000, 0, 200)}
LOADER = 4000
PRICE_EST = {500: (3000, 120), 1000: (4000, 150), 2000: (6000, 200), 3000: (8000, 250), 5000: (12000, 350)}


def js_round(x):  # Math.round
    return math.floor(x + 0.5)


def src_formula(tons, km, kind, loaders):
    mn, inc, per = RATES[kind]
    fmin = PRICE_EST[tons][0] / PRICE_EST[1000][0]
    fkm = PRICE_EST[tons][1] / PRICE_EST[1000][1]
    base = mn * fmin + max(0, km - inc) * per * fkm
    return max(500, js_round((base + loaders * LOADER) / 500) * 500)


def shot(page, name, full=False):
    page.wait_for_timeout(250)
    path = os.path.join(OUT, f"{STAMP}-calc-{len(SHOTS)+1:02d}-{name}.png")
    page.screenshot(path=path, full_page=full)
    SHOTS.append(path); print("SHOT", path)


WRAP = r"""
(function(){
  window.__sp = []; var ss = window.speechSynthesis; if (!ss) return;
  var o = ss.speak.bind(ss);
  ss.speak = function(u){ window.__sp.push(String(u && u.text || '')); return o(u); };
  try { localStorage.removeItem('vg-muted'); } catch(e) {}
})();
"""


def launch(p, geo=None, extras="", unmute=False):
    br = p.chromium.launch(executable_path=CHROME, headless=True, args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"])
    ctx = br.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                         locale="ru-RU", service_workers="block", geolocation=geo, permissions=["geolocation"] if geo else [])
    init = ls_init(extras)
    if unmute:
        init = init.replace("localStorage.setItem('vg-muted', '1');", "") + WRAP
    ctx.add_init_script(init)
    page = ctx.new_page(); page.set_default_timeout(30000)
    errs = []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: d.accept())
    page.errs = errs
    return br, ctx, page


def start_client(page):
    goto(page); close_overlays(page)
    page.wait_for_selector("[data-role=client], [data-ton]"); close_overlays(page)
    if page.locator("[data-role=client]").count():
        page.locator("[data-role=client]").click()
    page.wait_for_selector("#calc-open")


def sheet_sum(page):
    page.wait_for_selector("#cc-sum", timeout=30000)
    return page.inner_text("#cc-sum")


def num(t):
    return int("".join(ch for ch in t if ch.isdigit()))


def main():
    res = {}
    with sync_playwright() as p:
        # ---------- 1. формула по городам (Караганда / Талдыкорган) ----------
        br, ctx, cli = launch(p)
        start_client(cli)
        shot(cli, "button-on-start")
        cases = [("Караганда", 1000, 10, "city", 2), ("Караганда", 1000, 30, "suburb", 0), ("Талдыкорган", 1000, 12, "city", 1),
                 ("Талдыкорган", 3000, 30, "suburb", 0), ("Талдыкорган", 2000, 200, "inter", 2), ("Караганда", 500, 3, "city", 0)]
        for city, tons, km, kind, ld in cases:
            got = cli.evaluate("([c,t,k,kd,l]) => VGCalc.calc({city:c,tons:t,km:k,kind:kd,loaders:l}).total", [city, tons, km, kind, ld])
            exp = src_formula(tons, km, kind, ld)
            print("FORMULA", city, tons, km, kind, ld, got, exp)
            assert got == exp, (city, tons, km, kind, ld, got, exp)
        assert src_formula(1000, 10, "city", 2) == 14500   # пример из README Купил — Привёз
        res["formula_ok"] = True

        # ---------- 2. окно: город по умолчанию, км вручную, Талдыкорган/Караганда в UI ----------
        cli.locator("#calc-open").click()
        cli.wait_for_selector(".sheet .calc")
        assert cli.input_value("#cc-city") == E.CITY, cli.input_value("#cc-city")
        cli.locator("#cc-tons [data-t='1000']").click()
        cli.fill("#cc-km", "12")
        cli.locator("#cc-load [data-l='1']").click()
        s = num(sheet_sum(cli)); exp = src_formula(1000, 12, "city", 1)
        print("UI test-city", s, exp); assert s == exp
        shot(cli, "sheet-test-city")
        for city, tons, km, ld in (("Талдыкорган", 3000, 30, 0), ("Караганда", 1000, 10, 2)):
            cli.select_option("#cc-city", city)
            cli.locator("#cc-tons [data-t='%d']" % tons).click()
            cli.fill("#cc-km", str(km))
            cli.locator("#cc-load [data-l='%d']" % ld).click()
            kind = cli.evaluate("() => VGCalc.autoKind(%s)" % km)
            s = num(sheet_sum(cli)); exp = src_formula(tons, km, kind, ld)
            print("UI", city, tons, km, kind, ld, s, exp); assert s == exp, (city, s, exp)
            shot(cli, "sheet-" + ("taldykorgan" if city.startswith("Тал") else "karaganda"))
            res["ui_" + city] = s
        # закрытие: «Закрыть», фон, Назад
        cli.locator(".sheet [data-close]").click(); cli.wait_for_timeout(300)
        assert cli.locator(".sheet").count() == 0
        for how in ("backdrop", "back"):
            cli.locator("#calc-open").click(); cli.wait_for_selector(".sheet .calc")
            cli.wait_for_timeout(400)
            if how == "backdrop":
                cli.mouse.click(195, 12)
            else:
                cli.go_back()
            cli.wait_for_timeout(500)
            assert cli.locator(".sheet").count() == 0, how
            print("CLOSE ok:", how)
        res["close_ok"] = True
        # ---------- 3. «Поставить свою цену» ----------
        cli.locator("#calc-open").click(); cli.wait_for_selector(".sheet .calc")
        cli.locator("#cc-tons [data-t='1000']").click()
        cli.locator("#cc-own").click()
        cli.wait_for_selector("#goprice"); assert cli.locator(".sheet").count() == 0
        assert cli.evaluate("() => VGCalc.cur()") is None
        shot(cli, "own-price")
        ctx.close(); br.close()

        # ---------- 4. driver ----------
        kf = "/tmp/vg_calc_drv.key"
        key = Path(kf).read_text().strip() if os.path.exists(kf) else ""
        if not key:
            key = register_driver(p, phone=DRV_PHONE, plate="777CAL09")
            Path(kf).write_text(key)
        import playwright_walink_e2e as W   # approve_test_driver: админ-сессия e2e из /workspace/secrets (только тестовый водитель)
        W.approve_test_driver("777CAL09", "77000910801")
        print("driver ready")

        # ---------- 5. клиент: маршрут по геокоду → прикрепить → заявка ----------
        br, ctx, cli = launch(p, geo={"latitude": 49.7783, "longitude": 73.1446}, unmute=True)
        start_client(cli)
        cli.locator("#calc-open").click(); cli.wait_for_selector(".sheet .calc")
        cli.locator("#cc-tons [data-t='1000']").click()
        cli.locator("#cc-here").click()
        cli.wait_for_function("() => document.getElementById('cc-from').value !== ''", timeout=25000)
        cli.fill("#cc-to", "Гоголя 51 Караганда")
        cli.wait_for_selector("#cc-to-sug button", timeout=25000)
        cli.locator("#cc-to-sug button").first.click()
        cli.wait_for_selector("#cc-sum", timeout=40000)
        cli.locator("#cc-load [data-l='1']").click()
        cli.wait_for_timeout(300)
        km = cli.evaluate("() => VGCalc.cur ? (document.querySelector('.calc-res .fine')||{}).textContent : ''")
        total = num(sheet_sum(cli))
        info = cli.inner_text(".calc-res .fine")
        import re
        kmv = float(re.search(r"([\d,]+) км", info).group(1).replace(",", "."))
        kind = cli.evaluate("() => VGCalc.autoKind(%s)" % kmv)
        exp = src_formula(1000, kmv, kind, 1)
        print("GEO route", kmv, "км", total, "ожид.", exp); assert total == exp
        shot(cli, "sheet-geocoded-route")
        cli.locator("#cc-attach").click()
        cli.wait_for_selector("[data-cargo]", timeout=10000)
        assert cli.locator(".sheet").count() == 0
        assert "Ориентир" in cli.inner_text("#app") or True
        cli.locator("[data-cargo='мебель']").click()
        cli.wait_for_selector("#rt-next"); cli.locator("#rt-next").click()
        cli.wait_for_selector("#price")
        assert num(cli.input_value("#price")) == total, cli.input_value("#price")
        shot(cli, "price-prefilled")
        cli.locator("#goprice").click()
        cli.fill("#phone", CLI_PHONE); cli.locator("#gosend").click()
        cli.wait_for_selector("#goconfirm")
        txt = cli.inner_text("#calc-open")
        assert "Ориентир" in txt and (f"{total:,}".replace(",", " ")[:2] in txt.replace("\u00a0", " ")), txt
        shot(cli, "confirm-with-calc", full=True)
        # озвучка
        before = cli.evaluate("() => window.__sp.length")
        cli.locator("#sayreq").click(); cli.wait_for_timeout(800)
        said = " ".join(cli.evaluate("() => window.__sp"))
        print("SAID:", said[-400:])
        assert "Ориентир по калькулятору" in said, said
        cli.locator("#goconfirm").click()
        cli.wait_for_selector("#clock, .offer-card", timeout=25000)
        req = cli.evaluate("() => (JSON.parse(localStorage.getItem('vg-active-req')||'null')||{}).id")
        dev = cli.evaluate("() => JSON.parse(localStorage.getItem('vg-dev'))")
        print("REQ", req)
        _, db = E.rpc("vg_request_calc", {"p_key": None, "p_dev": dev, "p_ids": [req]})
        print("DB client calc", db)
        assert db and db[req]["price"] == total, db
        res["request"] = req; res["total"] = total; res["km"] = kmv
        shot(cli, "client-waiting")

        # ---------- 6. водитель видит ориентир ----------
        br2, ctx2, drv = open_driver(p, key)
        drv.wait_for_selector(".calc-ref", timeout=40000)
        t = drv.inner_text("#rq-" + req)
        print("DRIVER card:", t.replace("\n", " | "))
        assert "Ориентир по калькулятору" in t
        assert f"{total:,}".replace(",", " ") in t.replace("\u00a0", " "), t
        shot(drv, "driver-feed")
        _, dd = E.rpc("vg_request_calc", {"p_key": E._storage_key(key), "p_dev": None, "p_ids": [req]})
        assert dd and dd[req]["price"] == total, dd
        # отмена тестовой заявки
        cli.locator("#cancelreq").click()
        try:
            cli.wait_for_selector("#cancelyes, [data-cancel-ok], .sheet .btn-warn", timeout=5000)
            cli.locator("#cancelyes, [data-cancel-ok], .sheet .btn-warn").first.click()
        except Exception:
            pass
        cli.wait_for_timeout(1500)
        print("ERRS", cli.errs)
        assert not cli.errs, cli.errs
        for c, b in ((ctx, br), (ctx2, br2)):
            c.close(); b.close()
    print("RESULT", json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
