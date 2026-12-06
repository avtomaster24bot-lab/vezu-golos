#!/usr/bin/env python3
"""E2E t139u: driver offers, client declines, client cancels -> driver card/screen closes
without reload and stays gone after reload. Also: a new request from the same client device
auto-closes the previous open one. Тестополь-ВЕЗУ only."""
import os, sys, json
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
import playwright_offers_e2e as O
from playwright_e2e import BASE, launch, goto, close_overlays, fill_client_request, register_driver

O.STAMP = O.STAMP  # same stamp format
SHOTS = []
E.CLI_PHONE = __import__("vg_rand").phone()
DRV = ("+7 700 091 39 01", "T139S01", "/tmp/vg-stale-drv1.txt")


def shot(page, name):
    page.evaluate("() => window.scrollTo(0, 0)"); page.wait_for_timeout(150)
    path = os.path.join(O.OUT, f"{O.STAMP}-stale-{len(SHOTS)+1:02d}-{name}.png")
    __import__("vg_rand").screenshot(page, path)
    SHOTS.append(path); print("SHOT", path)


HIDE_ALERT = r"""
document.addEventListener('DOMContentLoaded', function(){ var st = document.createElement('style');
  st.textContent = '#vg-alert{display:none!important}'; document.head.appendChild(st); });
"""
_orig_stub = O.STUB


def driver_page(p, key):
    O.STUB = _orig_stub + HIDE_ALERT
    try:
        return O.driver_page(p, key)
    finally:
        O.STUB = _orig_stub


def has_card(page, rid):
    return page.evaluate("(r) => !!document.getElementById('rq-' + r)", rid)


def main():
    with sync_playwright() as p:
        phone, plate, f = DRV
        k = Path(f).read_text().strip() if Path(f).exists() else ""
        if not k:
            k = register_driver(p, phone=phone, plate=plate)
            Path(f).write_text(k); os.chmod(f, 0o600)
        print("BASE", BASE)
        brC, ctxC, cli = launch(p, extras=O.STUB)
        fill_client_request(cli, cargo="мебель", price=7000)
        close_overlays(cli)
        rid = O.req_id(cli); print("REQ", rid)
        bD, cD, drv = driver_page(p, k)

        # A) driver offers, client declines -> driver back on feed with declined banner on the card
        O.reset(cli, drv); O.offer(drv, rid, 8000)
        O.expect(drv, "drv", "отправлена клиенту"); O.expect(cli, "client", "водитель предлагает")
        O.reset(cli, drv); O.client_click(cli, 8000, False)
        O.expect(drv, "drv", "Клиент отказался от вашей цены")
        drv.wait_for_selector(f"#rq-{rid}", timeout=20000)
        shot(drv, "drv-declined-card")

        # B) client cancels -> card disappears without reload + «Заявка закрыта»
        O.reset(drv); O.client_cancel(cli)
        drv.wait_for_function("(r) => !document.getElementById('rq-' + r)", arg=rid, timeout=20000)
        O.expect(drv, "drv", "Заявка закрыта")
        shot(drv, "drv-closed-no-reload")
        drv.reload(); drv.wait_for_timeout(5000); close_overlays(drv)
        if has_card(drv, rid): raise SystemExit("card came back after reload")
        shot(drv, "drv-after-reload")
        print("CANCEL_DECLINED_OK")

        # C) driver waiting on «Ждём ответа» screen, client cancels -> screen closes
        cli.wait_for_timeout(1500)
        fill_client_request(cli, cargo="мебель", price=7000)
        close_overlays(cli); rid2 = O.req_id(cli); print("REQ2", rid2)
        drv.wait_for_selector(f"#rq-{rid2}", timeout=25000)
        O.reset(drv); O.offer(drv, rid2, 9000); O.expect(cli, "client", "водитель предлагает")
        shot(drv, "drv-waiting")
        O.reset(drv); O.client_cancel(cli)
        drv.wait_for_function("() => !document.getElementById('withdrawoff') && document.body.innerText.indexOf('Ждём ответа клиента') < 0", timeout=20000)
        O.expect(drv, "drv", "Заявка закрыта")
        if has_card(drv, rid2): raise SystemExit("card rid2 still shown")
        shot(drv, "drv-wait-closed")
        drv.reload(); drv.wait_for_timeout(5000); close_overlays(drv)
        if has_card(drv, rid2) or drv.locator("#withdrawoff").count(): raise SystemExit("rid2 came back after reload")
        print("CANCEL_WAITING_OK")

        # D) same client device: new request auto-closes the old open one (server)
        cli.wait_for_timeout(1500)
        fill_client_request(cli, cargo="мебель", price=7000)
        close_overlays(cli); rid3 = O.req_id(cli)
        drv.wait_for_selector(f"#rq-{rid3}", timeout=25000)
        dev = cli.evaluate("() => JSON.parse(localStorage.getItem('vg-dev'))")
        res = cli.evaluate("""async ([base, key, dev]) => {
          const c = window.VG_CFG || {};
          const r = await fetch(c.SUPABASE_URL + '/rest/v1/rpc/vg_create_request', {method:'POST',
            headers:{'apikey': c.SUPABASE_KEY, 'Content-Type':'application/json'},
            body: JSON.stringify({p_dev: dev, p_phone: '77000913900', p_tonnage: 500, p_city: 'Тестополь-ВЕЗУ', p_cargo: 'мебель', p_price: 7100})});
          return [r.status, await r.json()]; }""", [BASE, "", dev])
        print("NEW_REQ", res[0])
        rid4 = res[1].get("id")
        drv.wait_for_function("(r) => !document.getElementById('rq-' + r)", arg=rid3, timeout=20000)
        drv.wait_for_selector(f"#rq-{rid4}", timeout=20000)
        shot(drv, "drv-replaced")
        # tidy: cancel rid4 through the client app (reload picks it up)
        cli.reload(); cli.wait_for_timeout(4000); O.client_cancel(cli)
        print("ONE_OPEN_OK", rid3, "->", rid4)
        for b in (bD, brC): b.close()
    print("STALE_E2E_OK", O.STAMP, len(SHOTS))


if __name__ == "__main__":
    main()
