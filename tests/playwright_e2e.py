#!/usr/bin/env python3
"""390px E2E: persist request across role switch/reopen, list offers, push test."""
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


def ls_init(extras=""):
    return """
      window.open = function(){ return null; };
      try{
        localStorage.setItem('vg-city', %s);
        localStorage.setItem('vg-city-prompted', '1');
        localStorage.setItem('vg-muted', '1');
      }catch(e){}
    """ % json.dumps(json.dumps(CITY)) + extras


def launch(p, extras=""):
    br = p.chromium.launch(executable_path=CHROME, headless=True,
                           args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"])
    ctx = br.new_context(
        viewport={"width": 390, "height": 844}, device_scale_factor=2,
        is_mobile=True, has_touch=True, locale="ru-RU", service_workers="block",
    )
    ctx.add_init_script(ls_init(extras))
    page = ctx.new_page()
    page.set_default_timeout(30000)
    page.on("dialog", lambda d: d.accept())
    return br, ctx, page


def goto(page, q=""):
    page.goto(BASE + q, wait_until="domcontentloaded")
    page.wait_for_timeout(500)


def close_overlays(page):
    if page.locator(".sheet").count() and page.locator(".sheet #citygo").count():
        page.locator(".sheet [data-close]").click()
        page.wait_for_timeout(200)
    if page.locator(".sheet #pushok").count():
        page.locator(".sheet [data-close]").click()
        page.wait_for_timeout(200)


def client_storage_extras(page):
    raw = page.evaluate("""() => {
      const o = {};
      for (const k of ['vg-dev','vg-active-req','vg-client-phone','vg-role','vg-city','vg-city-prompted','vg-muted','vg-seen-offers']) {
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


def open_driver(p, drv_key):
    extras = "try{ if(%r){ localStorage.setItem('vg-key', %r); localStorage.setItem('vg-role', %s);} }catch(e){}\n" % (
        drv_key, drv_key, json.dumps(json.dumps("driver"))
    )
    br, ctx, page = launch(p, extras=extras)
    goto(page)
    close_overlays(page)
    page.wait_for_timeout(800)
    if page.locator("[data-role=driver]").count() and page.locator("[data-take-at], [data-counter], .empty").count() == 0:
        page.locator("[data-role=driver]").click()
        page.wait_for_timeout(800)
    return br, ctx, page


def fill_client_request(cli, *, cargo="мебель", price=10000, wait_q=""):
    goto(cli, wait_q)
    close_overlays(cli)
    if cli.locator("[data-role=client]").count():
        cli.locator("[data-role=client]").click()
    cli.wait_for_selector("[data-ton='3000']")
    close_overlays(cli)
    # if an active request was restored, skip creating another
    if cli.locator("[data-agree], [data-decline], .clock").count():
        close_overlays(cli)
        return
    cli.locator("[data-ton='3000']").click()
    cli.wait_for_selector("[data-cargo]")
    cli.locator("[data-cargo='%s']" % cargo).click()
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


def driver_counter(drv, amount="12000"):
    drv.wait_for_selector("[data-counter]", timeout=20000)
    drv.locator("[data-counter]").first.click()
    drv.wait_for_selector("#ctrp")
    drv.fill("#ctrp", amount)
    drv.locator("#ctrok").click()
    drv.wait_for_function("() => !document.querySelector('.sheet') && document.body.innerText.indexOf('Ждём ответа') >= 0", timeout=15000)


def main():
    shots = []
    with sync_playwright() as p:
        # register driver
        br, ctx, page = launch(p)
        goto(page)
        page.wait_for_selector("[data-role=driver]")
        close_overlays(page)
        page.locator("[data-role=driver]").click()
        page.wait_for_selector("#dreg, [data-take-at], [data-counter], .empty", timeout=20000)
        close_overlays(page)
        if page.locator("#dreg").count():
            page.locator("#dreg").click()
        page.wait_for_selector("#phone", timeout=15000)
        page.fill("#phone", DRV_PHONE)
        page.locator("#gonext").click()
        page.wait_for_selector("#phav, label:has(#photo-gal)")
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
        page.wait_for_function("() => document.body.innerText.indexOf('Заявки') >= 0 || document.body.innerText.indexOf('пока нет') >= 0 || document.body.innerText.indexOf('Ошибка') >= 0", timeout=20000)
        if "Ошибка" in page.locator("#app").inner_text() and "Заявки" not in page.inner_text("body"):
            raise SystemExit("driver save failed: " + page.locator("#app").inner_text()[:400])
        drv_key = page.evaluate("() => localStorage.getItem('vg-key') || ''")
        ctx.close(); br.close()

        # ----- A: create → switch to driver → other context counters → banner → back to offer -----
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000)
        close_overlays(cli)
        # persist client token + subscribe a test push endpoint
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

        cli.locator("#sw-drv").click()
        cli.wait_for_timeout(800)
        close_overlays(cli)
        brD, ctxD, drv = open_driver(p, drv_key)
        driver_counter(drv, "12000")

        cli.wait_for_function("() => { const b=document.getElementById('reqban'); return b && !b.hidden && b.innerText.indexOf('предложен') >= 0; }", timeout=20000)
        shots.append(shot(cli, "banner-on-driver"))
        ban = cli.locator("#reqban").inner_text()
        if "1 предложен" not in ban and "предложение" not in ban:
            raise SystemExit("banner text unexpected: " + ban)

        cli.locator("#sw-cli").click()
        cli.wait_for_function("() => document.body.innerText.indexOf('предлагает') >= 0 && document.querySelector('[data-agree]')", timeout=20000)
        shots.append(shot(cli, "offer-after-role-switch"))
        extras = client_storage_extras(cli)
        ctxD.close(); brD.close()
        ctxC.close(); brC.close()

        # ----- B: close tab / reopen → offer still there -----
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

        # ----- C: sit on fallback list → offer appears on top -----
        brC, ctxC, cli = launch(p)
        fill_client_request(cli, cargo="мебель", price=10000, wait_q="?wait=5")
        cli.wait_for_function("() => document.body.innerText.indexOf('Все машины') >= 0 || document.body.innerText.indexOf('звоните напрямую') >= 0 || document.body.innerText.indexOf('пока нет') >= 0", timeout=20000)
        brD, ctxD, drv = open_driver(p, drv_key)
        # may see two open requests; take the latest card
        drv.wait_for_selector("[data-counter]", timeout=20000)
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
