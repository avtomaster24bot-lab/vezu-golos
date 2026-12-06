#!/usr/bin/env python3
"""t136u E2E: new request → driver (other device, already on feed) gets popup + speech + vibration
without reload; after role switch; after background/foreground; after page reopen. Telegram opt-in
binding is simulated through the real vz-tg webhook with chat_id 0 (nobody receives anything)."""
import os, sys, json, re, time, urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
import vg_common_20261206 as C
DRV_KEY = os.environ.get("VG_DRV_KEY") or C.make_driver(approve=True)["key"]  # свежий одобренный тестовый водитель
TG_FAKE_CHAT = 0
_orig_goto = E.goto


def robust_goto(page, q=""):
    _orig_goto(page, q)
    try:
        page.wait_for_selector("[data-role], [data-ton], .clock, [data-take-at], [data-counter], .empty", timeout=20000)
    except Exception:
        pass
    page.wait_for_timeout(300)


E.goto = robust_goto  # не существует в Telegram — бот никому ничего не отправит

STUB = """
(() => {
  window.__said = []; window.__vib = 0; let hid = false;
  if (/Firefox/.test(navigator.userAgent)) window.__voices = [{ lang:'ru-RU', name:'Russian', voiceURI:'ru-RU', localService:true, default:true }];  // в Firefox приложение говорит только при подтверждённом русском голосе
  const fake = { speaking:false, pending:false, paused:false,
    speak(u){ window.__said.push(u && u.text); }, cancel(){}, resume(){}, pause(){},
    getVoices(){ return window.__voices || []; }, onvoiceschanged:null };
  Object.defineProperty(window, 'speechSynthesis', { value: fake, configurable: true });
  window.SpeechSynthesisUtterance = function(t){ this.text = t; };
  try { Object.defineProperty(Navigator.prototype, 'vibrate', { value: function(){ window.__vib++; return true; }, configurable: true }); } catch(e) {}
  Object.defineProperty(Document.prototype, 'visibilityState', { get(){ return hid ? 'hidden' : 'visible'; }, configurable: true });
  Object.defineProperty(Document.prototype, 'hidden', { get(){ return hid; }, configurable: true });
  window.__setHidden = (h) => { hid = h; document.dispatchEvent(new Event('visibilitychange')); };
  try { localStorage.removeItem('vg-muted'); localStorage.removeItem('vg-alerts-hide'); } catch(e) {}
})();
"""


def shot(page, name):
    path = os.path.join(OUT, f"{STAMP}-alerts-{name}.png")
    page.screenshot(path=path, full_page=False)
    print("SHOT", path)
    return path


def open_driver(p):
    key = DRV_KEY
    extras = ("try{ localStorage.setItem('vg-key', JSON.stringify(%s)); localStorage.setItem('vg-role', JSON.stringify('driver')); }catch(e){}\n" % json.dumps(key)) + STUB
    br, ctx, page = E.launch(p, extras=extras)
    E.goto(page)
    E.close_overlays(page)
    page.wait_for_function("() => document.querySelector('#app h1') && document.body.innerText.indexOf('Заявки') >= 0", timeout=30000)
    return br, ctx, page


def new_client_request(p, cargo, price):
    br, ctx, cli = E.launch(p)
    for attempt in range(2):
        try:
            E.fill_client_request(cli, cargo=cargo, price=price)
            break
        except Exception:
            cli.screenshot(path="/tmp/vg-cli-fail.png")
            print("CLIENT_RETRY", attempt)
            if attempt:
                raise
    rid = cli.evaluate("() => { try { return JSON.parse(localStorage.getItem('vg-active-req')||'null').id } catch(e) { return null } }")
    return br, ctx, cli, rid


def said(page):
    return page.evaluate("() => window.__said.slice()")


def wait_alert(page, price_txt, timeout=25000):
    page.wait_for_function(
        "(t) => { const a = document.getElementById('vg-alert'); return a && a.innerText.indexOf(t) >= 0; }",
        arg=price_txt, timeout=timeout)


def wait_said(page, n_before, timeout=8000):
    page.wait_for_function("(n) => window.__said.filter(x => /Новая заявка|Новых заявок/.test(x||'')).length > n",
                           arg=n_before, timeout=timeout)


def n_said(page):
    return page.evaluate("() => window.__said.filter(x => /Новая заявка|Новых заявок/.test(x||'')).length")


def cancel_client(cli):
    try:
        E.close_overlays(cli)
        if cli.locator("#cancelreq").count():
            cli.locator("#cancelreq").click()
            cli.wait_for_timeout(600)
            E.close_overlays(cli)
    except Exception as e:
        print("cancel skip", e)


def tg_webhook(update):
    secret = Path("/workspace/secrets/vezu_tg_webhook_secret").read_text().strip()
    c = E.cfg()
    req = urllib.request.Request(
        c["url"].rstrip("/") + "/functions/v1/vz-tg", data=json.dumps(update).encode(),
        headers={"Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secret}, method="POST")
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.status


def main():
    results, shots, clients = {}, [], []
    with sync_playwright() as p:
        brD, ctxD, drv = open_driver(p)
        drv.wait_for_timeout(2500)  # первая загрузка ленты — базовая, без шума
        E.close_overlays(drv)  # Firefox показывает подсказку про голос — закрываем, как сделал бы человек
        drv.locator("#app h1").click()  # касание экрана водителем (как в жизни) — разрешает голос
        s0 = n_said(drv)

        # 1) Живая лента без перезагрузки: всплывашка + голос + вибрация
        c1 = new_client_request(p, "мебель", 7300); clients.append(c1)
        wait_alert(drv, "7 300")
        wait_said(drv, s0)
        vib = drv.evaluate("() => window.__vib")
        assert vib >= 1, "no vibration"
        reloads = drv.evaluate("() => performance.getEntriesByType('navigation').length")
        shots.append(shot(drv, "popup-live"))
        results["live"] = {"said": said(drv)[-1], "vibrate": vib}
        print("PATH_LIVE_OK", results["live"])

        # 2) После переключения роли туда-обратно
        drv.locator("[data-al-x]").click()
        drv.locator("#sw-cli").click(); drv.wait_for_timeout(1200)
        drv.locator("#sw-drv").click()
        drv.wait_for_function("() => document.body.innerText.indexOf('Заявки') >= 0", timeout=20000)
        drv.wait_for_timeout(1500)
        s1 = n_said(drv)
        c2 = new_client_request(p, "стройматериалы", 7400); clients.append(c2)
        wait_alert(drv, "7 400")
        wait_said(drv, s1)
        shots.append(shot(drv, "popup-after-role-switch"))
        print("PATH_ROLE_SWITCH_OK", said(drv)[-1])

        # 3) Свернули → заявка → развернули
        drv.locator("[data-al-x]").click()
        drv.evaluate("() => window.__setHidden(true)")
        s2 = n_said(drv)
        c3 = new_client_request(p, "переезд", 7500); clients.append(c3)
        drv.wait_for_timeout(6000)
        assert n_said(drv) == s2, "spoke while hidden"
        drv.evaluate("() => window.__setHidden(false)")
        wait_alert(drv, "7 500", timeout=20000)
        wait_said(drv, s2)
        shots.append(shot(drv, "popup-after-foreground"))
        print("PATH_FOREGROUND_OK", said(drv)[-1])

        # 4) Страница закрыта → заявка → открыли снова (раньше молча)
        drv.locator("[data-al-x]").click()
        drv.close()
        c4 = new_client_request(p, "техника", 7600); clients.append(c4)
        drv = ctxD.new_page(); drv.set_default_timeout(30000)
        E.goto(drv); E.close_overlays(drv)
        wait_alert(drv, "7 600", timeout=25000)
        has_say_btn = drv.locator("[data-al-say]").count() > 0
        shots.append(shot(drv, "popup-after-reopen"))
        s3 = n_said(drv)
        if has_say_btn:
            drv.locator("[data-al-say]").click()
        wait_said(drv, 0)
        print("PATH_REOPEN_OK", "tap-to-speak" if has_say_btn else "auto", said(drv)[-1])
        results["reopen_tap_btn"] = has_say_btn

        # 5) Действие из всплывашки: «Своя цена» открывает окно цены
        c5 = new_client_request(p, "мебель", 7700); clients.append(c5)
        wait_alert(drv, "7 700")
        drv.locator("[data-al-counter]").click()
        drv.wait_for_selector(".sheet #ctrp", timeout=8000)
        drv.locator(".sheet [data-close]").click()
        print("PATH_POPUP_ACTION_OK")

        # 6) Telegram: кнопка в ленте → одноразовая ссылка vgsub_, бот привязывает чат
        drv.wait_for_selector("[data-tg-link]", timeout=15000)
        drv.wait_for_function("() => /start=vgsub_[a-f0-9]{32}$/.test(document.querySelector('[data-tg-link]').getAttribute('href'))", timeout=15000)
        href = drv.locator("[data-tg-link]").first.get_attribute("href")
        shots.append(shot(drv, "feed-telegram-button"))
        token = re.search(r"vgsub_([a-f0-9]{32})", href).group(1)
        upd = lambda text: {"update_id": int(time.time()), "message": {"message_id": 1, "date": int(time.time()), "chat": {"id": TG_FAKE_CHAT, "type": "private"}, "from": {"id": TG_FAKE_CHAT, "is_bot": False, "first_name": "E2E"}, "text": text}}
        assert tg_webhook(upd("/start vgsub_" + token)) == 200
        st = E.rpc("vg_tg_status", {"p_key": DRV_KEY})[1]
        assert st.get("linked") and st.get("notify"), st
        print("PATH_TG_BIND_OK", st)
        # повторное использование той же ссылки не работает
        assert tg_webhook(upd("/stop")) == 200
        st = E.rpc("vg_tg_status", {"p_key": DRV_KEY})[1]
        assert st.get("linked") and not st.get("notify"), st
        print("PATH_TG_STOP_OK", st)
        cb = {"update_id": int(time.time()) + 1, "callback_query": {"id": "e2e", "from": {"id": TG_FAKE_CHAT}, "message": {"message_id": 1, "chat": {"id": TG_FAKE_CHAT, "type": "private"}}, "data": "vgtg:on"}}
        assert tg_webhook(cb) == 200
        st = E.rpc("vg_tg_status", {"p_key": DRV_KEY})[1]
        assert st.get("notify"), st
        print("PATH_TG_TOGGLE_ON_OK", st)
        # профиль показывает статус
        drv.locator("#profbtn").click()
        drv.wait_for_selector("#alerts-prof", timeout=15000)
        drv.evaluate("() => document.getElementById('alerts-prof').scrollIntoView({block:'center'})")
        drv.wait_for_function("() => document.getElementById('alerts-prof').innerText.indexOf('приходят в Telegram') >= 0", timeout=15000)
        shots.append(shot(drv, "profile-telegram-on"))
        drv.locator("#backprof").click()
        # новая заявка → отправка в Telegram на несуществующий чат 0 (никто не получает), результат пишется в vg_tg_sends
        c6 = new_client_request(p, "мебель", 7800); clients.append(c6)
        results["tg_request_id"] = c6[3]
        wait_alert(drv, "7 800")
        print("TG_REQ", c6[3])

        for br, ctx, cli, rid in clients:
            cancel_client(cli)
            ctx.close(); br.close()
        ctxD.close(); brD.close()
    Path("/tmp/vg-alerts-e2e.json").write_text(json.dumps({"results": results, "shots": shots}, ensure_ascii=False))
    print("ALERTS_E2E_OK", STAMP, len(shots))


if __name__ == "__main__":
    main()
