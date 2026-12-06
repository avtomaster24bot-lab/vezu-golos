#!/usr/bin/env python3
"""E2E на НАСТОЯЩЕМ speechSynthesis (без подмены): Android-эмуляция (Pixel UA, touch), звук включён.
speechSynthesis.speak/cancel только оборачиваются: пишем текст, navigator.userActivation.isActive в момент вызова,
и события utterance (start/end/error, в т.ч. not-allowed). Политика автозапуска как на Android:
document-user-activation-required. Проверяем:
 - прочтение заявки вызывается синхронно в касании «Отправить» (isActive=true), полный текст;
 - «🔊 Прослушать заявку» — настоящая <button>, видна как кнопка, elementFromPoint в центре = кнопка,
   касание сразу вызывает speak (isActive=true);
 - нет JS-ошибок; голосовой путь тоже читает заявку;
 - SW активируется с новой версией и в подвале видна «версия vNN».
Город только «Тестополь-ВЕЗУ»; заявки создаются и сразу отменяются."""
import os, sys, json, re
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
from playwright_e2e import BASE, CHROME, ls_init, goto, close_overlays

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
assert E.CITY == "Тестополь-ВЕЗУ"
WANT_VER = os.environ.get("VG_VER", "v49")
UA = ("Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/131.0.0.0 Mobile Safari/537.36")
SHOTS = []

WRAP = r"""
(function(){
  window.__sp = []; window.__ev = []; var T0 = Date.now();
  var ss = window.speechSynthesis; if (!ss) return;
  ss.getVoices = function(){ return [{name:'Google русский', lang:'ru-RU', localService:false, default:true, voiceURI:'g'}]; };
  var oSpeak = ss.speak.bind(ss), oCancel = ss.cancel.bind(ss);
  ss.speak = function(u){
    var ua = navigator.userActivation;
    window.__sp.push({t: Date.now()-T0, text: String(u && u.text || ''), active: ua ? ua.isActive : null,
      sticky: ua ? ua.hasBeenActive : null, lang: u && u.lang, vol: u && u.volume});
    try { u.addEventListener('start', function(){ window.__ev.push(['start', String(u.text).slice(0,40)]); });
          u.addEventListener('end', function(){ window.__ev.push(['end', String(u.text).slice(0,40)]); });
          u.addEventListener('error', function(e){ window.__ev.push(['error', e.error, String(u.text).slice(0,40)]); }); } catch(e) {}
    return oSpeak(u);
  };
  ss.cancel = function(){ window.__sp.push({t: Date.now()-T0, cancel: true, active: navigator.userActivation ? navigator.userActivation.isActive : null}); return oCancel(); };
  window.__voice = [];
  function SR(){ this.lang='ru-RU'; }
  SR.prototype.start = function(){ var self=this, t=window.__voice.shift()||'';
    setTimeout(function(){ self.onstart&&self.onstart();
      setTimeout(function(){ if(t&&self.onresult) self.onresult({results:[[{transcript:t}]]}); self.onend&&self.onend(); }, 150); }, 50); };
  SR.prototype.stop = function(){ this.onend&&this.onend(); };
  window.SpeechRecognition = window.webkitSpeechRecognition = SR;
  try { localStorage.removeItem('vg-muted'); localStorage.setItem('vg-tts-hint', JSON.stringify(Date.now())); } catch(e) {}
})();
"""


def launch(p, sw=False):
    br = p.chromium.launch(executable_path=CHROME, headless=True,
                           ignore_default_args=["--autoplay-policy=no-user-gesture-required"],
                           args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars",
                                 "--autoplay-policy=document-user-activation-required"])
    ctx = br.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2.625, is_mobile=True,
                         has_touch=True, user_agent=UA, locale="ru-RU",
                         service_workers="allow" if sw else "block")
    ctx.add_init_script(ls_init(WRAP).replace("localStorage.setItem('vg-muted', '1');", ""))
    page = ctx.new_page(); page.set_default_timeout(30000)
    errs = []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" and "favicon" not in m.text else None)
    page.on("dialog", lambda d: d.accept())
    return br, ctx, page, errs


def shot(page, name, full=True):
    page.wait_for_timeout(200)
    path = os.path.join(OUT, f"{STAMP}-readback-real-{len(SHOTS)+1:02d}-{name}.png")
    page.screenshot(path=path, full_page=full)
    SHOTS.append(path); print("SHOT", path)


def calls(page):
    return page.evaluate("() => window.__sp")


def readback_calls(page, since):
    cs = [c for c in calls(page)[since:] if not c.get("cancel") and c["text"].strip()]
    i = next((k for k, c in enumerate(cs) if c["text"].startswith("Проверьте заявку")), None)
    if i is None:
        return None, []
    grp = [cs[i]]
    for c in cs[i+1:]:
        if c["t"] - grp[-1]["t"] > 30000: break
        grp.append(c)
    return " ".join(c["text"] for c in grp), grp


MUST = ["Проверьте заявку.", "Город: Тестополь-ВЕЗУ.", "Тоннаж: до трёх тонн.", "Что везти: мебель.",
        "Телефон: 7 7 0 0 0 9 1 3", "Если всё верно, отправьте."]


def assert_readback(page, since, label, gesture=True, extra=()):
    for _ in range(80):  # настоящий движок без голосов не шлёт onend — очередь идёт по сторожевому таймеру
        page.wait_for_timeout(500)
        full, grp = readback_calls(page, since)
        if full and all(m in full for m in list(MUST) + list(extra)): break
    if not full:
        raise SystemExit(f"[{label}] no readback speak(): {json.dumps(calls(page)[since:], ensure_ascii=False)}")
    miss = [m for m in list(MUST) + list(extra) if m not in full]
    if miss: raise SystemExit(f"[{label}] missing {miss}: {full}")
    if gesture and not grp[0]["active"]:
        raise SystemExit(f"[{label}] speak() outside user gesture: {json.dumps(grp, ensure_ascii=False)}")
    if not all(c["lang"] == "ru-RU" for c in grp): raise SystemExit(f"[{label}] lang: {grp}")
    na = [e for e in page.evaluate("() => window.__ev") if e[0] == 'error' and e[1] == 'not-allowed']
    if na: raise SystemExit(f"[{label}] not-allowed errors: {na}")
    print(f"OK {label}: speak() x{len(grp)} {'in gesture (isActive=true)' if gesture else '(sticky)'}: {full}")


def to_client(page):
    goto(page); close_overlays(page); page.wait_for_timeout(800)
    if page.locator("[data-role=client]").count():
        page.locator("[data-role=client]").tap()
    close_overlays(page)
    page.wait_for_selector("[data-ton='3000']")


def check_button(page):
    info = page.evaluate("""() => { const b = document.getElementById('sayreq'); if (!b) return null;
      b.scrollIntoView({block:'center'}); const r = b.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
      const cs = getComputedStyle(b);
      return { tag: b.tagName, type: b.type, hit: at === b || b.contains(at), hitDesc: at ? at.tagName + '#' + at.id + '.' + at.className : null,
               bg: cs.backgroundColor, border: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor,
               h: r.height, pe: cs.pointerEvents, cursor: cs.cursor, disabled: b.disabled }; }""")
    print("BUTTON", json.dumps(info, ensure_ascii=False))
    if not info: raise SystemExit("no #sayreq")
    assert info["tag"] == "BUTTON" and info["type"] == "button", info
    assert info["hit"], f"button is covered by {info['hitDesc']}"
    assert info["pe"] != "none" and not info["disabled"], info
    assert info["bg"] not in ("rgba(0, 0, 0, 0)", "transparent") and info["border"].startswith("2px solid"), info
    assert info["h"] >= 56, info


def send_and_cancel(page, label):
    page.locator("#goconfirm").tap()
    page.wait_for_selector(".clock", timeout=20000)
    close_overlays(page); page.wait_for_timeout(1200)
    page.locator("#cancelreq").tap(); page.wait_for_timeout(800)
    page.wait_for_selector("[data-ton='3000']", timeout=20000)
    print(f"OK {label}: test request sent and cancelled")


def manual(p):
    br, ctx, page, errs = launch(p)
    to_client(page)
    page.locator("[data-ton='3000']").tap()
    page.locator("[data-cargo='мебель']").tap()
    page.wait_for_selector("#rt-skip"); page.locator("#rt-skip").tap()
    page.wait_for_selector(".qchip[data-price='10000']"); page.locator(".qchip[data-price='10000']").tap()
    page.wait_for_selector("#phone"); page.locator("#phone").tap(); page.fill("#phone", "+7 700 091 38 00")
    since = len(calls(page))
    page.locator("#gosend").tap()
    page.wait_for_selector("#sayreq")
    assert_readback(page, since, "manual auto-readback on «Отправить»", extra=["Ваша цена: десять тысяч тенге."])
    check_button(page)
    shot(page, "confirm-android", full=False)
    page.wait_for_timeout(1500)
    since = len(calls(page))
    page.locator("#sayreq").tap()
    assert_readback(page, since, "tap «Прослушать заявку»", extra=["Ваша цена: десять тысяч тенге."])
    if errs: raise SystemExit("JS errors: " + "\n".join(errs))
    print("OK manual: no JS errors on confirm")
    print("EVENTS", json.dumps(page.evaluate("() => window.__ev")[-6:], ensure_ascii=False))
    send_and_cancel(page, "manual")
    ctx.close(); br.close()


def route(p):
    br, ctx, page, errs = launch(p)
    to_client(page)
    page.locator("[data-ton='3000']").tap()
    page.locator("[data-cargo='мебель']").tap()
    page.wait_for_selector("#rt-cmap .leaflet-container", timeout=20000)
    box = page.locator("#rt-cmap").bounding_box()
    page.mouse.click(box["x"] + box["width"] * 0.35, box["y"] + box["height"] * 0.4); page.wait_for_timeout(700)
    page.mouse.click(box["x"] + box["width"] * 0.7, box["y"] + box["height"] * 0.65)
    page.wait_for_selector("#rt-km", timeout=60000); page.wait_for_timeout(1200)
    page.locator("#rt-next").tap()
    page.wait_for_selector(".qchip[data-price='10000']"); page.locator(".qchip[data-price='10000']").tap()
    page.wait_for_selector("#phone"); page.fill("#phone", "+7 700 091 38 02")
    since = len(calls(page))
    page.locator("#gosend").tap()
    page.wait_for_selector("#sayreq")
    assert_readback(page, since, "route readback", extra=["Откуда: ", "Куда: ", "Маршрут "])
    if errs: raise SystemExit("JS errors: " + "\n".join(errs))
    shot(page, "confirm-route")
    send_and_cancel(page, "route")
    ctx.close(); br.close()


def voice(p):
    br, ctx, page, errs = launch(p)
    to_client(page)
    page.evaluate("() => { window.__voice = ['три тонны', 'мебель', 'пропустить', 'пятнадцать тысяч', '8 700 091 38 01']; }")
    since = 0
    for sel in ["[data-cargo]", "#rt-skip, #rt-next", "#price, [data-price]", "#phone", "#sayreq"]:
        if sel == "#sayreq": since = len(calls(page))
        page.locator("#mic").tap(); page.wait_for_selector(sel, timeout=20000); page.wait_for_timeout(400)
    assert_readback(page, since, "voice readback", gesture=False, extra=["Ваша цена: пятнадцать тысяч тенге."])
    if errs: raise SystemExit("JS errors: " + "\n".join(errs))
    send_and_cancel(page, "voice")
    ctx.close(); br.close()


def sw_version(p):
    br, ctx, page, errs = launch(p, sw=True)
    goto(page)
    page.wait_for_function("() => navigator.serviceWorker && navigator.serviceWorker.controller", timeout=30000)
    page.reload(wait_until="domcontentloaded"); page.wait_for_timeout(1500)
    info = page.evaluate("""async () => ({ sw: navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL,
      caches: await caches.keys(), label: (document.getElementById('vgver')||{}).textContent || '' })""")
    print("SW", json.dumps(info, ensure_ascii=False))
    assert WANT_VER in info["sw"] and f"vezu-golos-{WANT_VER}" in info["caches"], info
    assert info["label"].strip() == f"версия {WANT_VER}", info
    page.locator("#vgver").scroll_into_view_if_needed()
    shot(page, "version-label", full=False)
    ctx.close(); br.close()


def main():
    with sync_playwright() as p:
        manual(p)
        route(p)
        voice(p)
        sw_version(p)
    print("ALL OK readback-real")
    print("SHOTS", json.dumps(SHOTS, ensure_ascii=False))


if __name__ == "__main__":
    main()
