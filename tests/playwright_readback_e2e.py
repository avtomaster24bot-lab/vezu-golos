#!/usr/bin/env python3
"""E2E: клиент перед отправкой слышит всю заявку голосом (экран «Проверьте заявку»).
Два пути: ручной (кнопки + маршрут по карте) и голосовой (микрофон). Город только «Тестополь-ВЕЗУ».
speechSynthesis заглушен с имитацией длительности речи: проверяем, что прочтение не обрывается."""
import os, sys, json
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
from playwright_e2e import launch, goto, close_overlays

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
assert E.CITY == "Тестополь-ВЕЗУ", E.CITY
PHONE_MAN = "+7 700 091 38 00"
SHOTS = []

STUB = r"""
(function(){
  window.__log = []; var T0 = Date.now();
  var S = { speaking:false, pending:false, paused:false, _cur:null, _t:null, _q:[],
    _play: function(u){ var self=this; self.speaking=true; self._cur=u; window.__log.push([Date.now()-T0,'start',String(u.text)]);
      if (u.onstart) try{u.onstart({})}catch(e){}
      self._t=setTimeout(function(){ window.__log.push([Date.now()-T0,'end',String(u.text)]); if (u.onend) try{u.onend({})}catch(e){}
        self.speaking=false; self._cur=null; var n=self._q.shift(); self.pending=!!self._q.length; if(n) self._play(n); }, Math.max(200, String(u.text).length*40)); },
    speak: function(u){ window.__log.push([Date.now()-T0,'speak',String(u&&u.text||'')]); if (!String(u.text).trim()) return;
      if (this.speaking){ this._q.push(u); this.pending=true; return; } this._play(u); },
    cancel: function(){ if (this._cur) { window.__log.push([Date.now()-T0,'cut',String(this._cur.text)]); var c=this._cur; if (c.onerror) try{c.onerror({error:'interrupted'})}catch(e){} }
      clearTimeout(this._t); this.speaking=false; this.pending=false; this._cur=null; this._q=[]; },
    getVoices: function(){ return []; }, pause: function(){}, resume: function(){},
    addEventListener: function(){}, removeEventListener: function(){}, onvoiceschanged: null };
  Object.defineProperty(window, 'speechSynthesis', { value: S, configurable: true });
  window.SpeechSynthesisUtterance = function(t){ this.text = t; };
  window.__voice = [];
  function SR(){ this.lang='ru-RU'; }
  SR.prototype.start = function(){ var self=this, t=window.__voice.shift()||'';
    setTimeout(function(){ self.onstart&&self.onstart();
      setTimeout(function(){ if(t&&self.onresult) self.onresult({results:[[{transcript:t}]]}); self.onend&&self.onend(); }, 150); }, 50); };
  SR.prototype.stop = function(){ this.onend&&this.onend(); };
  window.SpeechRecognition = window.webkitSpeechRecognition = SR;
  try { localStorage.removeItem('vg-muted'); } catch(e) {}
})();
"""


def shot(page, name):
    page.evaluate("() => window.scrollTo(0, 0)"); page.wait_for_timeout(150)
    path = os.path.join(OUT, f"{STAMP}-readback-{len(SHOTS)+1:02d}-{name}.png")
    page.screenshot(path=path, full_page=True)
    SHOTS.append(path); print("SHOT", path)


def readbacks(page):
    return [l for l in page.evaluate("() => window.__log") if l[1] == 'speak' and l[2].startswith('Проверьте заявку')]


def check_readback(page, must, label):
    page.wait_for_function("() => (window.__log||[]).some(l => l[1]==='start' && l[2].indexOf('Проверьте заявку')===0)", timeout=15000)
    rb = readbacks(page)[-1][2]
    print(f"[{label}] READBACK: {rb}")
    miss = [m for m in must if m not in rb]
    if miss:
        raise SystemExit(f"[{label}] readback missing {miss}: {rb}")
    # даём договорить, параллельно работают опросы; фразу не должны оборвать
    page.wait_for_function("(t) => (window.__log||[]).some(l => l[1]==='end' && l[2]===t)", arg=rb, timeout=len(rb) * 40 + 15000)
    cut = [l for l in page.evaluate("() => window.__log") if l[1] == 'cut' and l[2].startswith('Проверьте заявку')]
    if cut:
        raise SystemExit(f"[{label}] readback was cut: {cut}")
    print(f"OK {label}: readback spoken fully, not cut")
    return rb


def to_client(page):
    goto(page); close_overlays(page); page.wait_for_timeout(800)
    if page.locator("[data-role=client]").count():
        page.locator("[data-role=client]").click()
    close_overlays(page)
    page.wait_for_selector("[data-ton='3000']")


def send_and_cancel(page, label):
    page.evaluate("() => { window.__log = []; }")
    page.locator("#goconfirm").click()
    page.wait_for_selector(".clock", timeout=20000)
    close_overlays(page)
    page.wait_for_timeout(1500)
    said = [l[2] for l in page.evaluate("() => window.__log") if l[1] == 'speak']
    print(f"[{label}] after send said: {said}")
    assert not any(s.startswith('Проверьте заявку') for s in said), said
    page.locator("#cancelreq").click()
    page.wait_for_timeout(800)
    for sel in ["[data-reason]", ".sheet [data-cancel-ok]", ".sheet #cancelok", ".sheet .btn-warn"]:
        if page.locator(sel).count():
            page.locator(sel).first.click(); page.wait_for_timeout(600)
    page.wait_for_selector("[data-ton='3000']", timeout=20000)
    print(f"OK {label}: test request sent and cancelled")


def manual(p):
    br, ctx, page = launch(p, extras=STUB)
    to_client(page)
    page.locator("[data-ton='3000']").click()
    page.locator("[data-cargo='мебель']").click()
    page.wait_for_selector("#rt-cmap .leaflet-container", timeout=20000)
    box = page.locator("#rt-cmap").bounding_box()
    page.mouse.click(box["x"] + box["width"] * 0.35, box["y"] + box["height"] * 0.4)
    page.wait_for_timeout(700)
    page.mouse.click(box["x"] + box["width"] * 0.7, box["y"] + box["height"] * 0.65)
    try:
        page.wait_for_selector("#rt-km", timeout=60000)
    except Exception:
        page.screenshot(path=os.path.join(OUT, f"{STAMP}-readback-FAIL-route.png"), full_page=True)
        raise SystemExit("route not computed: " + page.inner_text("#rt-sum") + " | from=" + page.input_value("#rt-from-q") + " | to=" + page.input_value("#rt-to-q"))
    page.wait_for_timeout(1500)
    page.locator("#rt-next").click()
    page.wait_for_selector("[data-price='10000']")
    page.locator("[data-price='10000']").click()
    page.wait_for_selector("#phone")
    page.fill("#phone", PHONE_MAN)
    page.evaluate("() => { window.__log = []; }")
    page.locator("#gosend").click()
    page.wait_for_selector("#goconfirm")
    rb = check_readback(page, ["Проверьте заявку.", "Город: Тестополь-ВЕЗУ.", "Тоннаж: до трёх тонн.", "Что везти: мебель.",
                               "Откуда: ", "Куда: ", "Маршрут ", "Ваша цена: десять тысяч тенге.",
                               "Телефон: 7 7 0 0 0 9 1 3 8 0 0.", "Если всё верно — отправьте."], "manual")
    shot(page, "manual-confirm")
    page.evaluate("() => { window.__log = []; }")
    page.locator("#sayreq").click()
    page.wait_for_function("() => (window.__log||[]).some(l => l[1]==='start' && l[2].indexOf('Проверьте заявку')===0)", timeout=5000)
    print("OK manual: «Прослушать заявку» repeats readback")
    send_and_cancel(page, "manual")
    ctx.close(); br.close()
    return rb


def voice(p):
    br, ctx, page = launch(p, extras=STUB)
    to_client(page)
    page.evaluate("""() => { window.__voice = ['три тонны', 'мебель', 'пропустить', 'пятнадцать тысяч', '8 700 091 38 01']; }""")
    steps = [("[data-cargo]", None), ("#rt-skip, #rt-next", None), ("#price, [data-price]", None), ("#phone", None), ("#goconfirm", None)]
    for sel, _ in steps:
        if sel == "#goconfirm":
            page.evaluate("() => { window.__log = []; }")
        page.locator("#mic").click()
        page.wait_for_selector(sel, timeout=20000)
        page.wait_for_timeout(500)
    rb = check_readback(page, ["Проверьте заявку.", "Город: Тестополь-ВЕЗУ.", "Тоннаж: до трёх тонн.", "Что везти: мебель.",
                               "Ваша цена: пятнадцать тысяч тенге.", "Телефон: 7 7 0 0 0 9 1 3 8 0 1.", "Если всё верно — отправьте."], "voice")
    shot(page, "voice-confirm")
    send_and_cancel(page, "voice")
    ctx.close(); br.close()
    return rb


def main():
    with sync_playwright() as p:
        manual(p)
        voice(p)
    print("ALL OK readback")
    print("SHOTS", json.dumps(SHOTS, ensure_ascii=False))


if __name__ == "__main__":
    main()
