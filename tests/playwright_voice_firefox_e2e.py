#!/usr/bin/env python3
"""Firefox (Gecko, UA Firefox Android): нормализация lang (ru_RU, rus, пустой + имя «Русский»),
без русского — молчим и подсказка про настройки телефона / Chrome;
«Проверить голос» всегда открывает панель без JS-ошибок, даже если userActivation/permissions/brave бросают."""
import os, sys, json, re
from datetime import datetime
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import playwright_e2e as E
from playwright_e2e import ls_init, goto, close_overlays

assert E.CITY == "Тестополь-ВЕЗУ"
STAMP = datetime.now(ZoneInfo("Asia/Almaty")).strftime("%Y%m%d-%H%M")
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
UA = "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0"
SHOTS = []

VOICES_JS = r"""
(function(){
  var mode = %s;
  function V(name, lang, local){ return { name: name, lang: lang, localService: !!local, default: false, voiceURI: name }; }
  var lists = {
    ru: [V('Chinese (China)', 'zh-CN', 1), V('English US', 'en-US', 1), V('Русский женский', 'ru-RU', 1), V('Google русский', 'ru-RU', 0)],
    ru_underscore: [V('Chinese (China)', 'zh-CN', 1), V('Pico TTS Russian', 'ru_RU', 1)],
    rus: [V('Huawei TTS', 'zh-CN', 1), V('Russian TTS', 'rus', 1)],
    name_only: [V('Chinese', 'zh-CN', 1), V('Русский (системный)', '', 1)],
    name_en: [V('Samsung Korean', 'ko_KR', 1), V('Google Russian', '', 0)],
    noru: [V('Chinese (China)', 'zh-CN', 1), V('English US', 'en-US', 1)],
    empty: []
  };
  if (!(mode in lists)) return;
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
  ss.speak = function(u){ window.__uttVoices.push([u.__v ? u.__v.name : (u.voice && u.voice.name) || null, u.lang]); return oSpeak(u); };
})();
"""

HOSTILE = r"""
(function(){
  try { Object.defineProperty(navigator, 'userActivation', { get: function(){ throw new Error('userActivation'); }, configurable: true }); } catch(e) {}
  try { navigator.permissions = { query: function(){ throw new Error('permissions.query'); } }; } catch(e) {}
  try { Object.defineProperty(navigator, 'brave', { get: function(){ throw new Error('brave'); }, configurable: true }); } catch(e) {}
})();
"""

PRE = "try{ localStorage.removeItem('vg-muted'); }catch(e){}\n"


def launch(p, mode, clear_hints=False, hostile=False):
    br = p.firefox.launch(headless=True)
    ctx = br.new_context(viewport={"width": 412, "height": 915}, has_touch=True,
                         user_agent=UA, locale="ru-RU", service_workers="block")
    extra = PRE + (HOSTILE if hostile else "") + (VOICES_JS % json.dumps(mode))
    init = ls_init(extra).replace("localStorage.setItem('vg-muted', '1');", "")
    if not clear_hints:
        init += "\ntry{ localStorage.setItem('vg-tts-hint', JSON.stringify(Date.now())); }catch(e){}\n"
    else:
        init = "window.__keepHints=1;\n" + init + "\ntry{ if(!sessionStorage.getItem('__clr')){ sessionStorage.setItem('__clr','1'); localStorage.removeItem('vg-tts-hint'); localStorage.removeItem('vg-brave-hint'); } }catch(e){}\n"
    ctx.add_init_script(init)
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.on("console", lambda m: errs.append("console:" + m.text) if m.type == "error" and "favicon" not in m.text else None)
    return br, ctx, page, errs


def shot(page, name):
    page.wait_for_timeout(200)
    path = os.path.join(OUT, f"{STAMP}-ff-{len(SHOTS)+1:02d}-{name}.png")
    page.screenshot(path=path, full_page=True)
    SHOTS.append(path)
    print("SHOT", path)


def to_client(page):
    goto(page)
    page.wait_for_timeout(1200)
    close_overlays(page)
    if page.locator("[data-role=client]").count():
        page.locator("[data-role=client]").first.click()
    close_overlays(page)
    page.wait_for_selector("[data-ton='3000']")


def expect_voice(page, name, label):
    page.locator("[data-ton='3000']").click()
    page.wait_for_timeout(700)
    uv = page.evaluate("() => window.__uttVoices")
    print(f"VOICES {label}:", uv)
    assert uv, f"[{label}] no speak"
    assert all(v[0] == name and v[1] == "ru-RU" for v in uv), f"[{label}] {uv}"
    print(f"OK {label}: voice={name}, lang=ru-RU")


def expect_silent_hint(page, label):
    body = page.inner_text(".sheet") if page.locator(".sheet").count() else ""
    print(f"HINT {label}:", body[:220].replace("\n", " "))
    assert "Firefox" in body or "firefox" in body.lower() or "Синтез речи" in body, body
    assert "Русский" in body or "Chrome" in body, body
    href = page.get_attribute("#tts-chrome", "href") or page.get_attribute("a.btn-grad", "href") or ""
    assert "package=com.android.chrome" in href, href
    close_overlays(page)
    if page.locator("[data-role=client]").count():
        page.locator("[data-role=client]").first.click()
        page.wait_for_timeout(500)
    uv = page.evaluate("() => window.__uttVoices")
    assert not uv, f"[{label}] spoke with foreign voice: {uv}"
    print(f"OK {label}: silent + Firefox hint + Chrome intent")


def open_check(page):
    close_overlays(page)
    page.locator("#vgchk").scroll_into_view_if_needed()
    page.locator("#vgchk").click()
    page.wait_for_selector("#vchk, .sheet:has-text('Проверка голоса')", timeout=8000)
    page.wait_for_timeout(2200)
    text = page.inner_text("#vchk") if page.locator("#vchk").count() else page.inner_text(".sheet")
    return text


def main():
    with sync_playwright() as p:
        # 1) стандартные ru-RU + Google
        br, ctx, page, errs = launch(p, "ru")
        to_client(page)
        expect_voice(page, "Google русский", "ru-RU")
        assert not errs, errs
        ctx.close(); br.close()

        # 2) lang=ru_RU
        br, ctx, page, errs = launch(p, "ru_underscore")
        to_client(page)
        expect_voice(page, "Pico TTS Russian", "ru_RU")
        assert not errs, errs
        ctx.close(); br.close()

        # 3) lang=rus
        br, ctx, page, errs = launch(p, "rus")
        to_client(page)
        expect_voice(page, "Russian TTS", "rus")
        assert not errs, errs
        ctx.close(); br.close()

        # 4) пустой lang, имя «Русский»
        br, ctx, page, errs = launch(p, "name_only")
        to_client(page)
        expect_voice(page, "Русский (системный)", "name-ru")
        assert not errs, errs
        ctx.close(); br.close()

        # 5) пустой lang, имя Google Russian
        br, ctx, page, errs = launch(p, "name_en")
        to_client(page)
        expect_voice(page, "Google Russian", "name-en")
        assert not errs, errs
        ctx.close(); br.close()

        # 6) нет русского — молчим + подсказка Firefox
        br, ctx, page, errs = launch(p, "noru", clear_hints=True)
        goto(page); page.wait_for_timeout(3200)
        expect_silent_hint(page, "noru")
        shot(page, "no-ru-hint")
        assert not errs, errs
        ctx.close(); br.close()

        # 7) пустой список голосов в Firefox — тоже молчим (не китайский default)
        br, ctx, page, errs = launch(p, "empty", clear_hints=True)
        goto(page); page.wait_for_timeout(3200)
        expect_silent_hint(page, "empty")
        assert not errs, errs
        ctx.close(); br.close()

        # 8) «Проверить голос» при враждебных API и без русского — панель открывается
        br, ctx, page, errs = launch(p, "noru", clear_hints=True, hostile=True)
        goto(page); page.wait_for_timeout(1500)
        close_overlays(page)
        text = open_check(page)
        print("CHECK noru/hostile:", text.replace("\n", " | ")[:500])
        assert "Проверка голоса" in page.inner_text("body")
        assert "Firefox" in text
        assert "Версия:" in text and re.search(r"v\d+", text)
        assert "Синтез речи" in text or "откройте в Chrome" in text or "Chrome" in text
        shot(page, "check-no-ru")
        # не должны говорить чужим голосом из проверки
        uv = page.evaluate("() => window.__uttVoices")
        assert not uv, f"check spoke without ru voice: {uv}"
        js_errs = [e for e in errs if "userActivation" not in e and "permissions" not in e and "brave" not in e]
        assert not js_errs, js_errs
        print("OK voice check opens in Firefox without ru voice, no app JS errors")
        ctx.close(); br.close()

        # 9) «Проверить голос» когда русский есть — панель, выбранный голос, без падения
        br, ctx, page, errs = launch(p, "ru_underscore", hostile=True)
        to_client(page)
        text = open_check(page)
        print("CHECK with ru:", text.replace("\n", " | ")[:500])
        assert "Firefox" in text and "Pico TTS Russian" in text
        assert "русских:" in text
        shot(page, "check-with-ru")
        js_errs = [e for e in errs if "userActivation" not in e and "permissions" not in e and "brave" not in e]
        assert not js_errs, js_errs
        print("OK voice check with ru_RU voice, panel lists selected voice")
        ctx.close(); br.close()

    print("ALL OK firefox")
    print("SHOTS", json.dumps(SHOTS, ensure_ascii=False))


if __name__ == "__main__":
    main()
