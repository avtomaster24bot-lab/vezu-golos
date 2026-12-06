#!/usr/bin/env python3
"""Android UA: кнопки окна «Оплатить сервис» на живом сайте, ошибки консоли, видимость реакции."""
import os, sys, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright
import playwright_e2e as E
from playwright_sub_e2e import open_profile, PLATE, PHONE
STAMP = datetime.now(ZoneInfo("Asia/Almaty")).strftime("%Y%m%d-%H%M")
OUT = "/workspace/vezu-golos/tests/screenshots/live"
UA = "Mozilla/5.0 (Linux; Android 13; SM-A536B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"

def main(tag="pay-repro", sw="block"):
    with sync_playwright() as p:
        key = E.register_driver(p, phone=PHONE, plate=PLATE)
        br = p.chromium.launch(executable_path=E.CHROME, headless=True, args=["--no-sandbox"])
        ctx = br.new_context(viewport={"width": 360, "height": 740}, device_scale_factor=2, is_mobile=True, has_touch=True,
                             locale="ru-RU", user_agent=UA, service_workers=sw)
        k = E._storage_key(key)
        ctx.add_init_script(E.ls_init("try{localStorage.setItem('vg-key',JSON.stringify(%s));localStorage.setItem('vg-role',JSON.stringify('driver'));}catch(e){}" % json.dumps(k)))
        pg = ctx.new_page(); errs = []
        pg.on("console", lambda m: errs.append(("console." + m.type, m.text)) if m.type in ("error", "warning") else None)
        pg.on("pageerror", lambda e: errs.append(("pageerror", str(e))))
        E.goto(pg); E.close_overlays(pg); pg.wait_for_timeout(1000)
        if pg.locator("[data-role=driver]").count() and not pg.locator("#profbtn:visible").count():
            pg.locator("[data-role=driver]").click(); pg.wait_for_timeout(800)
        open_profile(pg)
        pg.locator("#paysvc").tap(); pg.wait_for_selector(".sheet", timeout=8000)
        pg.screenshot(path=f"{OUT}/{STAMP}-pay-{tag}-open.png")
        import urllib.parse
        for sel, want in (("#plan-month", "1 месяц (10 000 ₸)"), ("#plan-year", "1 год (95 000 ₸)")):
            a = pg.locator(sel)
            h = a.get_attribute("href"); tg = a.get_attribute("target")
            txt = urllib.parse.unquote(h.split("text=", 1)[1])
            assert h.startswith("https://wa.me/77714105797?text="), h
            assert tg == "_blank" and want in txt and PLATE in txt and "Телефон:" in txt and "Имя:" in txt, txt
            print(sel, "OK href/target/text:", txt.replace("\n", " | "))
        # реальное нажатие: новая вкладка на wa.me
        with ctx.expect_page(timeout=8000) as newp:
            pg.locator("#plan-year").tap()
        np_ = newp.value; print("NEW_TAB_URL", np_.url[:60])
        np_.close()
        pg.wait_for_timeout(800)
        pg.screenshot(path=f"{OUT}/{STAMP}-pay-{tag}-after-tap.png")
        pg.locator("#pay-copy-month").tap(); pg.wait_for_timeout(500)
        print("TOAST", pg.locator("[role=status]").all_inner_texts())
        print("ERRORS", json.dumps(errs, ensure_ascii=False)[:1500])
        print("SHEET_STILL_OPEN", pg.locator(".sheet").count())
        ctx.close(); br.close()
main(*sys.argv[1:])
