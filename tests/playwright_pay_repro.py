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
        for sel in ("#plan-month", "#plan-year"):
            before = pg.evaluate("() => document.querySelector('.sheet .box').scrollHeight + '/' + innerHeight")
            pg.locator(sel).tap(); pg.wait_for_timeout(400)
            vis = pg.evaluate("""() => { const n=document.querySelector('#pay-soon'); if(!n) return 'no-note';
              const r=n.getBoundingClientRect(); return JSON.stringify({hidden:n.hidden, top:Math.round(r.top), bottom:Math.round(r.bottom), vh:innerHeight, disp:getComputedStyle(n).display}); }""")
            print(sel, "box/vh", before, "note", vis)
        pg.screenshot(path=f"{OUT}/{STAMP}-pay-{tag}-after-plan.png")
        print("ERRORS", json.dumps(errs, ensure_ascii=False)[:1500])
        print("SHEET_STILL_OPEN", pg.locator(".sheet").count())
        ctx.close(); br.close()
main(*sys.argv[1:])
