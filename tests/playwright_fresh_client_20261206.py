#!/usr/bin/env python3
"""Чистый первый запуск клиента (без предустановленных localStorage): согласие → город → тоннаж → телефон → отправка.
Город — только «Тестополь-ВЕЗУ». Печатает консольные ошибки и сеть."""
import os, sys, json
from playwright.sync_api import sync_playwright
BASE = os.environ.get("VG_BASE", "https://avtomaster24bot-lab.github.io/vezu-golos/")
OUT = "/workspace/vezu-golos/tests/screenshots/live"; os.makedirs(OUT, exist_ok=True)
UA = {"android": "Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      "win": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"}
mode = sys.argv[1] if len(sys.argv) > 1 else "android"
scenario = sys.argv[2] if len(sys.argv) > 2 else "ok"   # ok | offline | nodrivers
with sync_playwright() as p:
    br = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--no-sandbox"])
    mobile = mode == "android"
    ctx = br.new_context(viewport={"width": 390 if mobile else 1280, "height": 844 if mobile else 800}, is_mobile=mobile, has_touch=mobile,
                         locale="ru-RU", user_agent=UA[mode], service_workers="block")
    ctx.add_init_script("window.open=function(){return null};")
    pg = ctx.new_page(); pg.set_default_timeout(15000)
    pg.on("console", lambda m: print("CONSOLE", m.type, m.text[:200]) if m.type in ("error", "warning") else None)
    pg.on("pageerror", lambda e: print("PAGEERROR", str(e)[:300]))
    pg.on("response", lambda r: print("NET", r.status, r.url.split("/rpc/")[-1][:60]) if "/rpc/" in r.url and "vg_create" in r.url or r.status >= 400 else None)
    if scenario == "offline":
        pg.route("**/rpc/vg_create_request", lambda r: r.abort())
    if scenario == "nodrivers":
        pg.route("**/rpc/vg_create_request", lambda r: r.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"},
                 body=json.dumps({"id": "11111111-2222-3333-4444-555555555555", "created_at": __import__("datetime").datetime.utcnow().isoformat() + "Z", "status": "open", "drivers": 0, "tg": 0})))
    pg.goto(BASE, wait_until="domcontentloaded"); pg.wait_for_timeout(1500)
    n = [0]
    def snap(t):
        n[0] += 1; pg.screenshot(path=f"{OUT}/fresh-{mode}-{n[0]:02d}-{t}.png"); print("STEP", n[0], t, "|", pg.inner_text("body")[:160].replace("\n", " / "))
    snap("open")
    pg.wait_for_timeout(500)
    pg.check("#vg-pd-cb"); pg.click("#vg-pd-go"); pg.wait_for_timeout(1500); snap("after-consent")
    pg.fill("#cityother", "Тестополь-ВЕЗУ"); pg.click("#citygo"); pg.wait_for_timeout(800); snap("city-set")
    pg.click("#sw-cli"); pg.wait_for_timeout(1000); snap("client-clicked")
    for _ in range(3):
        c = pg.query_selector(".sheet [data-close]")
        if c: c.click(); pg.wait_for_timeout(500)
    pg.click("text=До 1 тонны"); pg.wait_for_timeout(800); snap("tons")
    for step in range(8):
        if pg.query_selector("#goconfirm"):
            pg.click("#goconfirm"); pg.wait_for_timeout(3000); snap("sent-" + scenario)
            print("SENT_OK_TEXT", (pg.query_selector("#sent-ok") or {}) and pg.inner_text("#sent-ok"))
            print("SEND_ERR_TEXT", pg.inner_text("#send-err") if pg.query_selector("#send-err") else None)
            print("CONFIRM_BTN_VISIBLE", pg.is_visible("#goconfirm") if pg.query_selector("#goconfirm") else False); break
        ph = pg.query_selector("#phone")
        if ph:
            ph.fill("+7 700 081 23 45")
            pg.click("#gosend"); pg.wait_for_timeout(1000); snap("confirm"); continue
        if pg.query_selector("[data-price-neg]"):
            pg.click("[data-price-neg]"); pg.wait_for_timeout(900); snap("price"); continue
        nxt = pg.query_selector("text=Пропустить") or pg.query_selector("text=Далее")
        if not nxt: print("STUCK", [b.inner_text()[:30] for b in pg.query_selector_all("button")]); break
        nxt.click(); pg.wait_for_timeout(900); snap("step%d" % step)
    print("LS", pg.evaluate("Object.keys(localStorage)"))
    br.close()
