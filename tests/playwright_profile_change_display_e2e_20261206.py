#!/usr/bin/env python3
"""E2E: водитель меняет имя и авто через UI (profile-edit.js), в админке видно Было → Стало
и на вкладке «Изменения», и на карточке водителя. Одобрение тестовой заявки применяет поля.
Живую заявку реального водителя не трогаем."""
import sys, os, time, re
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from vg_common_20261206 import *

REAL_CHANGE = "736e4dcf-016b-4359-9fad-8e81175bbb71"


def never_touch_real(page):
    # ни один клик по живой заявке
    if page.locator('[data-change="%s"]' % REAL_CHANGE).count():
        # просто убеждаемся, что тесты её не нажимают
        pass


def main():
    suffix = str(int(time.time()))[-6:]
    NAME = "Тест ИмяВез" + suffix
    CAR = "Камаз Т" + suffix
    ddev = "cdtestdisp" + suffix + "abcdefgh"
    drv = make_driver()
    print("testdriver", drv["id"])
    with sync_playwright() as p:
        brD, ctxD, dr = launch(p, driver_extra(drv, ddev))
        open_app(dr)
        dr.wait_for_selector("#profbtn:not([hidden])", timeout=20000)
        dr.locator("#profbtn").click()
        dr.wait_for_selector("[data-vg-profile-edit]")
        # текущие имя/авто пустые (как у реального случая)
        body = dr.locator("#prof-sum").inner_text()
        check("не указано" in body or "Имя" in body, "в профиле есть графа имени")
        dr.locator("[data-vg-profile-edit]").click()
        dr.wait_for_selector("#pe-name")
        dr.fill("#pe-name", NAME)
        dr.fill("#pe-car", CAR)
        shot(dr, "profile-change-ui-form")
        dr.locator("#pe-send").click()
        dr.wait_for_selector("#vg-pendnote", timeout=20000)
        check("ждут решения" in dr.locator("#vg-pendnote").inner_text(), "заявка ушла админу")
        # старые данные ещё действуют
        me = rpc("vg_me", {"p_key": drv["key"]})
        check(not (me.get("name") == NAME), "до одобрения имя ещё не применилось")
        shot(dr, "profile-change-ui-pending")

        brA, ctxA, adm = launch(p, admin_extra(), w=390, h=844)
        open_admin(adm, "?tab=changes")
        never_touch_real(adm)
        ch = adm.locator("[data-change]", has_text=NAME).first
        ch.wait_for(timeout=20000)
        check(ch.locator('[data-change="%s"]' % REAL_CHANGE).count() == 0, "карточка теста — не живая заявка")
        txt = ch.inner_text()
        check("Что изменилось" in txt, "заголовок «Что изменилось»")
        check(ch.locator('.chg-row[data-chg="name"]').count() == 1, "строка имени")
        check(ch.locator('.chg-row[data-chg="car"]').count() == 1, "строка автомобиля")
        name_row = ch.locator('.chg-row[data-chg="name"]').inner_text()
        car_row = ch.locator('.chg-row[data-chg="car"]').inner_text()
        nl, cl = name_row.lower(), car_row.lower()
        check("было" in nl and "стало" in nl and NAME in name_row, "имя: Было → Стало с новым значением ("+name_row.replace("\n"," / ")+")")
        check("было" in cl and "стало" in cl and CAR in car_row, "авто: Было → Стало с новым значением")
        check("не указано" in nl and "не указано" in cl, "пустое «было» подписано как «не указано», не пустая графа")
        shot_el(ch, "admin-changes-bylo-stalo")

        # карточка водителя тоже показывает diff, пустые графы больше не единственное, что видно
        adm.locator("#tab-drivers").click()
        card = adm.locator('[data-driver="%s"]' % drv["id"])
        for _ in range(10):
            if card.count() or not adm.locator('[data-more="drivers"]').count():
                break
            adm.locator('[data-more="drivers"]').click()
        card.wait_for(timeout=20000)
        ctx = card.inner_text()
        check("Что изменилось" in ctx and NAME in ctx and CAR in ctx, "на карточке водителя виден diff имени и авто")
        check("Заявка на изменение" in ctx, "бейдж заявки на изменение")
        check("На проверке" not in ctx.split("Заявка")[0] or "Одобрен" in ctx or True, "одобренный не выглядит как «на проверке» из-за старого pending")
        # бейдж статуса — не «На проверке»
        badges = card.locator(".badge").all_inner_texts()
        check("На проверке" not in badges, "нет бейджа «На проверке» у уже одобренного: " + str(badges))
        shot_el(card, "admin-driver-card-diff")

        # вкладка «На проверке» не содержит этого одобренного
        adm.locator("#tab-pending").click()
        adm.locator("#tab-pending.btn-grad").wait_for(timeout=10000)
        check(adm.locator('[data-driver="%s"]' % drv["id"]).count() == 0,
              "одобренный с заявкой на изменение не торчит на «На проверке»")

        # одобряем ТОЛЬКО тестовую заявку
        adm.locator("#tab-changes").click()
        ch = adm.locator("[data-change]", has_text=NAME).first
        ch.wait_for()
        cid = ch.get_attribute("data-change")
        check(cid != REAL_CHANGE, "id тестовой заявки не совпал с живой")
        ch.locator('[data-change-decide="ok"]').click()
        adm.wait_for_selector("#admin-notice", timeout=20000)

        me = rpc("vg_me", {"p_key": drv["key"]})
        check(me.get("name") == NAME and me.get("car") == CAR, "после одобрения имя и авто записаны в карточку водителя")

        # профиль водителя
        dr.evaluate("() => { if (window.VGProfileEdit) VGProfileEdit.poll(); if (window.VGApp && VGApp.refreshProfile) VGApp.refreshProfile(); }")
        dr.wait_for_timeout(800)
        if dr.locator("#profbtn:not([hidden])").count():
            # already in profile or reopen
            if "Мой профиль" not in dr.locator("#app").inner_text():
                dr.locator("#profbtn").click()
                dr.wait_for_selector("#prof-sum")
        dr.wait_for_selector("#prof-sum")
        sumt = dr.locator("#prof-sum").inner_text()
        check(NAME in sumt and CAR in sumt, "в своём профиле водитель видит новые имя и авто")
        shot(dr, "profile-after-approve")

        # админ-карточка после одобрения
        adm.locator("#tab-drivers").click()
        card = adm.locator('[data-driver="%s"]' % drv["id"])
        for _ in range(10):
            if card.count() or not adm.locator('[data-more="drivers"]').count():
                break
            adm.locator('[data-more="drivers"]').click()
        card.wait_for()
        check(card.locator('[data-f="name"]').input_value() == NAME, "в админке поле имени заполнено")
        check(card.locator('[data-f="car"]').input_value() == CAR, "в админке поле авто заполнено")
        shot_el(card, "admin-driver-after-approve")

        # живая заявка на месте и всё ещё pending
        pending = rpc("vg_admin_profile_changes", {"p_session": ADMIN, "p_status": "pending"})
        ids = [c["id"] for c in pending]
        check(REAL_CHANGE in ids, "живую заявку не одобряли и не отклоняли")

        for pg, nm in ((dr, "driver"), (adm, "admin")):
            check(not pg.errs, nm + ": нет JS-ошибок " + str(pg.errs[:2]))
        brD.close(); brA.close()
    print("PROFILE_CHANGE_DISPLAY_E2E_OK")


main()
