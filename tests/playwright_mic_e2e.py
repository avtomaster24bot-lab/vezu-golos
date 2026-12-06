#!/usr/bin/env python3
"""E2E микрофон + голос (Android-эмуляция, Pixel UA, touch, fake media, звук включён).
SpeechRecognition и speechSynthesis ОБОРАЧИВАЮТСЯ (подкласс настоящего webkitSpeechRecognition, обёртка speak):
пишем порядок start/stop/abort/speak и состояние микрофона в момент speak.
Режимы распознавания: real (настоящий движок Chromium), hang (как зависший Android: ни onend, ни onresult),
result_noend (результат пришёл, onend — нет), result (результат, затем onend).
Проверяем: микрофон гаснет после результата / второго касания / тайм-аута / ошибки; кнопка возвращается;
speak никогда не вызывается при открытом микрофоне; «Прослушать заявку» закрывает микрофон и говорит в касании;
нет JS-ошибок; «Проверить голос» показывает диагностику. Город только «Тестополь-ВЕЗУ», заявки не отправляются."""
import os, sys, json
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
from playwright_e2e import CHROME, ls_init, goto, close_overlays

TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
assert E.CITY == "Тестополь-ВЕЗУ"
UA = ("Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/131.0.0.0 Mobile Safari/537.36")
SHOTS = []

WRAP = r"""
(function(){
  window.__L = []; var T0 = Date.now();
  function log(){ var a = Array.prototype.slice.call(arguments); a.unshift(Date.now()-T0); window.__L.push(a); }
  window.__recMode = 'real'; window.__recText = [];
  var ss = window.speechSynthesis;
  ss.getVoices = function(){ return [{name:'Google русский', lang:'ru-RU', localService:false, default:true, voiceURI:'g'}]; };
  var oSpeak = ss.speak.bind(ss), oCancel = ss.cancel.bind(ss);
  ss.speak = function(u){ log('speak', String(u.text).slice(0,50), window.__vgRec || 'idle',
      navigator.userActivation ? navigator.userActivation.isActive : null); return oSpeak(u); };
  ss.cancel = function(){ log('cancel'); return oCancel(); };
  var Real = window.webkitSpeechRecognition || window.SpeechRecognition;
  if (!Real) return;
  class Wrapped extends Real {
    constructor(){ super(); this.__id = Math.random().toString(36).slice(2,6); log('rec-new', this.__id); }
    start(){
      log('rec-start', this.__id, 'cont=' + this.continuous, 'tts=' + (ss.speaking || ss.pending));
      var mode = window.__recMode, self = this;
      if (mode === 'real') return super.start();
      setTimeout(function(){ self.onstart && self.onstart({}); }, 60);
      if (mode === 'hang') return;
      var t = window.__recText.shift() || '';
      setTimeout(function(){
        if (!self.onresult) return;
        log('rec-result', self.__id, t);
        self.onresult({ resultIndex: 0, results: [ Object.assign([{ transcript: t, confidence: .9 }], { isFinal: true }) ] });
        if (mode === 'result') setTimeout(function(){ self.onend && self.onend({}); }, 80);
      }, 400);
    }
    stop(){ log('rec-stop', this.__id); try { if (window.__recMode === 'real') super.stop(); } catch(e){} }
    abort(){ log('rec-abort', this.__id); try { if (window.__recMode === 'real') super.abort(); } catch(e){} }
  }
  window.webkitSpeechRecognition = window.SpeechRecognition = Wrapped;
  try { localStorage.removeItem('vg-muted'); if (!window.__keepHints) localStorage.setItem('vg-tts-hint', JSON.stringify(Date.now())); } catch(e) {}
})();
"""


VOICES = r"""
(function(){
  var mode = %s;
  function V(name, lang, local){ return { name: name, lang: lang, localService: !!local, default: false, voiceURI: name }; }
  var lists = {
    ru: [V('Chinese (China)', 'zh-CN', 1), V('English US', 'en-US', 1), V('Русский женский', 'ru-RU', 1), V('Google русский', 'ru-RU', 0)],
    noru: [V('Chinese (China)', 'zh-CN', 1), V('English US', 'en-US', 1)]
  };
  if (!lists[mode]) return;
  var ss = window.speechSynthesis;
  ss.getVoices = function(){ return lists[mode].slice(); };
  var RealU = window.SpeechSynthesisUtterance;
  class U extends RealU {
    get voice(){ return this.__v || null; }
    set voice(v){ this.__v = v; try { super.voice = v; } catch(e) {} }
  }
  window.SpeechSynthesisUtterance = U;
  var oSpeak = ss.speak.bind(ss);
  window.__uttVoices = [];
  ss.speak = function(u){ window.__uttVoices.push([u.__v ? u.__v.name : null, u.lang]); return oSpeak(u); };
})();
"""
BRAVE = r"""
(function(){ navigator.brave = { isBrave: function(){ return Promise.resolve(true); } }; })();
"""


def launch(p, extra="", clear_hints=False):
    br = p.chromium.launch(executable_path=CHROME, headless=True,
                           ignore_default_args=["--autoplay-policy=no-user-gesture-required"],
                           args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars",
                                 "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                                 "--autoplay-policy=document-user-activation-required"])
    ctx = br.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2.625, is_mobile=True,
                         has_touch=True, user_agent=UA, locale="ru-RU", service_workers="block",
                         permissions=["microphone"])
    init = ls_init(WRAP + extra).replace("localStorage.setItem('vg-muted', '1');", "")
    if clear_hints:
        init = "window.__keepHints = 1;\n" + init
        init += "\ntry{ if(!sessionStorage.getItem('__clr')){ sessionStorage.setItem('__clr','1'); localStorage.removeItem('vg-tts-hint'); localStorage.removeItem('vg-brave-hint'); } }catch(e){}\n"
    ctx.add_init_script(init)
    page = ctx.new_page(); page.set_default_timeout(30000)
    errs = []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" and "favicon" not in m.text else None)
    page.on("dialog", lambda d: d.accept())
    return br, ctx, page, errs


def shot(page, name, full=False):
    page.wait_for_timeout(200)
    path = os.path.join(OUT, f"{STAMP}-mic-{len(SHOTS)+1:02d}-{name}.png")
    page.screenshot(path=path, full_page=full); SHOTS.append(path); print("SHOT", path)


def L(page): return page.evaluate("() => window.__L")
def mic_on(page): return page.evaluate("() => document.getElementById('mic').classList.contains('on')")
def rec_state(page): return page.evaluate("() => window.__vgRec || 'idle'")


def no_speak_while_rec(page, label):
    bad = [x for x in L(page) if x[1] == 'speak' and x[3] != 'idle']
    if bad: raise SystemExit(f"[{label}] speak while mic open: {bad}")


def wait_idle(page, label, timeout):
    try:
        page.wait_for_function("() => !document.getElementById('mic').classList.contains('on') && (window.__vgRec||'idle')==='idle'", timeout=timeout)
    except Exception:
        raise SystemExit(f"[{label}] mic stayed on: {json.dumps(L(page)[-12:], ensure_ascii=False)}")


def to_client(page):
    goto(page); close_overlays(page); page.wait_for_timeout(800)
    if page.locator("[data-role=client]").count(): page.locator("[data-role=client]").tap()
    close_overlays(page); page.wait_for_selector("[data-ton='3000']")


def main():
    with sync_playwright() as p:
        br, ctx, page, errs = launch(p)
        to_client(page)
        page.wait_for_timeout(300)

        # 1) настоящий движок Chromium: касание → микрофон включился → чем бы ни кончилось, кнопка гаснет
        page.evaluate("() => { window.__recMode = 'real'; }")
        page.locator("#mic").tap(force=True)
        page.wait_for_timeout(150)
        print("REAL started: on=", mic_on(page), rec_state(page))
        wait_idle(page, "real engine", 14000)
        starts = [x for x in L(page) if x[1] == 'rec-start']
        assert starts and all('cont=false' in x[3] for x in starts), starts
        print("OK real engine: single-shot (continuous=false), mic returned to idle")

        # 2) второе касание выключает сразу (даже если Android не прислал onend)
        page.evaluate("() => { window.__recMode = 'hang'; }")
        page.locator("#mic").tap(force=True); page.wait_for_timeout(400)
        assert mic_on(page), "mic not on after tap"
        shot(page, "mic-listening")
        page.locator("#mic").tap(force=True); page.wait_for_timeout(100)
        assert not mic_on(page) and rec_state(page) == "idle", f"second tap did not stop: on={mic_on(page)} st={rec_state(page)} log={L(page)[-8:]} sheet={page.locator('.sheet').count()} hint={page.inner_text('#mic-hint')}"
        assert any(x[1] == 'rec-abort' for x in L(page)), "no abort on second tap"
        print("OK second tap: mic off immediately + abort()")

        # 3) зависший Android: ни onend, ни результата → тайм-аут (8 с stop, 12 с принудительно)
        page.locator("#mic").tap(force=True); page.wait_for_timeout(300)
        t0 = page.evaluate("() => Date.now()")
        wait_idle(page, "timeout", 14000)
        dt = page.evaluate("() => Date.now()") - t0
        assert any(x[1] == 'rec-stop' for x in L(page)), "no stop on silence timeout"
        print(f"OK timeout: mic off after {dt} ms without onend")

        # 4) результат без onend (типичный Android): обработка только после закрытия микрофона, голос — после
        page.evaluate("() => { window.__L = []; window.__recMode = 'result_noend'; window.__recText = ['три тонны']; }")
        page.locator("#mic").tap(force=True)
        page.wait_for_selector("[data-cargo]", timeout=8000)
        wait_idle(page, "result_noend", 3000)
        no_speak_while_rec(page, "result_noend")
        seq = [x[1] for x in L(page) if x[1] in ('rec-result', 'rec-abort', 'speak')]
        assert seq.index('rec-abort') < seq.index('speak'), seq
        print("OK result without onend: mic closed (abort) BEFORE next prompt speak:", seq)

        # 5) голосом до экрана проверки: каждый шаг — result → закрыть → говорить
        page.evaluate("() => { window.__recMode = 'result'; window.__recText = ['мебель', 'пропустить', 'десять тысяч', '8 700 091 38 05']; }")
        for sel in ["#rt-skip, #rt-next", "#price, [data-price]", "#phone", "#sayreq"]:
            page.locator("#mic").tap(force=True); page.wait_for_selector(sel, timeout=10000); wait_idle(page, sel, 3000); page.wait_for_timeout(300)
        no_speak_while_rec(page, "voice flow")
        rb = [x for x in L(page) if x[1] == 'speak' and x[2].startswith('Проверьте заявку')]
        assert rb, "no readback after voice flow"
        print("OK voice flow: readback spoken after mic closed:", rb[-1])

        # 6) микрофон завис, жмём «Прослушать заявку» → abort, затем speak в касании
        page.evaluate("() => { window.__recMode = 'hang'; }")
        page.locator("#mic").tap(force=True); page.wait_for_timeout(400); assert mic_on(page)
        page.evaluate("() => { window.__L = []; }")
        page.locator("#sayreq").tap(); page.wait_for_timeout(500)
        lg = L(page); names = [x[1] for x in lg]
        assert 'rec-abort' in names and 'speak' in names and names.index('rec-abort') < names.index('speak'), lg
        sp = [x for x in lg if x[1] == 'speak'][0]
        assert sp[3] == 'idle' and sp[4] is True, sp
        assert not mic_on(page)
        print("OK «Прослушать» with hung mic: abort → speak in gesture:", sp)
        shot(page, "confirm-after-listen")

        # 7) «Проверить голос»
        page.locator("[data-vgchk]").first.tap()
        page.wait_for_selector("#vchk"); page.wait_for_timeout(2300)
        diag = page.inner_text("#vchk")
        print("DIAG", diag.replace("\n", " | "))
        assert "Голосов:" in diag and "Синтез речи в браузере" in diag and ("Начал говорить" in diag)
        shot(page, "voice-check")
        close_overlays(page)

        if errs: raise SystemExit("JS errors: " + "\n".join(errs))
        print("OK no JS errors")
        ctx.close(); br.close()

        # 8) выбор голоса: есть китайский/английский/русские → берём «Google русский» (ru-RU), lang ru-RU
        br, ctx, page, errs = launch(p, VOICES % json.dumps("ru"))
        to_client(page)
        page.locator("[data-ton='3000']").tap(); page.wait_for_timeout(400)
        uv = page.evaluate("() => window.__uttVoices")
        print("VOICES ru:", uv)
        assert uv and all(v[0] == 'Google русский' and v[1] == 'ru-RU' for v in uv), uv
        print("OK voice selection: Google русский [ru-RU], never Chinese/English")
        if errs: raise SystemExit("JS errors: " + "\n".join(errs))
        ctx.close(); br.close()

        # 9) нет русского голоса → не говорим чужим, одна подсказка с шагами установки
        br, ctx, page, errs = launch(p, VOICES % json.dumps("noru"), clear_hints=True)
        goto(page); page.wait_for_timeout(3200)
        title = page.inner_text(".sheet h2") if page.locator(".sheet h2").count() else ""
        body = page.inner_text(".sheet") if page.locator(".sheet").count() else ""
        print("NO-RU sheet:", title, "|", body[:160].replace("\n", " "))
        assert "Нет русского голоса" in title and "Язык и ввод" in body, body
        href = page.get_attribute("#tts-chrome", "href")
        assert href.startswith("intent://") and "package=com.android.chrome" in href, href
        shot(page, "no-ru-voice-hint")
        close_overlays(page)
        if page.locator("[data-role=client]").count(): page.locator("[data-role=client]").tap()
        page.wait_for_timeout(500)
        uv = page.evaluate("() => window.__uttVoices")
        assert not uv, f"spoke with foreign voice: {uv}"
        page.reload(wait_until="domcontentloaded"); page.wait_for_timeout(3200)
        assert page.locator(".sheet h2:has-text('Нет русского голоса')").count() == 0, "hint shown twice"
        print("OK no ru voice: silent (no foreign voice), one-time hint with Chrome intent")
        if errs: raise SystemExit("JS errors: " + "\n".join(errs))
        ctx.close(); br.close()

        # 10) Brave: баннер один раз, микрофон скрыт, intent-ссылка, клавиатура работает
        br, ctx, page, errs = launch(p, BRAVE, clear_hints=True)
        goto(page); page.wait_for_timeout(1500)
        body = page.inner_text(".sheet") if page.locator(".sheet").count() else ""
        print("BRAVE sheet:", body[:160].replace("\n", " "))
        assert "Brave" in body and "Chrome" in body, body
        href = page.get_attribute("#open-chrome", "href")
        assert href.startswith("intent://") and "#Intent;scheme=https;package=com.android.chrome" in href, href
        assert page.locator("#copy-link").count() == 1
        shot(page, "brave-banner")
        close_overlays(page)
        assert page.locator(".mic-row").is_hidden(), "mic visible in Brave"
        assert "Brave" in page.inner_text("#mic-hint")
        page.wait_for_timeout(500)
        print("sheets after close:", page.locator(".sheet").count())
        close_overlays(page)
        if page.locator("[data-role=client]").count(): page.locator("[data-role=client]").first.tap(timeout=8000)
        page.wait_for_selector("[data-ton='3000']"); page.locator("[data-ton='3000']").tap()
        page.wait_for_selector("[data-cargo]")
        page.reload(wait_until="domcontentloaded"); page.wait_for_timeout(1500)
        assert page.locator(".sheet:has-text('Brave')").count() == 0, "brave banner twice"
        print("OK Brave: one-time banner, intent link", href[:60], "…, mic hidden, buttons work")
        if errs: raise SystemExit("JS errors: " + "\n".join(errs))
        ctx.close(); br.close()
    print("ALL OK mic")
    print("SHOTS", json.dumps(SHOTS, ensure_ascii=False))


if __name__ == "__main__":
    main()
