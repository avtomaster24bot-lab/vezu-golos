#!/usr/bin/env python3
"""390px E2E: persist request, in-work lifecycle, rating, driver-cancel reopen, push."""
import os, json, re, urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = os.environ.get("VG_BASE", "https://avtomaster24bot-lab.github.io/vezu-golos/").rstrip("/") + "/"
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots")
IMG = os.environ.get("VG_TEST_IMG", "/workspace/vezu-golos/tests/test-car.jpg")
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
CITY = "Тестополь-ВЕЗУ"
import random as _rnd
# Случайные телефоны: фиксированные номера ломали повторные прогоны (phone_taken / чужая модерация).
DRV_PHONE = "+7 700 09%d %02d %02d" % (_rnd.randint(1, 9), _rnd.randint(0, 99), _rnd.randint(0, 99))
CLI_PHONE = "+7 700 08%d %02d %02d" % (_rnd.randint(1, 9), _rnd.randint(0, 99), _rnd.randint(0, 99))
TZ = ZoneInfo("Asia/Almaty")
os.makedirs(OUT, exist_ok=True)
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")


def shot(page, name, full=True):
    path = os.path.join(OUT, f"{STAMP}-{name}.png")
    try:
        page.screenshot(path=path, full_page=full)
    except Exception as e:  # Firefox: длинная лента > 32767px — снимаем только экран
        if not full or "32767" not in str(e):
            raise
        page.screenshot(path=path, full_page=False)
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


ANDROID_CHROME_UA = "Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
ANDROID_FF_UA = "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0"
ENGINE = os.environ.get("VG_ENGINE", "chromium")  # VG_ENGINE=firefox — тот же сценарий на движке Firefox


def launch(p, extras=""):
    if ENGINE == "firefox":
        br = p.firefox.launch(headless=True)
        ctx = br.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, has_touch=True,
                             locale="ru-RU", service_workers="block", user_agent=ANDROID_FF_UA)
    else:
        br = p.chromium.launch(executable_path=CHROME, headless=True,
                               args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"])
        ctx = br.new_context(
            viewport={"width": 390, "height": 844}, device_scale_factor=2,
            is_mobile=True, has_touch=True, locale="ru-RU", service_workers="block", user_agent=ANDROID_CHROME_UA,
        )
    ctx.add_init_script(ls_init(extras))
    page = ctx.new_page()
    page.set_default_timeout(30000)
    page.on("dialog", lambda d: d.accept())
    return br, ctx, page


def goto(page, q=""):
    url = BASE + q
    last = None
    for attempt in range(3):
        try:
            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_timeout(500)
            return
        except Exception as e:
            last = e
            page.wait_for_timeout(1000 * (attempt + 1))
    raise last


def close_overlays(page):
    for _ in range(3):
        if page.locator(".sheet #pushok, .sheet #citygo, .sheet [data-close]").count():
            if page.locator(".sheet [data-close]").count():
                page.locator(".sheet [data-close]").first.click()
                page.wait_for_timeout(200)
            else:
                break
        else:
            break


def client_storage_extras(page):
    raw = page.evaluate("""() => {
      const o = {};
      for (const k of ['vg-dev','vg-active-req','vg-client-phone','vg-role','vg-city','vg-city-prompted','vg-muted','vg-seen-offers','vg-push-asked','vg-consent']) {
        o[k] = localStorage.getItem(k);
      }
      return o;
    }""")
    lines = []
    for k, v in (raw or {}).items():
        if v is None:
            continue
        lines.append("try{ localStorage.setItem(%s, %s); }catch(e){}" % (json.dumps(k), json.dumps(v)))
    return "\n".join(lines) + "\n"


def _storage_key(v):
    if not v:
        return ""
    if isinstance(v, str) and len(v) >= 2 and v[0] == '"' and v[-1] == '"':
        try:
            return json.loads(v)
        except Exception:
            pass
    return v


def open_driver(p, drv_key):
    key = _storage_key(drv_key)
    extras = (
        "try{ if(%s){ localStorage.setItem('vg-key', JSON.stringify(%s)); localStorage.setItem('vg-role', JSON.stringify('driver'));} }catch(e){}\n"
        % (json.dumps(bool(key)), json.dumps(key))
    )

    br, ctx, page = launch(p, extras=extras)
    goto(page)
    close_overlays(page)
    page.wait_for_timeout(800)
    if page.locator("[data-role=driver]").count() and page.locator("[data-take-at], [data-counter], .empty, #dodeliver, #cancelreq").count() == 0:
        page.locator("[data-role=driver]").click()
        page.wait_for_timeout(800)
    close_overlays(page)
    return br, ctx, page


def fill_client_request(cli, *, cargo="мебель", price=10000, wait_q=""):
    goto(cli, wait_q)
    close_overlays(cli)
    # дождаться первого экрана (в Firefox на живом сайте выбор роли рисуется не сразу)
    cli.wait_for_selector("[data-role=client], [data-ton='3000'], [data-agree], [data-decline], .clock, #dodone, #dodeliver", timeout=30000)
    close_overlays(cli)
    if cli.locator("[data-role=client]").count():
        cli.locator("[data-role=client]").click()
    close_overlays(cli)
    if cli.locator("[data-agree], [data-decline], .clock, #dodone, #dodeliver").count() and not cli.locator("[data-ton='3000']").count():
        return
    try:
        cli.wait_for_selector("[data-ton='3000']")
    except Exception:
        print("FILL_DEBUG", cli.url, cli.inner_text("body")[:700].replace("\n", " / "))
        raise
    if cli.locator("#dodone, [data-star], .clock, [data-agree]").count() and "в работе" in cli.inner_text("body").lower():
        return
    cli.locator("[data-ton='3000']").click()
    cli.wait_for_selector("[data-cargo]")
    cli.locator("[data-cargo='%s']" % cargo).click()
    cli.wait_for_selector("#rt-skip, #rt-next, #price, [data-price], [data-price-neg]", timeout=15000)
    if cli.locator("#rt-skip").count() and not cli.locator("#price, [data-price], [data-price-neg]").count():
        cli.locator("#rt-skip").click()
    cli.wait_for_selector("#price, [data-price], [data-price-neg]")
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
    if cli.locator("#goconfirm").count() or cli.locator("#fixreq").count():
        cli.wait_for_selector("#goconfirm")
        cli.locator("#goconfirm").click()
    close_overlays(cli)
    cli.wait_for_selector(".clock", timeout=15000)
    close_overlays(cli)


def cfg():
    text = Path("/workspace/vezu-golos/config.js").read_text()
    return {
        "url": re.search(r"SUPABASE_URL:\s*'([^']+)'", text).group(1),
        "key": re.search(r"SUPABASE_KEY:\s*'([^']+)'", text).group(1),
        "push": re.search(r"PUSH_FN:\s*'([^']+)'", text).group(1),
    }


def rpc(fn, args):
    c = cfg()
    req = urllib.request.Request(
        c["url"].rstrip("/") + "/rest/v1/rpc/" + fn,
        data=json.dumps(args).encode(),
        headers={"apikey": c["key"], "Authorization": "Bearer " + c["key"], "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.status, json.loads(r.read().decode() or "null")


def push_test_send():
    c = cfg()
    req = urllib.request.Request(
        c["push"],
        data=json.dumps({"test_send": True, "endpoint": "https://example.invalid/vg-test"}).encode(),
        headers={
            "apikey": c["key"], "Authorization": "Bearer " + c["key"],
            "Content-Type": "application/json", "Origin": "https://avtomaster24bot-lab.github.io",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.status, json.loads(r.read().decode())


def active_rid(page):
    return page.evaluate("() => { try { return (JSON.parse(localStorage.getItem('vg-active-req')||'null')||{}).id || null; } catch(e){ return null; } }")


def driver_counter(drv, amount="12000", rid=None):
    # rid — id своей заявки: в ленте Тестополя бывают чужие тестовые заявки, .first мог попасть не туда
    sel = '[data-counter="%s"]' % rid if rid else "[data-counter]"
    close_overlays(drv)
    drv.wait_for_selector(sel, timeout=20000)
    close_overlays(drv)
    drv.locator(sel).first.click()
    drv.wait_for_selector("#ctrp")
    drv.fill("#ctrp", amount)
    drv.locator("#ctrok").click()
    drv.wait_for_function("() => !document.querySelector('.sheet') && document.body.innerText.indexOf('Ждём ответа') >= 0", timeout=15000)


def register_driver(p, phone=None, plate=None):
    """По умолчанию — быстрый тестовый водитель через RPC (случайный телефон, фото, одобрение админом).
    VG_UI_REGISTER=1 — пройти регистрацию через интерфейс (останется на модерации)."""
    if not os.environ.get("VG_UI_REGISTER"):
        import vg_common_20261206 as C
        return json.dumps(C.make_driver(approve=True, plate=plate)["key"])
    return register_driver_ui(p, phone, plate)


def register_driver_ui(p, phone=None, plate=None):
    phone = phone or DRV_PHONE
    plate = plate or "123ABC02"
    br, ctx, page = launch(p)
    goto(page)
    page.wait_for_selector("[data-role=driver]")
    close_overlays(page)
    page.locator("[data-role=driver]").click()
    page.wait_for_selector("#dreg, [data-take-at], [data-counter], .empty, #dodeliver", timeout=20000)
    close_overlays(page)
    if page.locator("#dreg").count():
        page.locator("#dreg").click()
    if page.locator("#phone").count():
        page.wait_for_selector("#phone", timeout=15000)
        page.fill("#phone", phone)
        page.locator("#gonext").click()
        page.wait_for_selector("#phav, label:has(#photo-gal)")
        page.locator("#photo-gal").set_input_files(IMG)
        page.wait_for_selector("#phav img", timeout=10000)
        if page.locator("#plate").count():
            page.fill("#plate", plate)
        page.locator("#gonext").click()
        page.wait_for_selector("[data-ton='3000']")
        page.locator("[data-ton='3000']").click()
        page.wait_for_selector("#cons")
        page.locator("#cons").check()
        page.locator("#gosave").click()
        page.wait_for_function("() => document.body.innerText.indexOf('Заявки') >= 0 || document.body.innerText.indexOf('пока нет') >= 0 || document.body.innerText.indexOf('проверке') >= 0 || document.body.innerText.indexOf('Ошибка') >= 0 || document.body.innerText.indexOf('работе') >= 0", timeout=20000)
        if "Ошибка" in page.locator("#app").inner_text() and "Заявки" not in page.inner_text("body"):
            raise SystemExit("driver save failed: " + page.locator("#app").inner_text()[:400])
    drv_key = page.evaluate("() => localStorage.getItem('vg-key') || ''")
    ctx.close(); br.close()
    return drv_key


def main():
    shots = []
    with sync_playwright() as p:
        drv_key = register_driver(p)

        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000)
        close_overlays(cli)
        dev = cli.evaluate("() => { try { return JSON.parse(localStorage.getItem('vg-dev')||'null'); } catch(e){ return null; } }")
        if not dev:
            raise SystemExit("missing vg-dev after create")
        st, sub = rpc("vg_push_upsert", {
            "p_dev": dev, "p_key": None,
            "p_endpoint": "https://example.invalid/vg-e2e-" + STAMP,
            "p_p256dh": "BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            "p_auth": "dGVzdGF1dGhieXRlcw",
            "p_city": CITY,
        })
        print("PUSH_SUB", st, (sub or {}).get("ok"))
        if not (sub and sub.get("ok")):
            raise SystemExit("push upsert failed: " + str(sub))
        pst, pres = push_test_send()
        print("PUSH_SEND", pst, pres)
        if not (pres and pres.get("ok") and pres.get("signed") and pres.get("test")):
            raise SystemExit("push test_send failed: " + str(pres))

        # role switch + banner + offer
        cli.locator("#sw-drv").click()
        cli.wait_for_timeout(800)
        close_overlays(cli)
        brD, ctxD, drv = open_driver(p, drv_key)
        driver_counter(drv, "12000", active_rid(cli))
        try:
            cli.wait_for_function("() => { const b=document.getElementById('reqban'); return b && !b.hidden && b.innerText.indexOf('предложен') >= 0; }", timeout=20000)
        except Exception:
            cli.screenshot(path="/tmp/e2e-fail-cli.png"); drv.screenshot(path="/tmp/e2e-fail-drv.png")
            print("REQBAN", cli.evaluate("() => { const b=document.getElementById('reqban'); return b ? [b.hidden, b.innerText] : null }"))
            raise
        shots.append(shot(cli, "banner-on-driver"))
        cli.locator("#sw-cli").click()
        cli.wait_for_function("() => document.body.innerText.indexOf('предлагает') >= 0 && document.querySelector('[data-agree]')", timeout=20000)
        shots.append(shot(cli, "offer-after-role-switch"))
        cli.locator("[data-agree]").first.click()
        cli.wait_for_function("() => document.body.innerText.indexOf('работе') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0", timeout=20000)
        drv.wait_for_function("() => document.body.innerText.indexOf('работе') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0", timeout=20000)
        shots.append(shot(cli, "in-work-client"))
        print("PATH_MATCH_OK")

        # deliver → confirm → rate
        close_overlays(drv)
        drv.locator("#dodeliver").click()
        drv.wait_for_function("() => document.body.innerText.indexOf('подтвержд') >= 0", timeout=15000)
        cli.wait_for_function("() => document.body.innerText.indexOf('подтвердите') >= 0 || document.querySelector('#dodone')", timeout=20000)
        shots.append(shot(cli, "confirm-delivery"))
        cli.locator("#dodone").click()
        cli.wait_for_selector("[data-star='5']", timeout=15000)
        cli.locator("[data-star='5']").click()
        cli.wait_for_function("() => document.body.innerText.indexOf('Ваша оценка') >= 0 || document.body.innerText.indexOf('выполнена') >= 0", timeout=15000)
        drv.wait_for_function("() => document.body.innerText.indexOf('выполнена') >= 0 || document.body.innerText.indexOf('подтвердил') >= 0", timeout=20000)
        shots.append(shot(cli, "done-rated"))
        print("PATH_DONE_RATED_OK")
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

        # driver cancel reopens
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000)
        brD, ctxD, drv = open_driver(p, drv_key)
        close_overlays(drv)
        if drv.locator("#tofeed").count():
            drv.locator("#tofeed").click()
            drv.wait_for_timeout(600)
        close_overlays(drv)
        drv.wait_for_selector("[data-take-at]", timeout=20000)
        drv.locator("[data-take-at]").first.click()
        drv.wait_for_function("() => document.body.innerText.indexOf('работе') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0", timeout=15000)
        cli.wait_for_function("() => document.body.innerText.indexOf('работе') >= 0 || document.body.innerText.indexOf('Позвонить') >= 0", timeout=20000)
        close_overlays(drv)
        drv.locator("#cancelreq").click()
        drv.wait_for_selector("[data-reason]")
        drv.locator("[data-reason='Не договорились']").click()
        drv.locator("#cancok").click()
        drv.wait_for_function("() => document.body.innerText.indexOf('Заявки') >= 0 || document.body.innerText.indexOf('открыта') >= 0", timeout=15000)
        cli.wait_for_function("() => document.body.innerText.indexOf('отменил') >= 0 || document.querySelector('#rebroadcast')", timeout=20000)
        print("PATH_DRIVER_CANCEL_REOPEN_OK")
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

        # reopen after offer: new request, counter, close, reopen
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000)
        brD, ctxD, drv = open_driver(p, drv_key)
        driver_counter(drv, "12000", active_rid(cli))
        cli.wait_for_function("() => document.body.innerText.indexOf('предлагает') >= 0 || (document.getElementById('reqban') && document.getElementById('reqban').innerText.indexOf('предложен')>=0)", timeout=20000)
        extras = client_storage_extras(cli)
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()
        brC, ctxC, cli = launch(p, extras=extras)
        goto(cli)
        close_overlays(cli)
        cli.wait_for_function("() => document.body.innerText.indexOf('предлагает') >= 0 || (document.getElementById('reqban') && !document.getElementById('reqban').hidden)", timeout=20000)
        if cli.locator("#reqban").count() and cli.locator("#reqban").is_visible() and cli.locator("[data-agree]").count() == 0:
            cli.locator("#reqban").click()
        cli.wait_for_selector("[data-agree]", timeout=20000)
        shots.append(shot(cli, "offer-after-reopen"))
        print("PATH_REOPEN_OK")
        ctxC.close(); brC.close()

        # fallback list gets the offer
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000, wait_q="?wait=5")
        cli.wait_for_function("() => document.body.innerText.indexOf('Все машины') >= 0 || document.body.innerText.indexOf('звоните напрямую') >= 0 || document.body.innerText.indexOf('пока нет') >= 0", timeout=20000)
        brD, ctxD, drv = open_driver(p, drv_key)
        close_overlays(drv)
        drv.wait_for_selector("[data-counter]", timeout=20000)
        # if in-work leftover, this would fail — previous cancel/reopen should have left an open offer, not in-work
        if drv.locator("#dodeliver").count():
            raise SystemExit("driver still in work during list test: " + drv.locator("#app").inner_text()[:400])
        drv.locator("[data-counter]").first.click()
        drv.wait_for_selector("#ctrp")
        drv.fill("#ctrp", "12000")
        drv.locator("#ctrok").click()
        drv.wait_for_function("() => !document.querySelector('.sheet') && document.body.innerText.indexOf('Ждём ответа') >= 0", timeout=15000)
        cli.wait_for_function("() => document.body.innerText.indexOf('предлагает') >= 0 && document.querySelector('[data-agree],[data-decline]')", timeout=20000)
        shots.append(shot(cli, "offer-on-fallback-list"))
        print("PATH_LIST_OK")
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

    print("E2E_OK", STAMP, "shots", len(shots))
    return shots


if __name__ == "__main__":
    main()
