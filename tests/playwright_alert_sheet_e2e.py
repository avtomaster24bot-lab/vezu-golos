"""Водитель открыл окно «Своя цена» — приходит новая заявка: голос звучит сразу,
всплывашка не закрывает кнопку «Предложить» и появляется после закрытия окна. Только Тестополь-ВЕЗУ."""
import os, sys, json, secrets
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
import vg_common_20261206 as C
from vg_rand import phone

STUB = """(() => { window.__said = [];
  const fake = { speaking:false, pending:false, paused:false, speak(u){ window.__said.push(u && u.text); }, cancel(){}, resume(){}, pause(){},
    getVoices(){ return /Firefox/.test(navigator.userAgent) ? [{lang:'ru-RU',name:'Russian',voiceURI:'ru-RU',localService:true,default:true}] : []; }, onvoiceschanged:null };
  Object.defineProperty(window, 'speechSynthesis', { value: fake, configurable: true });
  window.SpeechSynthesisUtterance = function(t){ this.text = t; };
  try { localStorage.removeItem('vg-muted'); } catch(e) {} })();"""


DEVS = {}


def req(price):
    dv = "cdtestqa" + secrets.token_hex(10)
    r = C.rpc("vg_create_request", {"p_dev": dv, "p_phone": phone("08"), "p_tonnage": 1000,
                                    "p_city": C.CITY, "p_cargo": "мебель", "p_price": price, "p_route": None})
    rid = r["id"] if isinstance(r, dict) else r
    DEVS[rid] = dv
    return rid


def main():
    d = C.make_driver(approve=True)
    r1 = req(6100)
    with sync_playwright() as p:
        br, ctx, drv = C.launch(p, C.driver_extra(d, "cdtestqa" + secrets.token_hex(8)) + STUB)
        C.open_app(drv)
        drv.wait_for_selector('[data-counter="%s"]' % r1, timeout=30000)
        drv.wait_for_timeout(2500)
        drv.locator("#app h1").click()
        for _ in range(3):
            if not drv.locator(".sheet, #vg-alert").count(): break
            drv.keyboard.press("Escape"); drv.wait_for_timeout(300)
            if drv.locator("#vg-alert [data-al-x]").count(): drv.locator("#vg-alert [data-al-x]").click()
        drv.locator('[data-counter="%s"]' % r1).click()
        drv.wait_for_selector("#ctrp")
        n0 = drv.evaluate("window.__said.length"); a0 = drv.evaluate("window.__vgAlerts||0")
        r2 = req(6200)
        try:
            drv.wait_for_function("(a) => (window.__vgAlerts||0) > a", arg=a0, timeout=25000)
            print("PATH_ALERT_WITH_SHEET_OK")
            drv.wait_for_function("(n) => window.__said.slice(n).some(x => /Новая заявка|Новых заявок/.test(x||''))", arg=n0, timeout=5000)
        except Exception:
            print("DBG", drv.evaluate("() => ({said: window.__said, alerts: window.__vgAlerts||0, sheet: !!document.querySelector('.sheet'), r2: !!document.getElementById('rq-%s'), body: document.body.innerText.slice(0,300)})" % r2))
            raise
        print("PATH_VOICE_WITH_SHEET_OK")
        assert drv.locator("#vg-alert").count() == 0, "popup covers the sheet"
        drv.locator("#ctrok").click(timeout=3000)  # кнопка доступна — ничего не перекрывает
        print("PATH_SHEET_BUTTON_FREE_OK")
        drv.fill("#ctrp", "6500"); drv.locator("#ctrok").click()
        drv.wait_for_function("() => !document.querySelector('.sheet')", timeout=15000)
        drv.wait_for_selector("#vg-alert", timeout=5000)
        print("PATH_POPUP_AFTER_SHEET_OK")
        C.shot(drv, "qa-alert-after-sheet-" + os.environ.get("VG_ENGINE", "chromium"))
        br.close()
    for rid in (r1, r2):
        try: C.rpc("vg_cancel_request", {"p_dev": DEVS[rid], "p_id": rid})
        except Exception: pass
    print("ALERT_SHEET_E2E_OK")


main()
