#!/usr/bin/env python3
"""t144u E2E: client opts in to Telegram (vgc_) on «Ищем машину», driver (other device) offers a price,
client accepts — vg-push sends to the client's chat. Chat id 0 does not exist: nobody receives anything."""
import os, sys, json, re, time
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_alerts_e2e as A  # robust goto + webhook helper
import playwright_e2e as E

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
CHAT = 0


def shot(page, name):
    path = os.path.join(OUT, f"{STAMP}-clientalerts-{name}.png")
    page.screenshot(path=path, full_page=False)
    print("SHOT", path)
    return path


def upd(text):
    return {"update_id": int(time.time()), "message": {"message_id": 1, "date": int(time.time()),
            "chat": {"id": CHAT, "type": "private"}, "from": {"id": CHAT, "is_bot": False, "first_name": "E2E"}, "text": text}}


def cb(data):
    return {"update_id": int(time.time()) + 1, "callback_query": {"id": "e2e", "from": {"id": CHAT},
            "message": {"message_id": 1, "chat": {"id": CHAT, "type": "private"}}, "data": data}}


def main():
    out = {}
    with sync_playwright() as p:
        brC, ctxC, cli = E.launch(p)
        E.fill_client_request(cli, cargo="мебель", price=8100)
        rid = cli.evaluate("() => JSON.parse(localStorage.getItem('vg-active-req')||'null').id")
        dev = cli.evaluate("() => JSON.parse(localStorage.getItem('vg-dev')||'null')")
        out["request_id"] = rid
        E.close_overlays(cli)
        cli.wait_for_selector("#client-alerts [data-tgc-link]", timeout=15000)
        cli.wait_for_function("() => /start=vgc_[a-f0-9]{32}$/.test(document.querySelector('[data-tgc-link]').getAttribute('href'))", timeout=15000)
        href = cli.locator("[data-tgc-link]").get_attribute("href")
        shot(cli, "wait-telegram-button")
        tok = re.search(r"vgc_([a-f0-9]{32})", href).group(1)
        assert A.tg_webhook(upd("/start vgc_" + tok)) == 200
        st = E.rpc("vg_tgc_status", {"p_dev": dev})[1]
        assert st["linked"] and st["notify"], st
        print("PATH_TGC_BIND_OK", st)
        assert A.tg_webhook(upd("/start vgc_" + tok)) == 200  # повтор той же ссылки — не сработает, статус не меняется
        assert A.tg_webhook(upd("/stop")) == 200
        st = E.rpc("vg_tgc_status", {"p_dev": dev})[1]
        assert st["linked"] and not st["notify"], st
        print("PATH_TGC_STOP_OK", st)
        assert A.tg_webhook(cb("vgtgc:on")) == 200
        st = E.rpc("vg_tgc_status", {"p_dev": dev})[1]
        assert st["notify"], st
        print("PATH_TGC_ON_OK", st)
        cli.reload(); E.close_overlays(cli)
        cli.wait_for_selector("#tgc-on", timeout=20000)
        shot(cli, "wait-telegram-on")
        print("PATH_TGC_UI_ON_OK")

        # Водитель (другое устройство) предлагает свою цену на эту заявку
        brD, ctxD, drv = A.open_driver(p)
        card = "#rq-%s" % rid
        drv.wait_for_selector(card + " [data-counter]", timeout=30000)
        if drv.locator("#vg-alert [data-al-x]").count():
            drv.locator("#vg-alert [data-al-x]").click()
        drv.locator(card + " [data-counter]").click()
        drv.wait_for_selector("#ctrp"); drv.fill("#ctrp", "9200"); drv.locator("#ctrok").click()
        cli.wait_for_selector("[data-agree]", timeout=30000)
        shot(cli, "client-offer")
        print("PATH_OFFER_SEEN_OK")
        time.sleep(4)
        # снова включаем (после отправки в несуществующий чат 0 бот выключил ответы) и клиент соглашается
        A.tg_webhook(cb("vgtgc:on"))
        cli.locator("[data-agree]").first.click()
        cli.wait_for_function("() => document.body.innerText.indexOf('в работе') >= 0 || document.body.innerText.indexOf('едет') >= 0", timeout=30000)
        time.sleep(5)
        print("PATH_ACCEPT_OK")
        # убираем тестовую работу
        try:
            E.close_overlays(cli)
            if cli.locator("#cancelreq").count():
                cli.locator("#cancelreq").click(); cli.wait_for_timeout(800)
                cli.locator(".sheet [data-reason]").first.click()
                cli.locator("#cancok").click()
                cli.wait_for_timeout(1500)
            st = E.rpc("vg_driver_active", {"p_key": A.DRV_KEY})[1]
            if st and st.get("status") in ("taken", "delivered"):
                E.rpc("vg_cancel_job", {"p_dev": None, "p_key": A.DRV_KEY, "p_id": rid, "p_reason": "тест E2E"})
        except Exception as e:
            print("cleanup", e)
        ctxD.close(); brD.close(); ctxC.close(); brC.close()
    Path("/tmp/vg-clientalerts-e2e.json").write_text(json.dumps(out))
    print("CLIENTALERTS_E2E_OK", STAMP, out)


if __name__ == "__main__":
    main()
