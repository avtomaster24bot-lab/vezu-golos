#!/usr/bin/env python3
"""390px E2E: driver profile phone edit; client confirm-before-send."""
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
WRONG_PHONE = "+7 700 000 11 11"
RIGHT_PHONE = "+7 700 091 06 01"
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
        localStorage.setItem('vg-consent', JSON.stringify({v:'pd_v1', at:'2026-01-01T00:00:00.000Z'}));
        localStorage.setItem('vg-muted', '1');
        localStorage.setItem('vg-push-asked', '1');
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
    for _ in range(3):
        if page.locator(".sheet #pushok, .sheet #citygo, .sheet [data-close]").count():
            if page.locator(".sheet [data-close]").count():
                page.locator(".sheet [data-close]").first.click()
                page.wait_for_timeout(200)
            else:
                break
        else:
            break


def cfg():
    text = Path("/workspace/vezu-golos/config.js").read_text()
    return {
        "url": re.search(r"SUPABASE_URL:\s*'([^']+)'", text).group(1),
        "key": re.search(r"SUPABASE_KEY:\s*'([^']+)'", text).group(1),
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


def register_driver(p, phone):
    br, ctx, page = launch(p)
    goto(page)
    page.wait_for_selector("[data-role=driver]")
    close_overlays(page)
    page.locator("[data-role=driver]").click()
    # #profbtn lives in the header always — do not treat it as "already registered".
    page.wait_for_selector("#dreg, [data-take-at], [data-counter], .empty, #dodeliver, #gosave", timeout=20000)
    close_overlays(page)
    if page.locator("#dreg").count() or page.locator("#phone").count() or page.locator("#gosave").count():
        if page.locator("#dreg").count():
            page.locator("#dreg").click()
        page.wait_for_selector("#phone", timeout=15000)
        page.fill("#phone", phone)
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
        page.wait_for_function(
            "() => document.body.innerText.indexOf('Заявки') >= 0 || document.body.innerText.indexOf('пока нет') >= 0 || document.body.innerText.indexOf('работе') >= 0",
            timeout=20000,
        )
        if "Ошибка" in page.locator("#app").inner_text() and "Заявки" not in page.inner_text("body"):
            raise SystemExit("driver save failed: " + page.locator("#app").inner_text()[:400])
    # ensure profile button is visible in driver mode
    page.wait_for_function("() => { const b=document.getElementById('profbtn'); return b && !b.hidden; }", timeout=15000)
    # Return the raw localStorage string (already JSON-encoded by the app's ls()).
    stored = page.evaluate("() => localStorage.getItem('vg-key') || ''")
    ctx.close(); br.close()
    return stored


def fill_to_confirm(cli, phone=CLI_PHONE, cargo="мебель", price=10000, wait_q=""):
    goto(cli, wait_q)
    close_overlays(cli)
    if cli.locator("[data-role=client]").count():
        cli.locator("[data-role=client]").click()
    close_overlays(cli)
    cli.wait_for_selector("[data-ton='3000']")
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
    cli.wait_for_selector("#phone")
    cli.fill("#phone", phone)
    cli.locator("#gosend").click()
    cli.wait_for_selector("#goconfirm", timeout=15000)
    close_overlays(cli)


def main():
    shots = []
    with sync_playwright() as p:
        stored_key = register_driver(p, WRONG_PHONE)
        if not stored_key:
            raise SystemExit("missing driver key")
        try:
            drv_key = json.loads(stored_key)
        except Exception:
            drv_key = stored_key
        print("DRV_KEY_LEN", len(drv_key or ""))

        # Restore the exact localStorage value the app wrote.
        extras = (
            "try{ localStorage.setItem('vg-key', %s); localStorage.setItem('vg-role', %s);}catch(e){}\n"
            % (json.dumps(stored_key), json.dumps(json.dumps("driver")))
        )
        brD, ctxD, drv = launch(p, extras=extras)
        goto(drv)
        close_overlays(drv)
        drv.wait_for_timeout(800)
        if drv.locator("[data-role=driver]").count() and drv.locator("#profbtn").count() and not drv.locator("#profbtn").is_visible():
            drv.locator("[data-role=driver]").click()
            drv.wait_for_timeout(800)
        close_overlays(drv)
        drv.wait_for_function("() => { const b=document.getElementById('profbtn'); return b && !b.hidden; }", timeout=20000)
        drv.locator("#profbtn").click()
        try:
            drv.wait_for_selector("#saveprof", timeout=15000)
        except Exception:
            shot(drv, "debug-profile-open")
            raise SystemExit("profile did not open: " + drv.inner_text("body")[:800])
        pre = (drv.input_value("#phone") or "").replace("\xa0", " ")
        if "700 000 11 11" not in pre and "77000001111" not in pre.replace(" ", ""):
            raise SystemExit("wrong phone not prefilled: " + pre + " / " + drv.inner_text("#app")[:400])
        drv.fill("#phone", RIGHT_PHONE)
        drv.locator("#saveprof").click()
        drv.wait_for_function(
            "() => !!(document.getElementById('profsaved') || (document.querySelector('#app .err') && document.querySelector('#app .err').innerText))",
            timeout=20000,
        )
        if drv.locator("#app .err").count() and not drv.locator("#profsaved").count():
            raise SystemExit("profile save failed: " + drv.locator("#app").inner_text()[:400])
        if not drv.locator("#profsaved").count():
            raise SystemExit("profile save did not confirm: " + drv.locator("#app").inner_text()[:400])
        # stay on / reopen profile for the screenshot
        if drv.locator("#saveprof").count() == 0:
            drv.locator("#profbtn").click()
            drv.wait_for_selector("#saveprof")
        shots.append(shot(drv, "driver-profile"))
        print("PATH_DRIVER_PROFILE_OK")

        # confirm via RPC that phone updated (same key, no duplicate)
        st, me = rpc("vg_me", {"p_key": drv_key})
        print("VG_ME", st, (me or {}).get("phone") if isinstance(me, dict) else me)
        if not (isinstance(me, dict) and me.get("phone") == "77000910601"):
            raise SystemExit("vg_me phone not updated: " + str(me))
        ctxD.close(); brD.close()

        # client confirm summary, then send
        brC, ctxC, cli = launch(p)
        fill_to_confirm(cli, phone=CLI_PHONE, cargo="мебель", price=10000, wait_q="?wait=5")
        text = cli.inner_text("#app")
        need = ["3 т", "мебель", "10 000", "700 091 06 02"]
        missing = [x for x in need if x not in text.replace("\xa0", " ")]
        # ton label is «До 3 тонн»
        if "мебель" not in text.lower() or "700 091 06 02" not in text.replace("\xa0", " "):
            raise SystemExit("summary missing fields: " + text[:800])
        if "10 000" not in text and "10000" not in text.replace(" ", ""):
            raise SystemExit("summary missing price: " + text[:800])
        if cli.locator("#goconfirm").count() == 0:
            raise SystemExit("missing confirm button")
        shots.append(shot(cli, "client-confirm"))
        print("PATH_CLIENT_CONFIRM_OK")
        cli.locator("#goconfirm").click()
        cli.wait_for_selector(".clock", timeout=15000)
        print("PATH_CLIENT_SENT_OK")

        # wait for fallback list — driver new phone must appear
        cli.wait_for_function(
            "() => document.body.innerText.indexOf('Все машины') >= 0 || document.body.innerText.indexOf('звоните напрямую') >= 0 || document.body.innerText.indexOf('пока нет') >= 0",
            timeout=20000,
        )
        list_text = cli.inner_text("body")
        if "700 091 06 01" not in list_text.replace("\xa0", " "):
            # give one poll cycle
            cli.wait_for_timeout(5000)
            list_text = cli.inner_text("body")
        if "700 091 06 01" not in list_text.replace("\xa0", " "):
            raise SystemExit("fallback list missing new driver phone: " + list_text[:800])
        if "700 000 11 11" in list_text.replace("\xa0", " "):
            raise SystemExit("fallback list still shows old wrong phone")
        shots.append(shot(cli, "fallback-new-phone"))
        print("PATH_FALLBACK_NEW_PHONE_OK")
        ctxC.close(); brC.close()

    print("E2E_OK", STAMP, "shots", len(shots))
    return shots


if __name__ == "__main__":
    main()
