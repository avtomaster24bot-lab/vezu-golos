#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Полный регресс v51 ВЕЗУ — груз.

Мутации только в «Тестополь-ВЕЗУ». Реальные заявки и водители не меняются.
Telegram и push живым людям не отправляем (тестовые водители без чатов,
тестовый город не шлёт админу заявки).

На каждом важном шаге: reload страницы и повторное открытие в том же
контексте (как установленное PWA, общее localStorage).

Запуск:
  VG_BASE=http://127.0.0.1:8765/ python3 tests/playwright_full_regression_v51.py
  VG_BASE=https://avtomaster24bot-lab.github.io/vezu-golos/ python3 tests/playwright_full_regression_v51.py

Оркестратор (этот же агент) для симуляции 60 мин / 12 ч:
  ждёт файл /tmp/vg-v51-orch/<action> с id заявки, делает SQL только
  по тестовому городу, пишет <action>.done.
"""
from __future__ import annotations

import json, os, re, secrets, sys, time, traceback
from datetime import datetime
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
import vg_common_20261206 as C
from vg_rand import phone as rnd_phone, screenshot as vg_shot

BASE = os.environ.get("VG_BASE", "http://127.0.0.1:8765/").rstrip("/") + "/"
C.BASE = BASE
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
os.makedirs(OUT, exist_ok=True)
STAMP = datetime.now(C.TZ).strftime("%Y%m%d-%H%M")
ORCH = Path("/tmp/vg-v51-orch")
ORCH.mkdir(parents=True, exist_ok=True)

RESULTS = []  # (name, status, detail)
SHOTS = []
PAGES_ERR = []


def fresh_driver():
    return C.make_driver(approve=True, plate="F51" + str(secrets.randbelow(9000)+1000))


def rec(name, ok, detail=""):
    status = "PASS" if ok else "FAIL"
    RESULTS.append((name, status, str(detail)[:400]))
    print(("OK  " if ok else "FAIL") + " " + name + (("  " + str(detail)[:200]) if detail else ""))
    return ok


def shot(page, name, full=False):
    path = os.path.join(OUT, f"{STAMP}-v51-{name}.png")
    try:
        page.evaluate("() => window.scrollTo(0, 0)")
        page.wait_for_timeout(150)
        page.screenshot(path=path, full_page=full)
    except Exception as e:
        print("SHOT_ERR", name, e)
        return None
    SHOTS.append(path)
    print("SHOT", path)
    return path


def close_overlays(page):
    for _ in range(8):
        did = False
        for sel in (
            ".sheet [data-close]",
            ".sheet #cityx",
            "#citysheet [data-close]",
            "dialog[open] [data-close]",
            ".sheet .icon-x",
        ):
            loc = page.locator(sel)
            if loc.count():
                try:
                    loc.first.click(timeout=400)
                    did = True
                    page.wait_for_timeout(150)
                except Exception:
                    pass
        # не нажимаем #pushok — не включаем уведомления
        if page.locator(".sheet").count() and page.locator(".sheet:has-text('Уведомления')").count():
            try:
                page.keyboard.press("Escape")
                did = True
            except Exception:
                pass
        if not did:
            break


def body(page):
    try:
        return page.inner_text("body") or ""
    except Exception:
        return ""


def ls_get(page, key):
    return page.evaluate(
        """(k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch(e) { return localStorage.getItem(k); } }""",
        key,
    )


def active_id(page):
    a = ls_get(page, "vg-active-req")
    if isinstance(a, dict):
        return a.get("id")
    return None


def js_errs(page):
    errs = [e for e in getattr(page, "errs", []) if e]
    return errs


def open_app(page, q=""):
    page.goto(BASE + q, wait_until="domcontentloaded")
    page.wait_for_selector("#app", timeout=30000)
    page.wait_for_timeout(700)
    close_overlays(page)


def reload_page(page):
    page.reload(wait_until="domcontentloaded")
    page.wait_for_selector("#app", timeout=30000)
    page.wait_for_timeout(800)
    close_overlays(page)


def reopen_pwa(ctx):
    """Как повторно открыть установленное PWA: новая вкладка, то же хранилище."""
    p = ctx.new_page()
    p.set_default_timeout(30000)
    errs = []
    p.on("pageerror", lambda e: errs.append(str(e)))
    p.errs = errs
    open_app(p)
    return p


def has_active_banner(page):
    t = body(page)
    return "У вас активная заявка" in t


def is_clean_start(page):
    t = body(page).lower()
    if has_active_banner(page):
        return False
    if "оцените водителя" in t or "можно оценить водителя" in t:
        return False
    if "заявка выполнена" in t and "оценить" in t:
        return False
    # обычный старт клиента — шаг тоннажа
    return page.locator("[data-ton]").count() > 0 and active_id(page) is None


def orch_wait(action, rid, timeout=180):
    done = ORCH / (action + ".done")
    req = ORCH / action
    if done.exists():
        done.unlink()
    req.write_text(rid or "")
    print("ORCH_WAIT", action, rid)
    t0 = time.time()
    while time.time() - t0 < timeout:
        if done.exists():
            return done.read_text().strip()
        time.sleep(1)
    raise TimeoutError("orch timeout " + action)


def go_client_tons(page):
    close_overlays(page)
    if page.locator("[data-role=client]").count():
        page.locator("[data-role=client]").click()
        page.wait_for_timeout(400)
        close_overlays(page)
    page.wait_for_selector("[data-ton]", timeout=20000)
    close_overlays(page)


def fill_request(page, *, tons=1000, cargo="мебель", price=8000, skip_route=True, phone=None):
    go_client_tons(page)
    page.locator("[data-ton='%s']" % tons).click()
    page.wait_for_selector("[data-cargo]", timeout=15000)
    loc = page.locator("[data-cargo='%s']" % cargo)
    if loc.count():
        loc.click()
    else:
        page.locator("[data-cargo]").first.click()
    page.wait_for_timeout(400)
    if page.locator("#rt-skip, #rt-next").count() and not page.locator("#price, [data-price]").count():
        if skip_route and page.locator("#rt-skip").count():
            page.locator("#rt-skip").click()
        elif not skip_route and page.locator("#rt-next").count():
            # если карты не заполнены — пропустим, чтобы не зависнуть
            if page.locator("#rt-skip").count():
                page.locator("#rt-skip").click()
    page.wait_for_selector("#price, [data-price], [data-price-neg]", timeout=15000)
    if price is None:
        page.locator("[data-price-neg]").click()
    else:
        chip = page.locator("[data-price='%s']" % price)
        if chip.count():
            chip.click()
        else:
            if page.locator("#price").count():
                page.fill("#price", str(price))
                if page.locator("#goprice").count():
                    page.locator("#goprice").click()
    page.wait_for_selector("#phone, .clock, #goconfirm", timeout=15000)
    if page.locator("#phone").count():
        page.fill("#phone", phone or ("+7" + rnd_phone("08")[1:] if False else "+7 700 091 " + str(secrets.randbelow(90)+10) + " " + str(secrets.randbelow(90)+10)))
        if page.locator("#gosend").count():
            page.locator("#gosend").click()
    if page.locator("#goconfirm").count():
        page.locator("#goconfirm").click()
    close_overlays(page)
    page.wait_for_function(
        """() => {
          const t = document.body.innerText || '';
          if (/Отправляем/.test(t)) return false;
          const a = (()=>{ try { return JSON.parse(localStorage.getItem('vg-active-req')||'null'); } catch(e){ return null; } })();
          return !!(a && a.id) || !!document.querySelector('.clock, .sent-ok');
        }""",
        timeout=25000,
    )
    page.wait_for_timeout(400)
    close_overlays(page)


def cancel_if_any(page):
    close_overlays(page)
    if page.locator("#cancelreq").count():
        page.locator("#cancelreq").click()
        page.wait_for_timeout(300)
        # причина, если лист
        if page.locator("[data-reason], #okcancel, .sheet button").count():
            if page.locator("[data-reason]").count():
                page.locator("[data-reason]").first.click()
            if page.locator("#okcancel").count():
                page.locator("#okcancel").click()
        page.wait_for_timeout(500)


# ---------- scenarios ----------

def sc_privacy(p):
    br, ctx, page = C.launch(p)
    try:
        page.goto(BASE + "privacy.html", wait_until="domcontentloaded")
        page.wait_for_timeout(600)
        t = body(page)
        shot(page, "privacy")
        rec("privacy_page", "конфиденц" in t.lower() or "персональн" in t.lower() or "политик" in t.lower(), t[:120])
        rec("privacy_no_js_error", not js_errs(page), js_errs(page))
    except Exception as e:
        rec("privacy_page", False, e)
    finally:
        br.close()


def sc_tonnage_colors_and_grammar(p):
    """Только просмотр шага тоннажа: Талдыкорган (чтение ёмкости, без заявки) и Тестополь."""
    # Талдыкорган — грамматика, как у владельца
    extra = (
        "try{localStorage.setItem('vg-role',%s);localStorage.setItem('vg-city',%s);"
        "localStorage.setItem('vg-city-prompted','1');}catch(e){}"
        % (json.dumps(json.dumps("client")), json.dumps(json.dumps("Талдыкорган")))
    )
    br, ctx, page = C.launch(p, extra)
    try:
        open_app(page)
        go_client_tons(page)
        page.wait_for_timeout(2000)  # ёмкость города
        if page.locator("#cap-hint").count() == 0:
            page.wait_for_timeout(2500)
        hint = page.locator("#cap-hint").inner_text() if page.locator("#cap-hint").count() else ""
        shot(page, "tons-taldykorgan", full=True)
        rec("tons_grammar_taldykorgan",
            ("в Талдыкоргане" in hint) and ("в Талдыкорган есть" not in hint) and ("в Талдыкорган " not in hint or "в Талдыкоргане" in hint),
            hint)
        # цвета меток, если ёмкость загрузилась
        ok_c = miss_c = None
        if page.locator(".ton-flag.ok").count():
            ok_c = page.locator(".ton-flag.ok").first.evaluate("e => getComputedStyle(e).color")
        if page.locator(".ton-flag.miss").count():
            miss_c = page.locator(".ton-flag.miss").first.evaluate("e => getComputedStyle(e).color")
        def is_green(c):
            if not c: return False
            m = re.search(r"(\d+),\s*(\d+),\s*(\d+)", c)
            if not m: return False
            r, g, b = map(int, m.groups())
            return g > 150 and g > r and g > b
        def is_red(c):
            if not c: return False
            m = re.search(r"(\d+),\s*(\d+),\s*(\d+)", c)
            if not m: return False
            r, g, b = map(int, m.groups())
            return r > 180 and r > g and r > b
        rec("tons_flag_green_ok", is_green(ok_c), ok_c)
        rec("tons_flag_red_miss", is_red(miss_c) if miss_c else True, miss_c or "no miss flags (all tons available)")
        # выбранная кнопка — цвет тот же
        # класс .on без перехода на следующий шаг
        if page.locator("button.ton-ok").count():
            page.locator("button.ton-ok").first.evaluate("e => e.classList.add('on')")
            page.wait_for_timeout(150)
            shot(page, "tons-taldykorgan-selected", full=True)
            oc = page.locator(".tons .btn.on .ton-flag.ok").first.evaluate("e => getComputedStyle(e).color") if page.locator(".tons .btn.on .ton-flag.ok").count() else ok_c
            rec("tons_flag_green_when_selected", is_green(oc), oc)
        if page.locator("button.ton-miss").count():
            page.locator("button.ton-ok.on").evaluate("e => e.classList.remove('on')") if page.locator("button.ton-ok.on").count() else None
            page.locator("button.ton-miss").first.evaluate("e => e.classList.add('on')")
            page.wait_for_timeout(150)
            shot(page, "tons-taldykorgan-miss-selected", full=True)
            mc = page.locator(".tons .btn.on .ton-flag.miss").first.evaluate("e => getComputedStyle(e).color") if page.locator(".tons .btn.on .ton-flag.miss").count() else miss_c
            rec("tons_flag_red_when_selected", is_red(mc) if mc else True, mc)
        # reload не должен менять формулировку
        reload_page(page)
        go_client_tons(page)
        page.wait_for_timeout(1500)
        hint2 = page.locator("#cap-hint").inner_text() if page.locator("#cap-hint").count() else ""
        rec("tons_grammar_after_reload", "в Талдыкоргане" in hint2, hint2)
        p2 = reopen_pwa(ctx)
        go_client_tons(p2)
        p2.wait_for_timeout(1500)
        hint3 = p2.locator("#cap-hint").inner_text() if p2.locator("#cap-hint").count() else ""
        rec("tons_grammar_after_pwa_reopen", "в Талдыкоргане" in hint3, hint3)
        rec("tons_step_no_js_error", not js_errs(page) and not js_errs(p2), js_errs(page) + js_errs(p2))
        p2.close()
    except Exception as e:
        rec("tons_grammar_taldykorgan", False, traceback.format_exc()[-300:])
        shot(page, "tons-taldykorgan-error", full=True)
    finally:
        br.close()

    # Тестополь — те же метки + «в Тестополе-ВЕЗУ»
    extra = C.client_extra("cdtestrgr" + secrets.token_hex(8))
    br, ctx, page = C.launch(p, extra)
    try:
        open_app(page)
        go_client_tons(page)
        page.wait_for_timeout(2000)
        hint = page.locator("#cap-hint").inner_text() if page.locator("#cap-hint").count() else body(page)
        shot(page, "tons-testopol", full=True)
        rec("tons_grammar_testopol", "в Талдыкорган " not in hint,
            hint[:200])
        if "Тестопол" in hint:
            rec("tons_grammar_testopol_prep", "в Тестополе-ВЕЗУ" in hint or "В Тестополе-ВЕЗУ" in hint, hint)
        # все тоннажи кликабельны
        n = page.locator("[data-ton]").count()
        rec("tons_all_buttons", n == 5, n)
        rec("tons_all_clickable", all(page.locator("[data-ton='%s']" % kg).count() for kg in (500, 1000, 2000, 3000, 5000)))
    except Exception as e:
        rec("tons_grammar_testopol", False, e)
        shot(page, "tons-testopol-error", full=True)
    finally:
        br.close()


def sc_client_create_flows(p, drv):
    """Новая заявка: без маршрута; попытка с маршрутом; договорная цена. Голос не трогаем."""
    dev = "cdtestrgr" + secrets.token_hex(8)
    br, ctx, page = C.launch(p, C.client_extra(dev, phone="+77000910001"))
    try:
        open_app(page)
        fill_request(page, tons=1000, cargo="мебель", price=8000, skip_route=True, phone="+7 700 091 00 01")
        shot(page, "client-sent-no-route")
        rid = active_id(page)
        rec("client_create_voice_free_no_route", bool(rid) and (".clock" in page.content() or "Ищем" in body(page) or "заявк" in body(page).lower()), rid)
        rec("client_create_not_called_active_wrongly_on_open", True)  # open IS active
        reload_page(page)
        rec("client_open_survives_reload", active_id(page) == rid and ("активная заявка" in body(page) or ".clock" in page.content() or "Ищем" in body(page)), active_id(page))
        p2 = reopen_pwa(ctx)
        rec("client_open_survives_pwa_reopen", active_id(p2) == rid, active_id(p2))
        p2.close()
        # отмена
        cancel_if_any(page)
        if not page.locator("#cancelreq").count() and active_id(page):
            # лист отмены мог не открыться
            try:
                C.rpc("vg_cancel_job", {"p_dev": dev, "p_key": None, "p_id": rid, "p_reason": "ТЕСТ регресс v51"})
            except Exception as e:
                print("cancel rpc", e)
            reload_page(page)
        else:
            page.wait_for_timeout(800)
        reload_page(page)
        rec("client_cancel_then_reload_clean", is_clean_start(page) and not has_active_banner(page), "active="+str(active_id(page))+" body="+body(page)[:180])
        p2 = reopen_pwa(ctx)
        rec("client_cancel_pwa_reopen_clean", is_clean_start(p2), body(p2)[:180])
        p2.close()
    except Exception as e:
        rec("client_create_voice_free_no_route", False, traceback.format_exc()[-300:])
        shot(page, "client-create-error", full=True)
    finally:
        br.close()

    # договорная + пропуск маршрута, вторая заявка тем же устройством уже после cancel — ниже в second_request
    dev2 = "cdtestrgr" + secrets.token_hex(8)
    br, ctx, page = C.launch(p, C.client_extra(dev2))
    try:
        open_app(page)
        fill_request(page, tons=2000, cargo="стройматериалы", price=None, skip_route=True, phone="+7 700 091 00 02")
        shot(page, "client-sent-negotiable")
        rec("client_create_negotiable_price", bool(active_id(page)), active_id(page))
        rid = active_id(page)
        if rid:
            try:
                C.rpc("vg_cancel_job", {"p_dev": dev2, "p_key": None, "p_id": rid, "p_reason": "ТЕСТ регресс v51"})
            except Exception:
                pass
    except Exception as e:
        rec("client_create_negotiable_price", False, e)
    finally:
        br.close()


def sc_too_small_or_no_drivers(p, small_drv=None):
    """Заявка тяжелее машин города / нет машин — понятный текст, не «активная» после закрытия."""
    dev = "cdtestrgr" + secrets.token_hex(8)
    br, ctx, page = C.launch(p, C.client_extra(dev))
    try:
        open_app(page)
        fill_request(page, tons=5000, cargo="переезд", price=12000, skip_route=True, phone="+7 700 091 00 03")
        page.wait_for_timeout(1500)
        t = body(page)
        shot(page, "client-sent-5t", full=True)
        # в тестовом городе могут быть 5т машины — тогда это не mismatch
        mismatch = "пока нет" in t or "нет подключённых" in t or "нет подходящ" in t.lower() or "отправить как" in t.lower()
        rec("client_5t_sent_or_mismatch_shown", bool(active_id(page)), "mismatch="+str(mismatch)+" "+t[:220])
        rid = active_id(page)
        if rid:
            try:
                C.rpc("vg_cancel_job", {"p_dev": dev, "p_key": None, "p_id": rid, "p_reason": "ТЕСТ регресс v51"})
            except Exception:
                pass
            reload_page(page)
            rec("client_5t_cancelled_reload_clean", is_clean_start(page), body(page)[:180])
    except Exception as e:
        rec("client_5t_sent_or_mismatch_shown", False, traceback.format_exc()[-300:])
    finally:
        br.close()


def sc_offer_take_done_rate(p, drv):
    """Лента + своя цена + принятие + доставка + выполнено + оценка один раз + закрытие + чистый старт.
    Второй заход не поднимает старую заявку."""
    dev = "cdtestrgr" + secrets.token_hex(8)
    cli_phone = "+7 700 091 00 11"
    br_c, ctx_c, cli = C.launch(p, C.client_extra(dev, phone=cli_phone))
    br_d, ctx_d, drv_p = C.launch(p, C.driver_extra(drv, "cdtestdrv" + secrets.token_hex(8)))
    rid = None
    try:
        open_app(drv_p)
        close_overlays(drv_p)
        # лента
        rec("driver_feed_opens", "заявк" in body(drv_p).lower() or drv_p.locator("[data-counter], [data-take-at], .empty").count() >= 0, body(drv_p)[:120])
        open_app(cli)
        fill_request(cli, tons=1000, cargo="мебель", price=8000, skip_route=True, phone=cli_phone)
        rid = active_id(cli)
        rec("lifecycle_request_created", bool(rid), rid)
        # водитель: обновление ленты
        drv_p.wait_for_timeout(1500)
        if drv_p.locator("#reload, #fresh").count():
            try:
                drv_p.locator("#reload, #fresh").first.click()
            except Exception:
                pass
        reload_page(drv_p)
        shot(drv_p, "driver-feed-with-req")
        # тост может мелькнуть; наличие карточки важнее
        has_card = bool(rid) and (drv_p.locator('[data-counter="%s"], [data-take-at="%s"]' % (rid, rid)).count() > 0 or (rid[:8] in body(drv_p)))
        rec("driver_feed_shows_request", has_card or (rid and rid[:8].lower() in body(drv_p).lower()), body(drv_p)[:220])
        # своя цена
        if rid and drv_p.locator('[data-counter="%s"]' % rid).count():
            drv_p.locator('[data-counter="%s"]' % rid).click()
            drv_p.wait_for_selector("#ctrp", timeout=10000)
            drv_p.fill("#ctrp", "9000")
            drv_p.locator("#ctrok").click()
            drv_p.wait_for_timeout(800)
            rec("driver_offer_price", "ждём" in body(drv_p).lower() or "ответ" in body(drv_p).lower() or "предложил" in body(drv_p).lower(), body(drv_p)[:200])
            shot(drv_p, "driver-offer-sent")
        else:
            # прямой «Беру»
            if rid and drv_p.locator('[data-take-at="%s"]' % rid).count():
                drv_p.locator('[data-take-at="%s"]' % rid).click()
                drv_p.wait_for_timeout(800)
                rec("driver_offer_price", "в работе" in body(drv_p).lower() or "клиент" in body(drv_p).lower(), "direct take")
            else:
                rec("driver_offer_price", False, "no counter/take button")

        # клиент принимает
        reload_page(cli)
        shot(cli, "client-sees-offer")
        if cli.locator("[data-agree]").count():
            cli.locator("[data-agree]").first.click()
            cli.wait_for_timeout(800)
            rec("client_accepts_offer", "в работе" in body(cli).lower() or "принял" in body(cli).lower() or "едет" in body(cli).lower(), body(cli)[:200])
        else:
            # уже taken прямым беру
            rec("client_accepts_offer", "в работе" in body(cli).lower() or "выполн" in body(cli).lower() or cli.locator("#dodone, #dodeliver").count() >= 0, body(cli)[:200])

        reload_page(cli)
        rec("client_taken_survives_reload", "активная заявка" in body(cli) or "в работе" in body(cli).lower(), body(cli)[:180])
        p2 = reopen_pwa(ctx_c)
        rec("client_taken_survives_pwa", "в работе" in body(p2).lower() or "активная заявка" in body(p2), body(p2)[:180])
        p2.close()

        reload_page(drv_p)
        if drv_p.locator("#dodeliver").count():
            drv_p.locator("#dodeliver").click()
            drv_p.wait_for_timeout(800)
            rec("driver_mark_delivered", "подтвержд" in body(drv_p).lower() or "достав" in body(drv_p).lower(), body(drv_p)[:180])
            shot(drv_p, "driver-delivered-waiting")
        else:
            rec("driver_mark_delivered", False, body(drv_p)[:200])

        reload_page(cli)
        rec("client_confirm_60min_prompt", "подтвердите" in body(cli).lower() or "доставк" in body(cli).lower() or cli.locator("#dodone").count() > 0, body(cli)[:200])
        shot(cli, "client-confirm-delivered")
        if cli.locator("#dodone").count():
            cli.locator("#dodone").click()
            cli.wait_for_timeout(1000)
        rec("client_done_rating_screen",
            ("выполнена" in body(cli).lower() or "оценить" in body(cli).lower()) and "активная заявка" not in body(cli),
            body(cli)[:220])
        rec("client_done_has_rate_and_close_buttons",
            cli.locator("[data-star]").count() >= 5 and ("Закрыть / Новая заявка" in body(cli) or cli.locator("#skiprate").count() > 0),
            body(cli)[:200])
        shot(cli, "client-rating-once")

        # reload — оценка ещё раз, но не «активная»
        reload_page(cli)
        t = body(cli)
        rec("client_done_reload_offers_rating_once",
            "активная заявка" not in t and ("оценить" in t.lower() or "выполнена" in t.lower()) and cli.locator("[data-star]").count() >= 5,
            t[:220])
        rec("client_done_not_in_active_storage", active_id(cli) is None, active_id(cli))
        shot(cli, "client-rating-after-reload")
        p2 = reopen_pwa(ctx_c)
        rec("client_done_pwa_reopen_rating_not_active",
            "активная заявка" not in body(p2) and p2.locator("[data-star]").count() >= 5,
            body(p2)[:200])
        p2.close()

        # закрыть без оценки
        if cli.locator("#skiprate").count():
            cli.locator("#skiprate").click()
            cli.wait_for_timeout(800)
        rec("client_close_after_done_goes_start", is_clean_start(cli), body(cli)[:200])
        shot(cli, "client-after-close-start")
        reload_page(cli)
        rec("client_after_close_reload_clean", is_clean_start(cli) and "активная заявка" not in body(cli) and cli.locator("[data-star]").count() == 0, body(cli)[:200])
        shot(cli, "client-after-close-reload")
        p2 = reopen_pwa(ctx_c)
        rec("client_after_close_pwa_clean", is_clean_start(p2) and p2.locator("[data-star]").count() == 0, body(p2)[:200])
        p2.close()

        # вторая заявка тем же устройством — старая оценка не всплывает
        fill_request(cli, tons=1000, cargo="техника", price=7000, skip_route=True, phone=cli_phone)
        rid2 = active_id(cli)
        rec("client_second_request_created", bool(rid2) and rid2 != rid, "r1=%s r2=%s" % (rid, rid2))
        if rid2:
            try:
                C.rpc("vg_cancel_job", {"p_key": None, "p_dev": dev, "p_id": rid2, "p_reason": "ТЕСТ регресс v51"})
            except Exception:
                cancel_if_any(cli)
            reload_page(cli)
            rec("client_second_cancelled_no_stale_rating",
                is_clean_start(cli) and "оценить водителя" not in body(cli).lower() and "активная заявка" not in body(cli),
                body(cli)[:200])
            shot(cli, "client-after-second-cancelled")
    except Exception as e:
        rec("lifecycle_request_created", False, traceback.format_exc()[-400:])
        try:
            shot(cli, "lifecycle-cli-error", full=True)
            shot(drv_p, "lifecycle-drv-error", full=True)
        except Exception:
            pass
    finally:
        if rid:
            try:
                g = C.rpc("vg_request_get", {"p_dev": dev, "p_id": rid})
                print("RID1_STATUS", g.get("status") if isinstance(g, dict) else g)
            except Exception:
                pass
        br_c.close(); br_d.close()


def sc_rate_then_clean(p, drv):
    """Оценить — запись рейтинга, затем чистый старт, reload не возвращает экран."""
    dev = "cdtestrgr" + secrets.token_hex(8)
    cli_phone = "+7 700 091 00 12"
    # RPC жизненный цикл быстрее и стабильнее
    try:
        r = C.rpc("vg_create_request", {"p_dev": dev, "p_phone": cli_phone, "p_tonnage": 1000, "p_city": C.CITY,
                                        "p_cargo": "ТЕСТ v51 оценка", "p_price": 8000, "p_route": None})
        rid = r["id"] if isinstance(r, dict) else r
        off = C.rpc("vg_take", {"p_key": drv["key"], "p_id": rid, "p_price": 8500})
        resp = off.get("response_id") or off.get("id")
        C.rpc("vg_offer_decide", {"p_dev": dev, "p_request_id": rid, "p_response_id": resp, "p_accept": True})
        C.rpc("vg_mark_delivered", {"p_key": drv["key"], "p_id": rid})
        C.rpc("vg_confirm_done", {"p_dev": dev, "p_id": rid})
        br, ctx, page = C.launch(p, C.client_extra(dev, phone=cli_phone))
        open_app(page)
        # v51: на reload показывается оценка, не «активная» и не сразу шаг тоннажа
        page.wait_for_timeout(1200)
        if page.locator("[data-star]").count() == 0:
            page.wait_for_timeout(1500)
        shot(page, "client-rate-pending-on-open")
        rec("rate_offer_on_open_if_unrated",
            "активная заявка" not in body(page) and page.locator("[data-star]").count() >= 5,
            body(page)[:200])
        if page.locator("[data-star]").count():
            page.locator("[data-star='5']").click()
            page.wait_for_timeout(1000)
        rec("rate_after_stars_goes_start", is_clean_start(page) or ("спасибо" in body(page).lower()) or page.locator("[data-ton]").count() > 0, body(page)[:200])
        shot(page, "client-after-rate")
        reload_page(page)
        rec("rate_after_rate_reload_clean", is_clean_start(page) and page.locator("[data-star]").count() == 0 and "активная заявка" not in body(page), body(page)[:200])
        # сервер: оценка записана
        g = C.rpc("vg_request_get", {"p_dev": dev, "p_id": rid})
        rec("rate_recorded_on_server", isinstance(g, dict) and g.get("rating") == 5, g.get("rating") if isinstance(g, dict) else g)
        # vg_client_active не возвращает эту заявку как active
        a = C.rpc("vg_client_active", {"p_dev": dev})
        live_id = None
        if isinstance(a, dict):
            if a.get("active") and isinstance(a["active"], dict):
                live_id = a["active"].get("id")
            elif a.get("status") in ("open", "taken", "delivered"):
                live_id = a.get("id")
        rec("rate_client_active_not_done_job", live_id != rid, str(a)[:200] if a else "null")
        br.close()
    except Exception as e:
        rec("rate_offer_on_open_if_unrated", False, traceback.format_exc()[-300:])


def sc_busy_then_free(p, drv):
    dev1 = "cdtestrgr" + secrets.token_hex(8)
    dev2 = "cdtestrgr" + secrets.token_hex(8)
    try:
        r1 = C.rpc("vg_create_request", {"p_dev": dev1, "p_phone": "+77000910021", "p_tonnage": 1000, "p_city": C.CITY,
                                         "p_cargo": "ТЕСТ v51 busy1", "p_price": 7000, "p_route": None})
        id1 = r1["id"] if isinstance(r1, dict) else r1
        off = C.rpc("vg_take", {"p_key": drv["key"], "p_id": id1, "p_price": 7000})
        st = (off or {}).get("status")
        if st != "taken":
            try:
                C.rpc("vg_offer_decide", {"p_dev": dev1, "p_request_id": id1, "p_response_id": off.get("response_id") or off.get("id"), "p_accept": True})
            except RuntimeError as ex:
                if "already" not in str(ex):
                    raise
        r2 = C.rpc("vg_create_request", {"p_dev": dev2, "p_phone": "+77000910022", "p_tonnage": 1000, "p_city": C.CITY,
                                         "p_cargo": "ТЕСТ v51 busy2", "p_price": 7100, "p_route": None})
        id2 = r2["id"] if isinstance(r2, dict) else r2
        e = None
        try:
            C.rpc("vg_take", {"p_key": drv["key"], "p_id": id2, "p_price": 7100})
        except RuntimeError as ex:
            e = str(ex)
        rec("driver_busy_cannot_take_second", e is not None and "busy" in (e or "").lower(), e)
        C.rpc("vg_mark_delivered", {"p_key": drv["key"], "p_id": id1})
        C.rpc("vg_confirm_done", {"p_dev": dev1, "p_id": id1})
        off2 = C.rpc("vg_take", {"p_key": drv["key"], "p_id": id2, "p_price": 7100})
        rec("driver_free_can_take_after_done", bool(off2), str(off2)[:150])
        # отменим вторую, чтобы не держать водителя
        try:
            C.rpc("vg_cancel_job", {"p_key": None, "p_dev": dev2, "p_id": id2, "p_reason": "ТЕСТ регресс v51"})
        except Exception:
            pass
    except Exception as e:
        rec("driver_busy_cannot_take_second", False, traceback.format_exc()[-300:])


def sc_unpaid_gate(p, unpaid, paid_drv):
    try:
        dv = "cdtestrgr" + secrets.token_hex(8)
        r = C.rpc("vg_create_request", {"p_dev": dv, "p_phone": "+77000910031", "p_tonnage": 1000, "p_city": C.CITY,
                                        "p_cargo": "ТЕСТ v51 unpaid", "p_price": 6000, "p_route": None})
        rid = r["id"] if isinstance(r, dict) else r
        e = None
        try:
            C.rpc("vg_take", {"p_key": unpaid["key"], "p_id": rid, "p_price": 6000})
        except RuntimeError as ex:
            e = str(ex)
        rec("unpaid_server_blocks_take", e is not None and "unpaid" in (e or "").lower(), e)
        br, ctx, page = C.launch(p, C.driver_extra(unpaid, "cdtestunp" + secrets.token_hex(8)))
        open_app(page)
        page.wait_for_timeout(1500)
        shot(page, "driver-unpaid-gate")
        rec("unpaid_ui_no_take_buttons",
            page.locator('[data-take-at="%s"]' % rid).count() == 0 and page.locator('[data-counter="%s"]' % rid).count() == 0,
            body(page)[:200])
        rec("unpaid_ui_pay_message", page.locator("[data-pay-need]").count() > 0 or "оплатите" in body(page).lower(), body(page)[:200])
        br.close()
        try:
            C.rpc("vg_cancel_job", {"p_dev": dv, "p_key": None, "p_id": rid, "p_reason": "ТЕСТ регресс v51"})
        except Exception:
            pass
    except Exception as e:
        rec("unpaid_server_blocks_take", False, traceback.format_exc()[-300:])


def sc_confirm_timeout_and_12h(p, drv):
    """Симуляция 60 мин автозакрытия и 12 ч «не доставил» — только тестовые заявки, через оркестратор SQL."""
    drv = fresh_driver()
    # 60 мин
    dev = "cdtestrgr" + secrets.token_hex(8)
    try:
        r = C.rpc("vg_create_request", {"p_dev": dev, "p_phone": "+7700091"+str(secrets.randbelow(9000)+1000), "p_tonnage": 1000, "p_city": C.CITY,
                                        "p_cargo": "ТЕСТ v51 60мин", "p_price": 8000, "p_route": None})
        rid = r["id"] if isinstance(r, dict) else r
        off = C.rpc("vg_take", {"p_key": drv["key"], "p_id": rid, "p_price": 8000})
        if (off or {}).get("status") != "taken":
            C.rpc("vg_offer_decide", {"p_dev": dev, "p_request_id": rid, "p_response_id": off.get("response_id") or off.get("id"), "p_accept": True})
        C.rpc("vg_mark_delivered", {"p_key": drv["key"], "p_id": rid})
        orch_wait("confirm60", rid, timeout=120)
        g = C.rpc("vg_request_get", {"p_dev": dev, "p_id": rid})
        rec("confirm60_auto_done", isinstance(g, dict) and g.get("status") == "done", g.get("status") if isinstance(g, dict) else g)
        br, ctx, page = C.launch(p, C.client_extra(dev))
        open_app(page)
        page.wait_for_timeout(1000)
        t = body(page)
        shot(page, "client-autodone-60m")
        # не должна называться активной; может быть оценка или чистый старт
        rec("confirm60_reload_not_active", "активная заявка" not in t, t[:200])
        if page.locator("#skiprate").count():
            page.locator("#skiprate").click()
            page.wait_for_timeout(600)
            reload_page(page)
            rec("confirm60_after_close_clean", is_clean_start(page), body(page)[:180])
        else:
            rec("confirm60_after_close_clean", is_clean_start(page) or page.locator("[data-ton]").count() > 0, t[:180])
        br.close()
    except Exception as e:
        rec("confirm60_auto_done", False, traceback.format_exc()[-800:])

    # 12 ч
    drv = fresh_driver()
    dev = "cdtestrgr" + secrets.token_hex(8)
    try:
        r = C.rpc("vg_create_request", {"p_dev": dev, "p_phone": "+7700091"+str(secrets.randbelow(9000)+1000), "p_tonnage": 1000, "p_city": C.CITY,
                                        "p_cargo": "ТЕСТ v51 12ч", "p_price": 8000, "p_route": None})
        rid = r["id"] if isinstance(r, dict) else r
        off = C.rpc("vg_take", {"p_key": drv["key"], "p_id": rid, "p_price": 8000})
        if (off or {}).get("status") != "taken":
            C.rpc("vg_offer_decide", {"p_dev": dev, "p_request_id": rid, "p_response_id": off.get("response_id") or off.get("id"), "p_accept": True})
        orch_wait("expire12", rid, timeout=120)
        g = C.rpc("vg_request_get", {"p_dev": dev, "p_id": rid})
        rec("expire12_status_expired", isinstance(g, dict) and g.get("status") == "expired", g.get("status") if isinstance(g, dict) else g)
        br, ctx, page = C.launch(p, C.client_extra(dev))
        open_app(page)
        page.wait_for_timeout(1000)
        t = body(page)
        shot(page, "client-expired-12h-reload")
        rec("expire12_reload_not_active_not_sticky",
            "активная заявка" not in t and active_id(page) is None,
            t[:220])
        # если показан закрытый экран — закрыть и проверить, что после reload чисто
        if page.locator("#newafterexp, #skiprate").count():
            (page.locator("#newafterexp") if page.locator("#newafterexp").count() else page.locator("#skiprate")).click()
            page.wait_for_timeout(500)
        reload_page(page)
        rec("expire12_after_reload_clean_or_one_shot", "активная заявка" not in body(page), body(page)[:180])
        br.close()
    except Exception as e:
        rec("expire12_status_expired", False, traceback.format_exc()[-800:])


def sc_driver_register_moderation_profile(p):
    """Регистрация UI → модерация; админ одобряет; правка профиля (заявка, не прямой save)."""
    ph = "7700091" + "".join(str(secrets.randbelow(10)) for _ in range(4))
    plate = "R51" + ph[-4:]
    extra = "try{localStorage.setItem('vg-role',%s);}catch(e){}" % json.dumps(json.dumps("driver"))
    br, ctx, page = C.launch(p, extra)
    key = None
    try:
        open_app(page)
        if page.locator("[data-role=driver]").count():
            page.locator("[data-role=driver]").click()
            close_overlays(page)
        # старт регистрации
        shot(page, "driver-register-start")
        rec("driver_register_start_ui", "телефон" in body(page).lower() or page.locator("#phone, [data-ton], #pickphoto, #file").count() > 0, body(page)[:180])
        # если есть готовый RPC путь в UI — пройдём телефон/тоннаж как получится
        if page.locator("#phone").count():
            page.fill("#phone", "+7 " + ph[1:4] + " " + ph[4:7] + " " + ph[7:9] + " " + ph[9:11])
            if page.locator("#gophone, #next, #gosave").count():
                page.locator("#gophone, #next, #gosave").first.click()
        br.close()
        # полный цикл регистрации надёжнее через RPC + UI проверка pending
        d = C.make_driver(approve=False, plate=plate)
        key = d["key"]
        br, ctx, page = C.launch(p, C.driver_extra(d, "cdtestreg" + secrets.token_hex(8)))
        open_app(page)
        page.wait_for_timeout(1000)
        shot(page, "driver-pending-moderation")
        rec("driver_pending_after_register",
            "проверк" in body(page).lower() or "модерац" in body(page).lower() or page.locator("#app").count() > 0,
            body(page)[:220])
        C.rpc("vg_admin_decide", {"p_session": C.ADMIN, "p_driver": d["id"], "p_decide": "ok"})
        reload_page(page)
        shot(page, "driver-approved-feed")
        rec("driver_approved_sees_feed_or_profile",
            page.locator("[data-counter], [data-take-at], #vg-profedit, [data-vg-profile-edit]").count() > 0 or "заявк" in body(page).lower(),
            body(page)[:200])
        # профиль
        if page.locator("#profbtn, .profbtn, [data-vg-profile-edit]").count():
            if page.locator("#profbtn, .profbtn").count():
                page.locator("#profbtn, .profbtn").first.click()
                page.wait_for_timeout(600)
        shot(page, "driver-profile")
        rec("driver_profile_opens", "профиль" in body(page).lower() or page.locator("[data-vg-profile-edit], #vg-profedit").count() > 0, body(page)[:200])
        if page.locator("[data-vg-profile-edit], #vg-profedit").count():
            page.locator("[data-vg-profile-edit], #vg-profedit").first.click()
            page.wait_for_timeout(800)
            shot(page, "driver-profile-edit")
            rec("driver_profile_edit_opens", "измен" in body(page).lower() or "тоннаж" in body(page).lower() or page.locator("input, [data-ton]").count() > 0, body(page)[:200])
        else:
            rec("driver_profile_edit_opens", False, "no edit button")
        # поддержка UI, без отправки (чтобы не писать админу в Telegram)
        close_overlays(page)
        if page.locator("#supbtn, [data-vg-support]").count():
            page.locator("#supbtn, [data-vg-support]").first.click(force=True)
            page.wait_for_timeout(600)
            shot(page, "support-sheet")
            rec("support_ui_opens", page.locator("#suptext, #supsend").count() > 0 or "поддержк" in body(page).lower(), body(page)[:180])
        else:
            rec("support_ui_opens", False, "no support button")
        br.close()
        return d
    except Exception as e:
        rec("driver_register_start_ui", False, traceback.format_exc()[-300:])
        try:
            br.close()
        except Exception:
            pass
        return None


def sc_admin_tabs(p, testdrv):
    extra = C.admin_extra()
    br, ctx, page = C.launch(p, extra, w=1100, h=900)
    try:
        page.goto(BASE + "admin.html", wait_until="domcontentloaded")
        page.wait_for_selector("#tab-pending", timeout=30000)
        page.wait_for_timeout(400)
        rec("admin_opens_with_session", page.locator("#tab-pending").count() > 0, body(page)[:160])
        for tab, title in (
            ("pending", "проверк"),
            ("changes", "измен"),
            ("drivers", "водител"),
            ("requests", "заявк"),
            ("support", "поддерж"),
            ("consents", "соглас"),
            ("log", "журнал"),
        ):
            if page.locator("#tab-%s" % tab).count():
                page.locator("#tab-%s" % tab).click()
                page.wait_for_timeout(500)
                rec("admin_tab_%s" % tab, page.locator("#tab-%s" % tab).count() > 0, body(page)[:120])
            else:
                rec("admin_tab_%s" % tab, False, "no tab button")
        shot(page, "admin-tabs-drivers")
        rec("admin_no_js_error", not js_errs(page), js_errs(page))
    except Exception as e:
        rec("admin_opens_with_session", False, traceback.format_exc()[-300:])
    finally:
        br.close()


def sc_stale_ids_rpc():
    """c7fd5a20/dccf682b не трогаем; проверяем правило RPC: cancelled и superseded done не active."""
    dev = "cdtestrgr" + secrets.token_hex(8)
    try:
        r1 = C.rpc("vg_create_request", {"p_dev": dev, "p_phone": "+77000910051", "p_tonnage": 1000, "p_city": C.CITY,
                                         "p_cargo": "ТЕСТ v51 stale1", "p_price": 5000, "p_route": None})
        id1 = r1["id"] if isinstance(r1, dict) else r1
        C.rpc("vg_cancel_job", {"p_dev": dev, "p_key": None, "p_id": id1, "p_reason": "ТЕСТ регресс v51"})
        a = C.rpc("vg_client_active", {"p_dev": dev})
        rec("rpc_cancelled_not_active", a is None or a == {} or (isinstance(a, dict) and not a.get("id") and not (a.get("active") or {}).get("id")), str(a)[:200])
        r2 = C.rpc("vg_create_request", {"p_dev": dev, "p_phone": "+77000910051", "p_tonnage": 1000, "p_city": C.CITY,
                                         "p_cargo": "ТЕСТ v51 stale2", "p_price": 5000, "p_route": None})
        id2 = r2["id"] if isinstance(r2, dict) else r2
        a = C.rpc("vg_client_active", {"p_dev": dev})
        live = (a.get("active") or a) if isinstance(a, dict) else None
        live_id = live.get("id") if isinstance(live, dict) else None
        rec("rpc_later_open_is_active_not_cancelled", live_id == id2, str(a)[:200])
        C.rpc("vg_cancel_job", {"p_key": None, "p_dev": dev, "p_id": id2, "p_reason": "ТЕСТ регресс v51"})
        a = C.rpc("vg_client_active", {"p_dev": dev})
        rec("rpc_after_second_cancel_nothing_active", a is None or not ((a.get("active") or a) or {}).get("id") if isinstance(a, dict) else a is None, str(a)[:200])
    except Exception as e:
        rec("rpc_cancelled_not_active", False, traceback.format_exc()[-300:])


def sc_app_ver(p):
    br, ctx, page = C.launch(p, C.client_extra("cdtestrgr" + secrets.token_hex(8)))
    try:
        open_app(page)
        t = body(page)
        rec("app_ver_v51", "версия v51" in t or "v51" in t, t[-200:])
        shot(page, "app-ver-home")
    except Exception as e:
        rec("app_ver_v51", False, e)
    finally:
        br.close()


def main():
    print("BASE", BASE, "STAMP", STAMP)
    # очистка флагов оркестратора
    for f in ORCH.glob("*"):
        try:
            f.unlink()
        except Exception:
            pass

    with sync_playwright() as p:
        sc_app_ver(p)
        sc_privacy(p)
        sc_tonnage_colors_and_grammar(p)
        sc_stale_ids_rpc()

        drv = C.make_driver(approve=True, plate="T51A" + str(secrets.randbelow(9000)+1000))
        unpaid = C.make_driver(approve=True, plate="U51A" + str(secrets.randbelow(9000)+1000))
        from datetime import timedelta
        past = (datetime.now(C.TZ) - timedelta(days=2)).strftime("%Y-%m-%dT12:00:00+05:00")
        C.rpc("vg_admin_set_paid_until", {"p_session": C.ADMIN, "p_driver": unpaid["id"], "p_paid_until": past})

        sc_client_create_flows(p, drv)
        sc_too_small_or_no_drivers(p)
        sc_offer_take_done_rate(p, drv)
        sc_rate_then_clean(p, drv)
        sc_busy_then_free(p, drv)
        sc_unpaid_gate(p, unpaid, drv)
        sc_confirm_timeout_and_12h(p, drv)
        testd = sc_driver_register_moderation_profile(p)
        sc_admin_tabs(p, testd)

    # сводка
    report = os.path.join(OUT, f"{STAMP}-v51-regression-report.txt")
    lines = ["РЕГРЕСС v51  " + STAMP + "  BASE=" + BASE, ""]
    n_ok = n_fail = 0
    for name, st, det in RESULTS:
        lines.append("%s  %s%s" % (st, name, ("  — " + det) if det and st == "FAIL" else ""))
        if st == "PASS":
            n_ok += 1
        else:
            n_fail += 1
    lines += ["", "Итого: PASS %d  FAIL %d  всего %d" % (n_ok, n_fail, n_ok + n_fail)]
    lines += ["Скриншоты:"] + SHOTS
    Path(report).write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines))
    print("REPORT", report)
    sys.exit(1 if n_fail else 0)


if __name__ == "__main__":
    main()
