#!/usr/bin/env python3
"""v50: шаг тоннажа помечает, какие машины есть; после заявки на 5 т — понятный текст и кнопки смены тоннажа.
Только «Тестополь-ВЕЗУ». Telegram не трогаем."""
import os, sys, json, secrets
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
import vg_common_20261206 as C

OUT = C.OUT
CITY = C.CITY

def ls_client():
    return """
      window.open=function(){return null};
      try{
        localStorage.setItem('vg-city', %s);
        localStorage.setItem('vg-city-prompted','1');
        localStorage.setItem('vg-consent', JSON.stringify({v:'pd_v1',at:'2026-01-01T00:00:00.000Z'}));
        localStorage.setItem('vg-muted','1');
        localStorage.setItem('vg-push-asked','1');
        localStorage.setItem('vg-role', JSON.stringify('client'));
        localStorage.setItem('vg-client-phone', JSON.stringify('+7 700 091 77 01'));
      }catch(e){}
    """ % json.dumps(json.dumps(CITY))

def main():
    with sync_playwright() as p:
        br, ctx, page = C.launch(p, ls_client())
        C.open_app(page)
        # go to tons if not there
        if page.locator("#sw-cli").count():
            try:
                page.locator("#sw-cli").click(timeout=3000)
            except Exception:
                pass
        page.wait_for_timeout(1500)
        # may be on role or tons
        if page.locator("text=Ищу перевозку").count() and "Какая" not in page.inner_text("body") and "тоннаж" not in page.inner_text("body").lower():
            # click role via data-role or Нужна перевозка
            if page.locator("[data-role=client]").count():
                page.locator("[data-role=client]").click()
            page.wait_for_timeout(1000)
        # wait for flags or hint
        page.wait_for_timeout(2000)
        body = page.inner_text("body")
        print("TONS_BODY", body[:400].replace("\n"," / "))
        C.shot(page, "v50-tons-step")
        page.screenshot(path=os.path.join(OUT, C.STAMP + "-v50-tons-step-mobile.png"))
        # pick 5t even if missing
        btn5 = page.locator("[data-ton='5000']")
        if btn5.count():
            print("FLAG_5T", btn5.inner_text().replace("\n"," | "))
            btn5.click()
        page.wait_for_timeout(800)
        # skip cargo/route/price quickly
        for _ in range(8):
            if page.locator("#goconfirm").count():
                break
            if page.locator("#gosend").count():
                ph = page.locator("#phone")
                if ph.count(): ph.fill("+7 700 091 77 01")
                page.locator("#gosend").click(); page.wait_for_timeout(800); continue
            if page.locator("[data-price-neg]").count():
                page.locator("[data-price-neg]").click(); page.wait_for_timeout(800); continue
            skip = page.locator("#skipcargo, #skiproute, text=Пропустить")
            if skip.count():
                skip.first.click(); page.wait_for_timeout(800); continue
            nxt = page.locator("#gocargo, #goprice, #gonext, text=Далее")
            if nxt.count():
                nxt.first.click(); page.wait_for_timeout(800); continue
            print("STUCK", page.inner_text("body")[:200].replace("\n"," / "))
            break
        if page.locator("#goconfirm").count():
            page.locator("#goconfirm").click()
            page.wait_for_timeout(3000)
        C.shot(page, "v50-sent-5t")
        page.screenshot(path=os.path.join(OUT, C.STAMP + "-v50-sent-5t-mobile.png"))
        txt = page.inner_text("#sent-ok") if page.locator("#sent-ok").count() else page.inner_text("body")
        print("SENT_OK", txt.replace("\n"," / ")[:400])
        # resend as 3t if button present
        b3 = page.locator("[data-resend-ton='3000']")
        if b3.count():
            b3.click(); page.wait_for_timeout(3000)
            C.shot(page, "v50-resent-3t")
            t2 = page.inner_text("#sent-ok") if page.locator("#sent-ok").count() else ""
            print("RESENT_OK", t2.replace("\n"," / ")[:300])
        # cancel leftover
        if page.locator("#cancelreq").count():
            page.locator("#cancelreq").click(); page.wait_for_timeout(800)
        br.close()

if __name__ == "__main__":
    main()
