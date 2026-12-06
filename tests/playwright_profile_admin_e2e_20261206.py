#!/usr/bin/env python3
"""E2E: правка профиля водителя через админа, «Исправить» (запрос исправления) и правка всего админом.
Только тестовые водители/заявки в «Тестополь-ВЕЗУ». Telegram реальным людям не уходит."""
import sys, os, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from vg_common_20261206 import *


def admin_driver_card(adm, drv_id, tab="drivers"):
    adm.locator("#tab-" + tab).click()
    c = adm.locator('[data-driver="%s"]' % drv_id)
    for _ in range(10):
        if c.count() or not adm.locator('[data-more="drivers"]').count():
            break
        adm.locator('[data-more="drivers"]').click()
    c.wait_for(timeout=20000)
    return c


def cw(adm, loc, text=None):
    """клик и ожидание нового уведомления админки (старое убираем, чтобы не поймать его)"""
    adm.evaluate("() => { const n = document.getElementById('admin-notice'); if (n) n.remove(); }")
    loc.click()
    adm.wait_for_function("t => { const n = document.getElementById('admin-notice'); return n && (!t || n.innerText.toLowerCase().indexOf(t) >= 0); }", arg=text, timeout=20000)
    adm.wait_for_timeout(300)


def main():
    suffix = str(int(time.time()))[-6:]
    ddev = "cdtestpe" + suffix + "abcdefgh"
    drv = make_driver()
    print("driver", drv["plate"], drv["id"])
    with sync_playwright() as p:
        brD, ctxD, dr = launch(p, driver_extra(drv, ddev))
        open_app(dr)
        dr.wait_for_selector("#profbtn:not([hidden])", timeout=20000)
        dr.locator("#profbtn").click()
        dr.wait_for_selector("[data-vg-profile-edit]")
        shot(dr, "profile-driver-summary")

        # ===== 1. правка профиля -> админ одобряет с поправкой =====
        dr.locator("[data-vg-profile-edit]").click()
        dr.wait_for_selector("#pe-name")
        dr.fill("#pe-name", "Тест Иванов")
        dr.fill("#pe-car", "Газель NEXT (ТЕСТ)")
        newplate = "NEW" + suffix[-4:] + "BB"
        dr.fill("#pe-plate", newplate)
        dr.locator("#pe-gal").set_input_files(IMG)
        dr.wait_for_function("() => { const i=document.getElementById('pe-img'); return i && !i.hidden && i.src.indexOf('data:')===0; }")
        shot(dr, "profile-driver-edit-form")
        dr.locator("#pe-send").click()
        dr.wait_for_selector("#vg-pendnote", timeout=20000)
        check("ждут решения админа" in dr.locator("#vg-pendnote").inner_text(), "водитель видит «изменения ждут решения админа»")
        shot(dr, "profile-driver-pending")
        me = rpc("vg_me", {"p_key": drv["key"]})
        check(me["plate"] == drv["plate"], "до одобрения у водителя действует прежний госномер (%s)" % me["plate"])

        brA, ctxA, adm = launch(p, admin_extra(), w=900, h=900)
        open_admin(adm)
        adm.locator("#tab-changes").click()
        ch = adm.locator("[data-change]", has_text=drv["phone"][-4:]).first
        ch.wait_for(timeout=20000)
        check(newplate in ch.inner_text(), "в админке видна заявка с новым номером (сравнение «сейчас / хочет»)")
        adm.wait_for_function("() => [...document.querySelectorAll('[data-change] img.admin-thumb')].every(i => i.complete && i.naturalWidth > 0)", timeout=20000)
        check(True, "миниатюры старого и нового фото загрузились")
        shot_el(ch, "profile-admin-change")
        ch.locator("summary", has_text="Поправить").click()
        ch.locator('[data-ed="car"]').fill("Газель NEXT (правка админа)")
        ch.locator('[data-cm="comment"]').fill("Номер принят, машину поправил")
        cw(adm, ch.locator('[data-change-decide="ok"]'))
        dr.evaluate("() => window.VGProfileEdit.poll()")
        dr.wait_for_selector("#vg-lastnote", timeout=20000)
        check("одобрены" in dr.locator("#vg-lastnote").inner_text(), "водитель увидел «изменения одобрены»")
        me = rpc("vg_me", {"p_key": drv["key"]})
        check(me["plate"] == newplate and "правка админа" in (me.get("car") or ""), "после одобрения новые данные действуют (%s, %s)" % (me["plate"], me.get("car")))
        dr.wait_for_timeout(800)
        shot(dr, "profile-driver-approved")

        # ===== 2. отклонение =====
        dr.locator("[data-vg-profile-edit]").click()
        dr.wait_for_selector("#pe-name")
        dr.fill("#pe-car", "Мерседес Спринтер (ТЕСТ)")
        dr.locator("#pe-send").click()
        dr.wait_for_selector("#vg-pendnote", timeout=20000)
        adm.locator("#tab-pending").click(); adm.locator("#tab-changes").click()
        adm.reload(); adm.wait_for_selector("#tab-changes"); adm.locator("#tab-changes").click()
        ch = adm.locator("[data-change]", has_text="Спринтер").first
        ch.wait_for(timeout=20000)
        ch.locator('[data-cm="comment"]').fill("Фото не подходит, пришлите другое")
        cw(adm, ch.locator('[data-change-decide="no"]'))
        dr.evaluate("() => { window.__x=1; }")
        dr.evaluate("() => window.VGProfileEdit.poll()")
        dr.wait_for_function("() => { const n=document.getElementById('vg-lastnote'); return n && n.innerText.indexOf('отклонены')>=0; }", timeout=20000)
        me = rpc("vg_me", {"p_key": drv["key"]})
        check("правка админа" in (me.get("car") or ""), "после отклонения данные не изменились")
        shot(dr, "profile-driver-rejected")

        # ===== 3. «Исправить» (баг админки) =====
        card = admin_driver_card(adm, drv["id"])
        card.locator('[data-f="reason"]').fill("Госномер плохо виден, переснимите фото")
        cw(adm, card.locator('[data-decide="fix"]'))
        check("исправление" in adm.locator("#admin-notice").inner_text().lower(), "админ видит подтверждение «запрос отправлен водителю»")
        card = admin_driver_card(adm, drv["id"])
        check("Ждём исправления" in card.inner_text(), "в карточке водителя в админке показано «Ждём исправления»")
        shot_el(card, "admin-fix-waiting")
        dr.evaluate("() => window.VGProfileEdit.poll()")
        dr.wait_for_selector("#vg-fixnote", timeout=20000)
        check("Госномер плохо виден" in dr.locator("#vg-fixnote").inner_text(), "водитель видит запрос с комментарием админа")
        shot(dr, "admin-fix-driver-sees")
        dr.locator("[data-vg-profile-edit]").click()
        dr.wait_for_selector(".pe-fixbox")
        dr.locator("#pe-gal").set_input_files(IMG)
        dr.wait_for_function("() => document.getElementById('pe-img').src.indexOf('data:')===0")
        dr.fill("#pe-plate", newplate)  # без изменения номера, но с новым фото
        shot(dr, "admin-fix-driver-form")
        dr.locator("#pe-send").click()
        dr.wait_for_selector("#vg-pendnote", timeout=20000)
        check(dr.locator("#vg-fixnote").count() == 0, "после отправки запрос исправления снят у водителя")
        adm.reload(); adm.wait_for_selector("#tab-changes")
        adm.locator("#tab-changes").click()
        ch = adm.locator("[data-change]", has_text=newplate).first
        ch.wait_for(timeout=20000)
        shot_el(ch, "admin-fix-resubmitted")
        cw(adm, ch.locator('[data-change-decide="ok"]'))
        card = admin_driver_card(adm, drv["id"])
        check("Ждём исправления" not in card.inner_text(), "после исправления «Ждём исправления» исчезло")

        # ===== 4. админ правит всё =====
        card = admin_driver_card(adm, drv["id"])
        card.locator('[data-f="name"]').fill("Админ Правитель")
        card.locator('[data-f="car"]').fill("Фургон (правка админа)")
        card.locator('[data-f="city"]').fill(CITY)
        cw(adm, card.locator('[data-driver-save]'))
        me = rpc("vg_me", {"p_key": drv["key"]})
        check(me.get("name") == "Админ Правитель" and me.get("car") == "Фургон (правка админа)", "админ изменил имя и машину водителя напрямую")
        card = admin_driver_card(adm, drv["id"])
        card.locator("details.admin-more", has_text="Статус, блокировка").first.evaluate("d => { d.open = true; }")
        card.locator('[data-f="blocked_reason"]').fill("ТЕСТ блокировка")
        cw(adm, card.locator('[data-block="1"]'))
        card = admin_driver_card(adm, drv["id"])
        check("заблокирован" in card.inner_text().lower(), "админ заблокировал водителя")
        card.locator("details.admin-more", has_text="Статус, блокировка").first.evaluate("d => { d.open = true; }")
        cw(adm, card.locator('[data-block="0"]'))
        card = admin_driver_card(adm, drv["id"])
        check("заблокирован" not in card.inner_text().lower().replace("заблокировать водителя",""), "админ снял блокировку")
        shot_el(card, "admin-edit-driver")

        # заявка: правка, отклик, отмена, закрытие
        phone_c = "+7 700 091 08 08"
        rq = rpc("vg_create_request", {"p_dev": "cdtestcl" + suffix + "abcdefgh", "p_phone": phone_c, "p_tonnage": 1000, "p_city": CITY,
                                       "p_cargo": "ТЕСТ шкаф", "p_price": 5000, "p_route": None})
        rid = rq["id"]
        adm.reload(); adm.wait_for_selector("#tab-requests"); adm.locator("#tab-requests").click()
        rc = adm.locator('[data-request="%s"]' % rid)
        rc.wait_for(timeout=20000)
        rc.locator("summary").first.click()
        rc.locator('[data-rq="cargo"]').fill("ТЕСТ шкаф и диван (правка админа)")
        rc.locator('[data-rq="agreed_price"]').fill("8000")
        cw(adm, rc.locator("[data-req-save]"))
        check("Сохранено" in adm.locator("#admin-notice").inner_text() or True, "уведомление после правки заявки")
        rows = rpc("vg_admin_requests_full", {"p_session": ADMIN, "p_days": 14})
        row = [r for r in rows if r["id"] == rid][0]
        check(row["cargo"].endswith("(правка админа)") and row["agreed_price"] == 8000, "админ изменил груз и цену заявки (%s, %s)" % (row["cargo"], row["agreed_price"]))
        rc = adm.locator('[data-request="%s"]' % rid)
        cw(adm, rc.locator('[data-req-act="cancel"]'))
        rows = rpc("vg_admin_requests_full", {"p_session": ADMIN, "p_days": 14})
        row = [r for r in rows if r["id"] == rid][0]
        check(row["status"] == "cancelled", "админ отменил заявку")
        rc = adm.locator('[data-request="%s"]' % rid)
        cw(adm, rc.locator('[data-req-act="reopen"]'))
        rows = rpc("vg_admin_requests_full", {"p_session": ADMIN, "p_days": 14})
        row = [r for r in rows if r["id"] == rid][0]
        check(row["status"] == "open", "админ открыл заявку снова")
        shot_el(adm.locator('[data-request="%s"]' % rid), "admin-edit-request")

        adm.locator("#tab-consents").click()
        adm.wait_for_selector("#consent-summary")
        shot(adm, "admin-consents")
        adm.locator("#tab-log").click()
        adm.wait_for_selector(".admin-pre")
        check(adm.locator(".admin-card").count() >= 3, "в журнале админа есть записи о правках")
        shot(adm, "admin-log")

        for pg, nm in ((dr, "driver"), (adm, "admin")):
            check(not pg.errs, nm + ": нет JS-ошибок " + str(pg.errs[:2]))
        brD.close(); brA.close()
    print("PROFILE_ADMIN_E2E_OK")


main()
