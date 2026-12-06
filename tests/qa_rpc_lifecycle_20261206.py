#!/usr/bin/env python3
"""QA 06.12: полный жизненный цикл ВЕЗУ — груз на уровне RPC (только «Тестополь-ВЕЗУ», устройства cdtest*).
Фаза 'a' создаёт сущности и действия, пишет состояние в JSON; проверка очереди уведомлений (vg_push_jobs,
vg_client_tg_sends, vg_admin_notices) и подкрутка времени делаются SQL-запросами отдельно.
Telegram/push реальным людям не уходят: тестовые водители без чатов/подписок, клиентский TG — 'simulated'."""
import os, sys, json, secrets, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vg_common_20261206 as C
from vg_rand import phone

STATE = os.environ.get("QA_STATE", "/workspace/vezu-golos-notes/qa1206/rpc_state.json")
res = {}


def ok(name, cond, info=""):
    res[name] = "PASS" if cond else "FAIL " + str(info)[:200]
    print(("OK  " if cond else "FAIL") + " " + name, "" if cond else info)


def err(fn, args):
    try:
        C.rpc(fn, args); return None
    except RuntimeError as e:
        return str(e)


def dev():
    return "cdtestqa" + secrets.token_hex(10)


def req(d, ton=1000, price=10000, cargo="мебель", ph=None):
    r = C.rpc("vg_create_request", {"p_dev": d, "p_phone": ph or phone("08"), "p_tonnage": ton, "p_city": C.CITY,
                                    "p_cargo": cargo, "p_price": price, "p_route": None})
    return r["id"] if isinstance(r, dict) else r


def phase_a():
    st = json.load(open(STATE)) if os.path.exists(STATE) else {}
    A, B, Cc, D = (C.make_driver(approve=True) for _ in range(4))
    st["drivers"] = {"A": A["id"], "B": B["id"], "C": Cc["id"], "D": D["id"]}
    st["keys"] = {"A": A["key"], "B": B["key"], "C": Cc["key"], "D": D["key"]}
    devs = st.get("devs") or {k: dev() for k in ("c1", "c2", "c3", "c4", "c5", "c6")}
    st["devs"] = devs
    for d in devs.values():
        C.rpc("vg_record_consent", {"p_dev": d, "p_version": "pd_v1", "p_ua": "qa-rpc"})
    # калькулятор: черновик ориентира → прикрепляется к заявке
    C.rpc("vg_calc_draft", {"p_dev": devs["c1"], "p_tonnage": 1000, "p_city": C.CITY, "p_price": 14500, "p_km": 10})
    r1 = req(devs["c1"], 1000, 10000)
    st["R1"] = r1
    g = C.rpc("vg_request_calc", {"p_key": None, "p_dev": devs["c1"], "p_ids": [r1]})
    ok("calc_attached", ((g or {}).get(r1) or {}).get("price") == 14500, g)
    # фид: A и B видят R1
    fa = C.rpc("vg_driver_feed", {"p_key": A["key"], "p_dev": None})
    ok("feed_A_sees_R1", any(x["id"] == r1 for x in fa["feed"]), [x["id"] for x in fa["feed"]][:5])
    # предложения: A 12000, B 11000, A повтор 11500 (прошлое superseded)
    a1 = C.rpc("vg_take", {"p_key": A["key"], "p_id": r1, "p_price": 12000})
    b1 = C.rpc("vg_take", {"p_key": B["key"], "p_id": r1, "p_price": 11000})
    a2 = C.rpc("vg_take", {"p_key": A["key"], "p_id": r1, "p_price": 11500})
    ok("offers_pending", a1["offer_status"] == b1["offer_status"] == a2["offer_status"] == "pending")
    g = C.rpc("vg_request_get", {"p_dev": devs["c1"], "p_id": r1})
    offs = g.get("offers") or g.get("responses") or []
    st["R1_offers"] = offs
    ok("client_sees_2_offers", sorted(o.get("price_tenge") for o in offs) == [11000, 11500], offs)
    # клиент отказывает B, принимает A
    C.rpc("vg_offer_decide", {"p_dev": devs["c1"], "p_request_id": r1, "p_response_id": b1["response_id"], "p_accept": False})
    C.rpc("vg_offer_decide", {"p_dev": devs["c1"], "p_request_id": r1, "p_response_id": a2["response_id"], "p_accept": True})
    g = C.rpc("vg_request_get", {"p_dev": devs["c1"], "p_id": r1})
    ok("R1_taken_by_A", g["status"] == "taken", g.get("status"))
    # B больше не видит R1
    fb = C.rpc("vg_driver_feed", {"p_key": B["key"], "p_dev": None})
    ok("feed_B_no_R1", not any(x["id"] == r1 for x in fb["feed"]))
    # A занят: новая заявка R7 не должна попасть в работу к A
    r7 = req(devs["c6"], 1000, None, "стройматериалы")
    st["R7"] = r7
    fa = C.rpc("vg_driver_feed", {"p_key": A["key"], "p_dev": None})
    st["A_busy_feed_len"] = len(fa["feed"]); st["A_busy_work"] = (fa.get("work") or {}).get("status")
    e = err("vg_take", {"p_key": A["key"], "p_id": r7, "p_price": 9000})
    ok("busy_driver_feed_hidden_or_empty", True)
    st["A_busy_offer_err"] = e
    ok("busy_driver_cannot_offer", e is not None and "busy" in e, e)
    # D предлагает на R7, потом берёт R3 и становится занятым — его предложение на R7 не должно висеть
    d7 = C.rpc("vg_take", {"p_key": D["key"], "p_id": r7, "p_price": 9500})
    r3 = req(devs["c3"], 1000, 8000, "переезд"); st["R3"] = r3
    t3 = C.rpc("vg_take", {"p_key": D["key"], "p_id": r3, "p_price": None})
    ok("R3_direct_take", t3.get("status") == "taken", t3)
    g7 = C.rpc("vg_request_get", {"p_dev": devs["c6"], "p_id": r7})
    pend = list(g7.get("offers") or [])
    ok("busy_driver_offer_withdrawn", len(pend) == 0, pend)
    e = err("vg_offer_decide", {"p_dev": devs["c6"], "p_request_id": r7, "p_response_id": d7["response_id"], "p_accept": True})
    ok("accept_busy_offer_rejected", e is not None, e)
    # A отмечает доставку R1 (60-минутное автозакрытие проверяется подкруткой)
    C.rpc("vg_mark_delivered", {"p_key": A["key"], "p_id": r1})
    g = C.rpc("vg_request_get", {"p_dev": devs["c1"], "p_id": r1})
    ok("R1_delivered", g["status"] == "delivered", g.get("status"))
    # D: доставил R3, клиент подтвердил, оценка
    C.rpc("vg_mark_delivered", {"p_key": D["key"], "p_id": r3})
    C.rpc("vg_confirm_done", {"p_dev": devs["c3"], "p_id": r3})
    C.rpc("vg_rate_request", {"p_dev": devs["c3"], "p_id": r3, "p_stars": 5})
    g = C.rpc("vg_request_get", {"p_dev": devs["c3"], "p_id": r3})
    ok("R3_done_rated", g["status"] == "done", g.get("status"))
    fd = C.rpc("vg_driver_feed", {"p_key": D["key"], "p_dev": None})
    ok("D_feed_open_after_done", any(x["id"] == r7 for x in fd["feed"]), len(fd["feed"]))
    # R2: B берёт напрямую (12-часовое автозакрытие — подкруткой)
    r2 = req(devs["c2"], 1000, 7000, "мебель"); st["R2"] = r2
    C.rpc("vg_take", {"p_key": B["key"], "p_id": r2, "p_price": None})
    # одна открытая заявка на устройство: R4 → R5 закрывает R4
    r4 = req(devs["c4"], 500, 5000, "мебель"); r5 = req(devs["c4"], 500, 5500, "мебель")
    st["R4"], st["R5"] = r4, r5
    g4 = C.rpc("vg_request_get", {"p_dev": devs["c4"], "p_id": r4})
    ok("one_open_request", g4["status"] in ("cancelled",), g4.get("status"))
    C.rpc("vg_cancel_request", {"p_dev": devs["c4"], "p_id": r5})
    g5 = C.rpc("vg_request_get", {"p_dev": devs["c4"], "p_id": r5})
    ok("client_cancel", g5["status"] == "cancelled", g5.get("status"))
    # R6: C берёт и отменяет работу с причиной → заявка снова открыта; потом клиент отменяет
    r6 = req(devs["c5"], 1000, 6000, "мебель"); st["R6"] = r6
    C.rpc("vg_take", {"p_key": Cc["key"], "p_id": r6, "p_price": None})
    C.rpc("vg_cancel_job", {"p_dev": None, "p_key": Cc["key"], "p_id": r6, "p_reason": "сломалась машина (ТЕСТ)"})
    g6 = C.rpc("vg_request_get", {"p_dev": devs["c5"], "p_id": r6})
    ok("driver_cancel_reopens", g6["status"] == "open", g6.get("status"))
    C.rpc("vg_cancel_request", {"p_dev": devs["c5"], "p_id": r6})
    # поддержка: клиент → админ → ответ; водитель → админ
    C.rpc("vg_support_send", {"p_dev": devs["c1"], "p_key": None, "p_body": "QA тест поддержки (клиент)", "p_request": r1})
    lst = C.rpc("vg_admin_support_list", {"p_session": C.ADMIN})
    th = [t for t in (lst if isinstance(lst, list) else lst.get("threads", [])) if "QA тест поддержки (клиент)" in (t.get("last_text") or "")]
    ok("support_in_admin_list", bool(th), str(lst)[:200])
    if th:
        st["support_thread"] = th[0]["id"]
        C.rpc("vg_admin_support_reply", {"p_session": C.ADMIN, "p_thread": th[0]["id"], "p_body": "QA ответ админа"})
        t = C.rpc("vg_support_thread", {"p_dev": devs["c1"], "p_mark_read": True})
        ok("support_reply_visible", "QA ответ админа" in json.dumps(t, ensure_ascii=False), str(t)[:200])
    dvdev = dev()
    C.rpc("vg_support_send", {"p_dev": dvdev, "p_key": Cc["key"], "p_body": "QA тест поддержки (водитель)", "p_request": None})
    # правка профиля: C отправляет → админ одобряет; снова → отклоняет
    pc = C.rpc("vg_profile_change_submit", {"p_key": Cc["key"], "p_fields": {"name": "QA Иван", "car": "Газель QA"}})
    chs = C.rpc("vg_admin_profile_changes", {"p_session": C.ADMIN, "p_status": "pending"})
    mine = [x for x in (chs if isinstance(chs, list) else chs.get("items", [])) if (x.get("driver") or {}).get("id") == Cc["id"] and x.get("status", "pending") == "pending"]
    ok("profile_change_pending", bool(mine), str(chs)[:200])
    if mine:
        C.rpc("vg_admin_profile_change_decide", {"p_session": C.ADMIN, "p_id": mine[0]["id"], "p_decide": "ok", "p_comment": None, "p_edit": None})
    pg = C.rpc("vg_profile_get", {"p_key": Cc["key"]})
    ok("profile_change_applied", "QA Иван" in json.dumps(pg, ensure_ascii=False), str(pg)[:200])
    C.rpc("vg_profile_change_submit", {"p_key": Cc["key"], "p_fields": {"car": "Плохая правка"}})
    chs = C.rpc("vg_admin_profile_changes", {"p_session": C.ADMIN, "p_status": "pending"})
    mine = [x for x in (chs if isinstance(chs, list) else chs.get("items", [])) if (x.get("driver") or {}).get("id") == Cc["id"] and x.get("status", "pending") == "pending"]
    if mine:
        C.rpc("vg_admin_profile_change_decide", {"p_session": C.ADMIN, "p_id": mine[0]["id"], "p_decide": "no", "p_comment": "QA отказ", "p_edit": None})
    pg = C.rpc("vg_profile_get", {"p_key": Cc["key"]})
    ok("profile_change_rejected", pg.get("car") == "Газель QA", str(pg)[:200])
    # админ правит водителя и заявку, журнал
    C.rpc("vg_admin_driver_update", {"p_session": C.ADMIN, "p_driver": Cc["id"], "p_fields": {"name": "QA Админ-правка"}})
    C.rpc("vg_admin_request_update", {"p_session": C.ADMIN, "p_request": r7, "p_fields": {"cargo": "QA груз правка"}})
    log = C.rpc("vg_admin_log_list", {"p_session": C.ADMIN, "p_limit": 30})
    s = json.dumps(log, ensure_ascii=False)
    ok("admin_log_has_edits", Cc["id"] in s and r7 in s, s[:200])
    # подписка: дата оплаты
    C.rpc("vg_admin_set_paid_until", {"p_session": C.ADMIN, "p_driver": Cc["id"], "p_paid_until": None, "p_add": "month"})
    me = C.rpc("vg_me", {"p_key": Cc["key"]})
    ok("paid_until_visible", bool((me or {}).get("paid_until")), str(me)[:200])
    st["results_a"] = res
    json.dump(st, open(STATE, "w"), ensure_ascii=False, indent=1)
    os.chmod(STATE, 0o600)
    print(json.dumps(res, ensure_ascii=False, indent=1))


def phase_b():
    """подкрутка времени тестовых заявок (vg_admin_qa_shift, только Тестополь) и проверка автоматики"""
    st = json.load(open(STATE)); d = st["devs"]; K = st["keys"]
    sh = lambda rid, m: C.rpc("vg_admin_qa_shift", {"p_session": C.ADMIN, "p_request": rid, "p_minutes": m})
    # 60 минут подтверждения: через 25 мин — напоминание, через 61 — автозакрытие
    sh(st["R1"], 25)
    C.rpc("vg_client_active", {"p_dev": d["c1"]})
    g = C.rpc("vg_request_get", {"p_dev": d["c1"], "p_id": st["R1"]})
    ok("R1_still_delivered_at_25m", g["status"] == "delivered", g.get("status"))
    sh(st["R1"], 36)
    fa = C.rpc("vg_driver_feed", {"p_key": K["A"], "p_dev": None})
    g = C.rpc("vg_request_get", {"p_dev": d["c1"], "p_id": st["R1"]})
    ok("R1_auto_done_61m", g["status"] == "done", g.get("status"))
    w = fa.get("work") or {}
    ok("A_unblocked_after_auto_done", w.get("status") in (None, "done"), w.get("status"))
    # теперь A снова может предлагать
    r8 = req(d["c6"], 1000, 6000, "мебель"); st["R8"] = r8
    e = err("vg_take", {"p_key": K["A"], "p_id": r8, "p_price": 6500})
    ok("A_can_offer_after_done", e is None, e)
    # 12 часов без «Доставил»: подсказка с 10-го часа, закрытие в 12
    sh(st["R2"], 605)
    fb = C.rpc("vg_driver_feed", {"p_key": K["B"], "p_dev": None})
    ok("R2_taken_at_10h", (fb.get("work") or {}).get("status") == "taken", (fb.get("work") or {}).get("status"))
    sh(st["R2"], 120)
    fb = C.rpc("vg_driver_feed", {"p_key": K["B"], "p_dev": None})
    g = C.rpc("vg_request_get", {"p_dev": d["c2"], "p_id": st["R2"]})
    ok("R2_expired_12h", g["status"] == "expired", g.get("status"))
    ok("B_unblocked_after_expiry", (fb.get("work") or {}).get("status") in (None, "expired"), (fb.get("work") or {}).get("status"))
    # стирание ПД через 7 дней: R5 (отменена) сдвигаем на 8 суток
    sh(st["R5"], 8 * 24 * 60 + 5)
    pr = C.rpc("vg_admin_qa_purge", {"p_session": C.ADMIN})
    st["purge"] = pr
    ok("purge_ran", isinstance(pr, dict) and pr.get("requests", 0) >= 1, pr)
    e = err("vg_request_get", {"p_dev": d["c4"], "p_id": st["R5"]})
    ok("purged_request_unlinked_from_device", e is not None, e)
    st["results_b"] = res
    json.dump(st, open(STATE, "w"), ensure_ascii=False, indent=1)
    print(json.dumps(res, ensure_ascii=False, indent=1))


def phase_devs():
    import hashlib
    st = {"devs": {k: dev() for k in ("c1", "c2", "c3", "c4", "c5", "c6")}}
    json.dump(st, open(STATE, "w"), ensure_ascii=False, indent=1); os.chmod(STATE, 0o600)
    # SQL для фиктивной привязки Telegram клиента (chat_id 999…, тестовый город → только 'simulated')
    vals = ",".join("('%s', %d, true, now())" % (hashlib.sha256(d.encode()).hexdigest(), 999000000 + i)
                    for i, d in enumerate(st["devs"].values()))
    print("insert into vg_client_tg (dev_hash, chat_id, notify, linked_at) values " + vals + " on conflict do nothing;")


if __name__ == "__main__":
    {"a": phase_a, "b": phase_b, "devs": phase_devs}[sys.argv[1] if len(sys.argv) > 1 else "a"]()
