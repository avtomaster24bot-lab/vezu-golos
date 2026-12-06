#!/usr/bin/env python3
"""E2E 06.12: срок оплаты — чип/карточка водителя, запрет брать заявки после срока (сервер+UI),
новая заявка всё равно приходит, админка (остаток дней, фильтр, продление, «Хочет оплатить»).
Только «Тестополь-ВЕЗУ»: тестовые водители, заявки тестового клиента, без Telegram/реальных push."""
import os, sys, json, secrets, re
from datetime import datetime, timedelta
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
import vg_common_20261206 as C
from vg_rand import phone

OUTN = "pay"
def S(page, name, full=False):
    return C.shot(page, "%s-%s" % (OUTN, name), full)

def err(fn, args):
    try:
        C.rpc(fn, args); return None
    except RuntimeError as e:
        return str(e)

def set_paid(drv, off):
    d = (datetime.now(C.TZ) + timedelta(days=off)).strftime("%Y-%m-%d")
    C.rpc("vg_admin_set_paid_until", {"p_session": C.ADMIN, "p_driver": drv["id"], "p_paid_until": d + "T12:00:00+05:00"})

def new_req(price=7000):
    dv = "cdtestpay" + secrets.token_hex(9)
    r = C.rpc("vg_create_request", {"p_dev": dv, "p_phone": phone("08"), "p_tonnage": 1000, "p_city": C.CITY,
                                    "p_cargo": "ТЕСТ оплата", "p_price": price, "p_route": None})
    return r["id"] if isinstance(r, dict) else r

def main():
    DX = C.make_driver(); D0 = C.make_driver(); D1 = C.make_driver(); D3 = C.make_driver(); DN = C.make_driver()
    for d, o in ((DX, -1), (D0, 0), (D1, 1), (D3, 3)):
        set_paid(d, o)
    # DN остаётся с годом по умолчанию
    R1 = new_req()
    # --- сервер ---
    e1 = err("vg_take", {"p_key": DX["key"], "p_id": R1, "p_price": 7000})
    C.check(e1 and "unpaid" in e1, "сервер: просроченный не может взять по цене → unpaid")
    e2 = err("vg_take", {"p_key": DX["key"], "p_id": R1, "p_price": 6000})
    C.check(e2 and "unpaid" in e2, "сервер: просроченный не может предложить свою цену → unpaid")
    o0 = C.rpc("vg_take", {"p_key": D0["key"], "p_id": R1, "p_price": 6500})
    C.check(o0 and o0.get("offer_status") == "pending", "сервер: срок «сегодня» (0 дн) — предложение проходит")
    o1 = C.rpc("vg_take", {"p_key": D1["key"], "p_id": R1, "p_price": 6800})
    C.check(o1 and o1.get("offer_status") == "pending", "сервер: осталось 1 дн — предложение проходит")
    feed = C.rpc("vg_driver_feed", {"p_key": DX["key"], "p_dev": None})
    C.check(any(x["id"] == R1 for x in feed["feed"]), "сервер: ленту просроченный видит (заявка в списке)")
    me = C.rpc("vg_me", {"p_key": DX["key"]})
    C.check(me and me.get("paid_until"), "vg_me отдаёт paid_until")

    with sync_playwright() as p:
        # --- водитель: просрочено ---
        br, ctx, drv = C.launch(p, C.driver_extra(DX, "cdtestpay" + secrets.token_hex(8)))
        C.open_app(drv)
        drv.wait_for_selector('#app [data-pay-need]', timeout=30000)
        C.check(drv.locator('[data-take-at="%s"]' % R1).count() == 0 and drv.locator('[data-counter="%s"]' % R1).count() == 0,
                "UI: у просроченного нет кнопок «Беру»/«Своя цена»")
        txt = drv.locator("#app [data-pay-need]").first.inner_text()
        C.check("Оплатите сервис, чтобы взять заявку" in txt, "UI: кнопка «Оплатите сервис, чтобы взять заявку»")
        C.check(drv.locator("#subchip").is_visible() and "Не оплачено" in drv.locator("#subchip").inner_text(), "UI: чип «Не оплачено» в шапке")
        S(drv, "expired-feed-pay-button")
        drv.locator("#app [data-pay-need]").first.click()
        drv.wait_for_selector("#plan-month", timeout=8000)
        href = drv.locator("#plan-month").get_attribute("href")
        C.check(href.startswith("https://wa.me/77714105797?text=") and "10%20000" in href, "UI: из кнопки открылось окно оплаты (WhatsApp, 10 000)")
        S(drv, "expired-pay-sheet")
        drv.keyboard.press("Escape"); drv.wait_for_timeout(400)
        # новая заявка приходит просроченному как всплывашка, без «Беру»
        R2 = new_req(8100)
        drv.wait_for_selector("#vg-alert", timeout=75000)
        C.check(drv.locator("#vg-alert [data-pay-need]").count() == 1 and drv.locator("#vg-alert [data-al-take]").count() == 0,
                "UI: новая заявка пришла просроченному (оповещение), вместо «Беру» — оплатить")
        S(drv, "expired-new-order-alert")
        # профиль
        drv.keyboard.press("Escape")
        drv.evaluate("(()=>{var a=document.querySelector('[data-al-x]');if(a)a.click();})()")
        drv.wait_for_timeout(300)
        drv.locator("#opengprof, #profbtn").first.click()
        drv.wait_for_selector("#sub-card", timeout=15000)
        C.check("Оплачено до" in drv.locator("#sub-card").inner_text(), "UI: в профиле «Оплачено до»")
        C.check("просрочено" in drv.locator("#sub-left").inner_text().lower() or "просроч" in drv.locator("#sub-left").inner_text().lower(),
                "UI: в профиле просрочка в днях: " + drv.locator("#sub-left").inner_text())
        C.check(drv.locator("#sub-off").count() == 1, "UI: предупреждение «Сервис отключён»")
        drv.evaluate("(()=>{var e=document.getElementById('sub-card');if(e)e.scrollIntoView({block:'center'});})()")
        S(drv, "expired-profile-card")
        C.check(not drv.errs, "нет JS-ошибок: %s" % drv.errs)
        br.close()

        # --- водитель: осталось 1 день / 3 дня / год ---
        for name, d, chip, want_chip in (("left1", D1, "⏰", True), ("left3", D3, "⏰", True), ("year", DN, "", False)):
            br, ctx, pg = C.launch(p, C.driver_extra(d, "cdtestpay" + secrets.token_hex(8)))
            C.open_app(pg)
            pg.wait_for_timeout(1200)
            vis = pg.locator("#subchip").is_visible()
            C.check(vis == want_chip, "UI %s: чип %s" % (name, "виден" if want_chip else "скрыт"))
            if want_chip:
                C.check("Оплата" in pg.locator("#subchip").inner_text(), "UI %s: текст чипа «%s»" % (name, pg.locator("#subchip").inner_text()))
            S(pg, "%s-header" % name)
            pg.locator("#opengprof, #profbtn").first.click()
            pg.wait_for_selector("#sub-card", timeout=15000)
            lt = pg.locator("#sub-left").inner_text()
            print("  sub-left:", lt)
            if name == "left1":
                C.check("осталось 1 день" in lt, "UI left1: в профиле остаток дней: " + lt)
                C.check(pg.locator("#sub-soon").count() == 1, "UI left1: «Скоро оплата»")
            pg.evaluate("(()=>{var e=document.getElementById('sub-card');if(e)e.scrollIntoView({block:'center'});})()")
            S(pg, "%s-profile-card" % name)
            br.close()

        # --- админка ---
        C.rpc("vg_pay_intent", {"p_key": DX["key"], "p_plan": "year"})
        br, ctx, adm = C.launch(p, C.admin_extra(), w=390, h=844)
        C.open_admin(adm, "?tab=drivers")
        adm.wait_for_selector("#payf-bar", timeout=20000)
        adm.wait_for_selector('[data-driver="%s"]' % DX["id"], timeout=20000)
        bx = adm.locator('[data-driver="%s"] [data-pay-left]' % DX["id"]).first
        C.check("просрочено" in bx.inner_text(), "админка: бейдж просрочки у DX: " + bx.inner_text())
        b0 = adm.locator('[data-driver="%s"] [data-pay-left]' % D0["id"]).first.inner_text()
        C.check("сегодня" in b0, "админка: бейдж «сегодня» у D0: " + b0)
        b3 = adm.locator('[data-driver="%s"] [data-pay-left]' % D3["id"]).first.inner_text()
        C.check("осталось 3" in b3, "админка: бейдж «осталось 3 дн» у D3: " + b3)
        C.check(adm.locator('[data-driver="%s"] [data-pay-intent]' % DX["id"]).count() == 1, "админка: «Хочет оплатить: год» у DX")
        adm.evaluate("id=>{var e=document.querySelector('[data-driver=\"'+id+'\"]');if(e)e.scrollIntoView({block:'start'});}", DX["id"])
        S(adm, "admin-badges")
        adm.locator('[data-payf="off"]').click(); adm.wait_for_timeout(400)
        C.check(adm.locator('[data-driver="%s"]' % DX["id"]).count() == 1 and adm.locator('[data-driver="%s"]' % D3["id"]).count() == 0,
                "админка: фильтр «Не оплачено» — DX есть, D3 нет")
        S(adm, "admin-filter-off")
        adm.locator('[data-payf="soon"]').click(); adm.wait_for_timeout(400)
        ids = [adm.locator('[data-driver="%s"]' % d["id"]).count() for d in (D0, D1, D3, DX)]
        C.check(ids == [1, 1, 1, 0], "админка: фильтр «Скоро оплата» — D0,D1,D3 есть, DX нет %s" % ids)
        order = adm.eval_on_selector_all("#app [data-driver]", "els => els.map(e => e.getAttribute('data-driver'))")
        pos = [order.index(d["id"]) for d in (D0, D1, D3)]
        C.check(pos == sorted(pos), "админка: «Скоро оплата» отсортирован по дням (D0<D1<D3)")
        S(adm, "admin-filter-soon")
        # продление DX на месяц
        adm.locator('[data-payf="off"]').click(); adm.wait_for_timeout(300)
        card = adm.locator('[data-driver="%s"]' % DX["id"])
        card.locator('[data-paid-add="month"]').click()
        adm.wait_for_timeout(2500)
        me2 = C.rpc("vg_me", {"p_key": DX["key"]})
        pu = datetime.fromisoformat(me2["paid_until"].replace("Z", "+00:00")).astimezone(C.TZ)
        C.check((pu.date() - datetime.now(C.TZ).date()).days >= 28, "админка: «+1 мес» продлил DX до %s" % pu.date())
        S(adm, "admin-after-extend")
        br.close()

        # DX разблокирован
        o = C.rpc("vg_take", {"p_key": DX["key"], "p_id": R1, "p_price": 6000})
        C.check(o and o.get("offer_status") == "pending", "сервер: после продления DX снова может предложить цену")
        br, ctx, drv = C.launch(p, C.driver_extra(DX, "cdtestpay" + secrets.token_hex(8)))
        C.open_app(drv); drv.wait_for_timeout(1500)
        C.check(not drv.locator("#subchip").is_visible(), "UI: после продления чип скрыт")
        C.check(drv.locator("[data-pay-need]").count() == 0, "UI: кнопок «Оплатите сервис» нет")
        S(drv, "extended-feed")
        br.close()
    print("ALL OK")

main()
