#!/usr/bin/env python3
"""E2E: repeated price offers — voice + toast on both sides every time.
client + driver1 + driver2 (Тестополь-ВЕЗУ only). speechSynthesis is stubbed and recorded."""
import os, sys, time, json
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
from playwright_e2e import BASE, launch, goto, close_overlays, fill_client_request, register_driver, _storage_key

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
E.CLI_PHONE = __import__("vg_rand").phone()
DRV = [("+7 700 091 37 01", "T137A02", "/tmp/vg-offers-drv1.txt"),
       ("+7 700 091 37 02", "T137B02", "/tmp/vg-offers-drv2.txt")]

STUB = r"""
(function(){
  window.__said = []; window.__toasts = [];
  var S = { speak: function(u){ window.__said.push(String(u && u.text || '')); }, cancel: function(){},
    getVoices: function(){ return /Firefox/.test(navigator.userAgent) ? [{lang:'ru-RU',name:'Russian',voiceURI:'ru-RU',localService:true,default:true}] : []; }, pause: function(){}, resume: function(){},
    speaking: false, pending: false, paused: false, addEventListener: function(){}, removeEventListener: function(){}, onvoiceschanged: null };
  try { Object.defineProperty(window, 'speechSynthesis', { value: S, configurable: true }); } catch(e) {}
  window.SpeechSynthesisUtterance = function(t){ this.text = t; };
  try { localStorage.removeItem('vg-muted'); } catch(e) {}
  new MutationObserver(function(ms){ ms.forEach(function(m){ m.addedNodes.forEach(function(n){
    if (n.nodeType === 1 && n.getAttribute('role') === 'status') window.__toasts.push(n.textContent);
  }); }); }).observe(document, { childList: true, subtree: true });
})();
"""
SHOTS = []


def shot(page, name):
    page.evaluate("() => window.scrollTo(0, 0)"); page.wait_for_timeout(150)
    path = os.path.join(OUT, f"{STAMP}-offers-{len(SHOTS)+1:02d}-{name}.png")
    __import__("vg_rand").screenshot(page, path)
    SHOTS.append(path); print("SHOT", path)


def reset(*pages):
    for p in pages:
        p.evaluate("() => { window.__said = []; window.__toasts = []; }")


def expect(page, who, substr, timeout=20000):
    js = """(s) => (window.__said||[]).some(t => t.indexOf(s) >= 0) && (window.__toasts||[]).some(t => t.indexOf(s) >= 0)"""
    try:
        page.wait_for_function(js, arg=substr, timeout=timeout)
    except Exception:
        st = page.evaluate("() => ({said: window.__said, toasts: window.__toasts})")
        raise SystemExit(f"[{who}] no voice+toast '{substr}': {json.dumps(st, ensure_ascii=False)}")
    print(f"OK {who}: voice+toast «{substr}»")


def driver_page(p, key):
    k = _storage_key(key)
    extras = STUB + "try{ localStorage.setItem('vg-key', JSON.stringify(%s)); localStorage.setItem('vg-role', JSON.stringify('driver')); }catch(e){}\n" % json.dumps(k)
    br, ctx, page = launch(p, extras=extras)
    goto(page); close_overlays(page); page.wait_for_timeout(1000)
    if page.locator("[data-role=driver]").count():
        page.locator("[data-role=driver]").click(); page.wait_for_timeout(800)
    close_overlays(page)
    return br, ctx, page


def offer(drv, rid, amount):
    close_overlays(drv)
    sel = "#reoffer" if drv.locator("#reoffer").count() else f"[data-counter='{rid}']"
    try:
        drv.wait_for_selector(sel, timeout=25000)
    except Exception:
        drv.screenshot(path=os.path.join(OUT, f"{STAMP}-offers-FAIL-driver.png"), full_page=True)
        raise SystemExit("driver has no offer button: " + drv.inner_text("body")[:600])
    drv.locator(sel).first.click()
    drv.wait_for_selector("#ctrp")
    drv.fill("#ctrp", str(amount))
    drv.locator("#ctrok").click()
    drv.wait_for_function("() => !document.querySelector('.sheet') && document.body.innerText.indexOf('Ждём ответа') >= 0", timeout=15000)


def offer_card_js(amount):
    return """(a) => [...document.querySelectorAll('.offer-card')].find(c => c.querySelector('h2').textContent.replace(/\\s/g,'').indexOf(a) >= 0)"""


def client_click(cli, amount, accept):
    cli.wait_for_function("(a) => [...document.querySelectorAll('.offer-card')].some(c => c.querySelector('h2').textContent.replace(/\\s/g,'').indexOf(a) >= 0)", arg=str(amount), timeout=20000)
    cli.evaluate("""([a, ok]) => { const c = [...document.querySelectorAll('.offer-card')].find(c => c.querySelector('h2').textContent.replace(/\\s/g,'').indexOf(a) >= 0);
      c.querySelector(ok ? '[data-agree]' : '[data-decline]').click(); }""", [str(amount), bool(accept)])


def req_id(cli):
    return cli.evaluate("() => { try { return JSON.parse(localStorage.getItem('vg-active-req')||'null').id; } catch(e){ return null; } }")


def client_cancel(cli):
    close_overlays(cli)
    if cli.locator("#cancelreq").count():
        cli.locator("#cancelreq").first.click()
        cli.wait_for_timeout(500)
        if cli.locator("[data-reason]").count():
            cli.locator("[data-reason]").first.click()
        if cli.locator("#cancok").count():
            cli.locator("#cancok").click()
        cli.wait_for_timeout(1500)


def main():
    with sync_playwright() as p:
        keys = []
        for phone, plate, f in DRV:
            k = Path(f).read_text().strip() if Path(f).exists() else ""
            if not k:
                k = register_driver(p, phone=phone, plate=plate)
                Path(f).write_text(k); os.chmod(f, 0o600)
            keys.append(k)
        print("BASE", BASE, "drivers", len(keys))

        brC, ctxC, cli = launch(p, extras=STUB)
        fill_client_request(cli, cargo="мебель", price=10000)
        close_overlays(cli)
        rid = req_id(cli)
        print("REQ", rid)
        b1, c1, d1 = driver_page(p, keys[0])
        b2, c2, d2 = driver_page(p, keys[1])
        shot(cli, "client-wait")

        # 1) offer 12000 -> both sides
        reset(cli, d1); offer(d1, rid, 12000)
        expect(d1, "drv1", "отправлена клиенту"); expect(cli, "client", "водитель предлагает")
        shot(cli, "client-offer1"); shot(d1, "drv1-offer1")
        # 2) decline
        reset(cli, d1); client_click(cli, 12000, False)
        expect(cli, "client", "Вы отказались"); expect(d1, "drv1", "Клиент отказался от вашей цены")
        shot(d1, "drv1-declined1")
        # 3) lower offer 9000
        reset(cli, d1); offer(d1, rid, 9000)
        expect(d1, "drv1", "отправлена клиенту"); expect(cli, "client", "водитель предлагает")
        # 4) decline again
        reset(cli, d1); client_click(cli, 9000, False)
        expect(cli, "client", "Вы отказались"); expect(d1, "drv1", "Клиент отказался от вашей цены")
        shot(cli, "client-declined2"); shot(d1, "drv1-declined2")
        # 5) higher offer 15000, then change pending to 14000
        reset(cli, d1); offer(d1, rid, 15000)
        expect(d1, "drv1", "отправлена клиенту"); expect(cli, "client", "водитель предлагает")
        reset(cli, d1); offer(d1, rid, 14000)
        expect(d1, "drv1", "Новая цена"); expect(cli, "client", "Водитель изменил цену")
        n = cli.locator(".offer-card").count()
        if n != 1: raise SystemExit("expected 1 offer card after reprice, got %d" % n)
        shot(d1, "drv1-reprice"); shot(cli, "client-reprice")
        # 6) second driver offers 13000
        reset(cli, d2); offer(d2, rid, 13000)
        expect(d2, "drv2", "отправлена клиенту"); expect(cli, "client", "водитель предлагает")
        cli.wait_for_function("() => document.querySelectorAll('.offer-card').length === 2", timeout=15000)
        shot(cli, "client-two-offers"); shot(d2, "drv2-offer")
        # 7) accept drv1 14000
        reset(cli, d1, d2); client_click(cli, 14000, True)
        expect(cli, "client", "Вы согласились"); expect(d1, "drv1", "Клиент согласился")
        expect(d2, "drv2", "Клиент отказался от вашей цены")
        shot(cli, "client-accepted"); shot(d1, "drv1-accepted"); shot(d2, "drv2-not-chosen")
        client_cancel(cli)
        print("FLOW_OK")

        # 8) 3-minute open (shortened via ?wait=) with repeated offers
        cli.wait_for_timeout(1500)
        fill_client_request(cli, cargo="мебель", price=10000, wait_q="?wait=40")
        close_overlays(cli)
        rid2 = req_id(cli)
        if rid2 == rid: raise SystemExit("second request not created")
        print("REQ2", rid2)
        for d in (d1, d2):
            d.evaluate("() => { const b = document.getElementById('tofeed'); if (b) b.click(); }")
        reset(cli, d1, d2)
        offer(d1, rid2, 11000); expect(cli, "client", "водитель предлагает")
        offer(d1, rid2, 10500); expect(cli, "client", "Водитель изменил цену")
        offer(d2, rid2, 12500)
        cli.wait_for_function("() => document.querySelectorAll('.offer-card').length === 2", timeout=15000)
        cli.wait_for_function("() => document.body.innerText.indexOf('звоните') >= 0 || document.body.innerText.indexOf('все машины') >= 0 || document.querySelectorAll('.card-drv:not(.offer-card)').length > 0", timeout=70000)
        cards = cli.locator(".offer-card").count()
        drivers = cli.locator(".card-drv:not(.offer-card)").count()
        print("OPEN_LIST offers", cards, "drivers", drivers)
        if cards != 2: raise SystemExit("open list offers != 2: %d" % cards)
        if drivers < 2: raise SystemExit("open list shows too few drivers: %d" % drivers)
        shot(cli, "client-open-all-drivers")
        # offer after open still announced
        reset(cli); offer(d2, rid2, 12000); expect(cli, "client", "Водитель изменил цену")
        shot(cli, "client-open-reprice")
        client_cancel(cli)
        print("OPEN_LIST_OK")
        for b in (b1, b2, brC): b.close()
    print("OFFERS_E2E_OK", STAMP, len(SHOTS))


if __name__ == "__main__":
    main()
