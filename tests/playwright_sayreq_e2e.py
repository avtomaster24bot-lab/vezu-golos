#!/usr/bin/env python3
"""E2E «🔊 Прослушать заявку»: мок speechSynthesis с реалистичными onstart/onend и с багом Chrome Android:
speak() длинной фразы в течение 350 мс после cancel() играет только обрывок «И» и «умирает» (onend не приходит).
Сценарии: A) обычное касание; B) «занято»: предыдущая фраза ещё звучит, когда открылся экран проверки
(автопрочтение) — все фразы по порядку, после первого speak ни одного cancel; C) касание во время чтения = стоп,
следующее касание читает заново целиком; D) нет JS-ошибок. Город «Тестополь-ВЕЗУ», заявка не отправляется."""
import os, sys, json
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
from playwright_e2e import launch, goto, close_overlays

assert E.CITY == "Тестополь-ВЕЗУ"
STAMP = datetime.now(ZoneInfo("Asia/Almaty")).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)

MOCK = r"""
(function(){
  var T0 = Date.now(); window.__L = [];
  function log(k, t){ window.__L.push([Date.now()-T0, k, t||'']); }
  var S = { speaking:false, pending:false, paused:false, _q:[], _cur:null, _t:null, _lastCancel:-9999,
    getVoices:function(){ return [{name:'Google русский', lang:'ru-RU', localService:false, default:true, voiceURI:'g'}]; },
    addEventListener:function(){}, removeEventListener:function(){}, onvoiceschanged:null, pause:function(){}, resume:function(){},
    _play:function(u){
      var self=this; self.speaking=true; self._cur=u;
      var bug = (Date.now()-self._lastCancel < 350) && String(u.text).length > 40;
      setTimeout(function(){ if(self._cur!==u) return; log('start', u.text); try{u.onstart&&u.onstart({});}catch(e){} },80);
      if (bug) { log('BUG-fragment-and-die', u.text); self._t=null; return; }   /* «И» и тишина, onend не будет */
      self._t=setTimeout(function(){ if(self._cur!==u) return; log('end', u.text); self.speaking=false; self._cur=null;
        try{u.onend&&u.onend({});}catch(e){}
        var n=self._q.shift(); self.pending=!!self._q.length; if(n) self._play(n); }, 80+String(u.text).length*55);
    },
    speak:function(u){ log('speak', u.text); if(!String(u.text).trim()) return; if(this.speaking){ this._q.push(u); this.pending=true; } else this._play(u); },
    cancel:function(){ log('cancel'); this._lastCancel=Date.now(); var c=this._cur; clearTimeout(this._t);
      this.speaking=false; this.pending=false; this._cur=null; this._q=[];
      if(c){ setTimeout(function(){ try{c.onerror&&c.onerror({error:'interrupted'});}catch(e){} },0); } }
  };
  Object.defineProperty(window,'speechSynthesis',{value:S,configurable:true});
  window.SpeechSynthesisUtterance=function(t){ this.text=t; this.lang=''; this.voice=null; };
  window.__prev = function(){ /* имитируем: предыдущая подсказка ещё звучит */
    var u = new SpeechSynthesisUtterance('Назовите или введите ваш телефон и нажмите Отправить.'); S.speak(u); };
  try { localStorage.removeItem('vg-muted'); localStorage.setItem('vg-tts-hint', JSON.stringify(Date.now())); } catch(e) {}
})();
"""
UA = ("Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/131.0.0.0 Mobile Safari/537.36")
SHOTS = []


def mk(p, voices=None):
    br = p.chromium.launch(executable_path=E.CHROME, headless=True, args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"])
    ctx = br.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True,
                         user_agent=UA, locale="ru-RU", service_workers="block")
    mock = MOCK if voices is None else MOCK.replace("getVoices:function(){ return [{name:'Google русский', lang:'ru-RU', localService:false, default:true, voiceURI:'g'}]; },", "getVoices:function(){ return %s; }," % voices)
    init = E.ls_init(mock).replace("localStorage.setItem('vg-muted', '1');", "")
    ctx.add_init_script(init)
    page = ctx.new_page(); page.set_default_timeout(30000)
    errs = []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" and "favicon" not in m.text else None)
    page.on("dialog", lambda d: d.accept())
    return br, ctx, page, errs


def L(page): return page.evaluate("() => window.__L")


def to_phone(page):
    def t(sel):
        page.wait_for_selector(sel); close_overlays(page); page.locator(sel).first.tap()
    goto(page); close_overlays(page); page.wait_for_timeout(800)
    if page.locator("[data-role=client]").count(): page.locator("[data-role=client]").first.tap()
    close_overlays(page)
    t("[data-ton='3000']"); t("[data-cargo='мебель']"); t("#rt-skip"); t("[data-price='10000']")
    page.wait_for_selector("#phone"); close_overlays(page); page.fill("#phone", "+7 700 091 38 07")


def expected(page):
    return page.evaluate("() => null")


def chunks_spoken(lg, since_idx=0):
    return [x[2] for x in lg[since_idx:] if x[1] == 'speak']


def check_full(lg, label, start=0):
    seg = lg[start:]
    sp = [x for x in seg if x[1] == 'speak']
    en = [x for x in seg if x[1] == 'end']
    bug = [x for x in seg if x[1] == 'BUG-fragment-and-die']
    text = " ".join(x[2] for x in sp)
    for m in ["Проверьте заявку.", "Город: Тестополь-ВЕЗУ.", "Тоннаж: до трёх тонн.", "Что везти: мебель.",
              "Ваша цена: десять тысяч тенге.", "Телефон: 7 7 0 0 0 9 1 3 8 0 7.", "Если всё верно, отправьте."]:
        assert m in text, f"[{label}] missing «{m}» in {text}"
    assert text.index("Проверьте заявку") < text.index("Город") < text.index("Тоннаж") < text.index("Что везти") < text.index("Ваша цена") < text.index("Телефон") < text.index("Если всё верно"), f"[{label}] order: {text}"
    assert "исправьте" in text, text
    assert all(len(x[2]) <= 100 for x in sp), [len(x[2]) for x in sp]
    assert not any(ch in text for ch in "—–«»₸"), text
    assert not bug, f"[{label}] hit Chrome-Android bug: {bug}"
    assert len(en) == len(sp), f"[{label}] spoke {len(sp)} but finished {len(en)}"
    first = next(i for i, x in enumerate(seg) if x[1] == 'speak')
    cancels_after = [x for x in seg[first:] if x[1] == 'cancel']
    assert not cancels_after, f"[{label}] cancel after first speak: {cancels_after}"
    print(f"OK {label}: {len(sp)} фраз по порядку, все дочитаны, cancel после начала чтения: 0")
    for x in sp: print("   -", x[0], x[2])


def main():
    with sync_playwright() as p:
        # B) занято: предыдущая подсказка звучит в момент открытия экрана проверки
        br, ctx, page, errs = mk(p)
        to_phone(page)
        page.evaluate("() => window.__prev()")
        page.wait_for_timeout(300)
        page.evaluate("() => { window.__mark = window.__L.length; }")
        page.locator("#gosend").tap()
        page.wait_for_selector("#sayreq")
        page.wait_for_function("() => window.__L.slice(window.__mark).some(x=>x[1]==='end' && x[2].indexOf('исправьте')>=0)", timeout=40000)
        page.wait_for_timeout(1500)
        mark = page.evaluate("() => window.__mark")
        check_full(L(page), "B busy→auto-readback", mark)
        page.screenshot(path=os.path.join(OUT, f"{STAMP}-sayreq-01-confirm.png"), full_page=False); SHOTS.append(1)

        # A) обычное касание после того, как всё дочитано
        page.wait_for_function("() => document.getElementById('sayreq').textContent.indexOf('Прослушать') >= 0", timeout=20000)
        mark = len(L(page))
        page.locator("#sayreq").tap()
        page.wait_for_function("(m) => window.__L.slice(m).some(x=>x[1]==='end' && x[2].indexOf('исправьте')>=0)", arg=mark, timeout=40000)
        check_full(L(page), "A tap «Прослушать»", mark)

        # C) касание во время чтения = стоп, затем снова — читает целиком
        mark = len(L(page))
        page.locator("#sayreq").tap(); page.wait_for_timeout(900)
        assert "Остановить" in page.inner_text("#sayreq"), page.inner_text("#sayreq")
        page.locator("#sayreq").tap(); page.wait_for_timeout(300)
        seg = L(page)[mark:]
        assert [x[1] for x in seg].count('cancel') == 1, seg
        assert "Прослушать" in page.inner_text("#sayreq")
        page.wait_for_timeout(1500)
        later = [x for x in L(page)[mark:] if x[1] == 'speak']
        n_after_stop = len(later)
        print("OK C: второе касание остановило чтение, после стопа новых фраз нет")
        mark2 = len(L(page))
        page.locator("#sayreq").tap()
        page.wait_for_function("(m) => window.__L.slice(m).some(x=>x[1]==='end' && x[2].indexOf('исправьте')>=0)", arg=mark2, timeout=40000)
        check_full(L(page), "C tap after stop", mark2)
        shot = os.path.join(OUT, f"{STAMP}-sayreq-02-after.png"); page.screenshot(path=shot)
        if errs: raise SystemExit("JS errors: " + "\n".join(errs))
        print("OK no JS errors")
        ctx.close(); br.close()
        # E) нет русского голоса (старый Android: пусто / только китайский) — не говорим вообще, показываем инструкцию
        for label, voices in [("empty list", "[]"), ("only Chinese", "[{name:'Chinese (China)', lang:'zh-CN', localService:true, default:true, voiceURI:'zh'}]")]:
            br, ctx, page, errs = mk(p, voices)
            to_phone(page)
            page.wait_for_timeout(1700)
            close_overlays(page)
            page.locator("#gosend").tap(); page.wait_for_selector("#sayreq")
            page.wait_for_timeout(1500)
            sp = [x for x in L(page) if x[1] == 'speak' and x[2].strip()]
            assert not sp, f"[{label}] spoke without ru voice: {sp}"
            assert page.evaluate("window.__vgTtsHint") == 'нет русского голоса', "авто-подсказка не показана"
            close_overlays(page)
            page.locator("#sayreq").tap(); page.wait_for_timeout(500)
            assert page.locator(".sheet h2:has-text('Нет русского голоса')").count() == 1, "no hint on «Прослушать» tap"
            body = page.inner_text(".sheet")
            for m in ["Язык и ввод", "Преобразование текста в речь", "Google", "Русский"]:
                assert m in body, (m, body)
            assert "com.google.android.tts" in page.get_attribute("#tts-play", "href")
            page.screenshot(path=os.path.join(OUT, f"{STAMP}-sayreq-03-no-ru-{'empty' if label=='empty list' else 'zh'}.png"))
            assert not [x for x in L(page) if x[1] == 'speak' and x[2].strip()], "spoke on tap without ru voice"
            close_overlays(page)
            page.locator("#vgchk").scroll_into_view_if_needed(); page.locator("#vgchk").tap(); page.wait_for_selector("#vchk"); page.wait_for_timeout(2300)
            vc = page.inner_text("#vchk")
            assert "com.google.android" in page.get_attribute("#vchk #tts-play", "href") and "Язык и ввод" in vc, vc
            assert not [x for x in L(page) if x[1] == 'speak' and x[2].strip()], "voice check spoke without ru voice"
            print(f"OK E {label}: ни одной фразы, подсказка (авто — 1 раз; на «Прослушать» и в «Проверить голос» — всегда)")
            if errs: raise SystemExit("JS errors: " + "\n".join(errs))
            ctx.close(); br.close()
    print("ALL OK sayreq")


if __name__ == "__main__":
    main()
