"""Общие помощники E2E (поддержка, правка профиля, админка). Только тестовые данные «Тестополь-ВЕЗУ».
Telegram не трогаем: тестовые водители в тестовом городе и устройства cdtest* не шлют админу."""
import os, json, base64, random, urllib.request, urllib.error
from datetime import datetime
from zoneinfo import ZoneInfo

BASE = os.environ.get("VG_BASE", "https://avtomaster24bot-lab.github.io/vezu-golos/").rstrip("/") + "/"
OUT = os.environ.get("VG_SHOTS", "/workspace/vezu-golos/tests/screenshots/live")
IMG = os.environ.get("VG_TEST_IMG", os.path.join(os.path.dirname(os.path.abspath(__file__)), "test-car.jpg"))
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
URL = "https://sfgrwquitlnzlkyzashb.supabase.co"
KEY = "sb_publishable_YAwB9N3mFTTnrb4SjD4-TQ_equzK7-s"
CITY = "Тестополь-ВЕЗУ"
TZ = ZoneInfo("Asia/Almaty")
STAMP = datetime.now(TZ).strftime("%Y%m%d-%H%M")
os.makedirs(OUT, exist_ok=True)
ADMIN = open("/workspace/secrets/vg-admin-session-e2e.txt").read().strip()


def rpc(fn, args):
    req = urllib.request.Request(URL + "/rest/v1/rpc/" + fn, data=json.dumps(args).encode(),
                                 headers={"apikey": KEY, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        raise RuntimeError(fn + ": " + e.read().decode()[:300])


def shot(page, name, full=False):
    path = os.path.join(OUT, f"{STAMP}-{name}.png")
    page.screenshot(path=path, full_page=full)
    print("SHOT", path)
    return path


def ls_init(extra=""):
    return """
      window.open = function(){ return null; };
      try{
        localStorage.setItem('vg-city', %s);
        localStorage.setItem('vg-city-prompted', '1');
        localStorage.setItem('vg-consent', JSON.stringify({v:'pd_v1', at:'2026-01-01T00:00:00.000Z'}));
        localStorage.setItem('vg-muted', '1');
        localStorage.setItem('vg-push-asked', '1');
      }catch(e){}
    """ % json.dumps(json.dumps(CITY)) + extra


def launch(p, extra="", w=390, h=844):
    if os.environ.get("VG_ENGINE") == "firefox":
        br = p.firefox.launch(headless=True)
        ctx = br.new_context(viewport={"width": w, "height": h}, device_scale_factor=2, has_touch=w < 600, locale="ru-RU",
                             service_workers="block",
                             user_agent="Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0" if w < 600 else None)
    else:
        br = p.chromium.launch(executable_path=CHROME, headless=True, args=["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"])
        ctx = br.new_context(viewport={"width": w, "height": h}, device_scale_factor=2, is_mobile=w < 600, has_touch=w < 600,
                             locale="ru-RU", service_workers="block")
    ctx.add_init_script(ls_init(extra))
    page = ctx.new_page()
    page.set_default_timeout(30000)
    page.on("dialog", lambda d: d.accept("Отменено администратором (ТЕСТ)"))
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.errs = errs
    return br, ctx, page


def rnd_phone():
    return "7700091" + "".join(str(random.randint(0, 9)) for _ in range(4))


def make_driver(approve=True, plate=None):
    """Тестовый водитель в тестовом городе: регистрация через RPC, фото через vg-photo, одобрение админом."""
    import secrets
    key = secrets.token_urlsafe(32)
    for _ in range(5):
        ph = rnd_phone()
        try:
            card = rpc("vg_register_driver", {"p_key": key, "p_phone": "+" + ph, "p_plate": plate or ("TST" + ph[-4:] + "AA"),
                                              "p_tonnage": 3000, "p_city": CITY, "p_consent": "vg_driver_v1"})
            break
        except RuntimeError as e:
            if "phone_taken" not in str(e):
                raise
    img = "data:image/jpeg;base64," + base64.b64encode(open(IMG, "rb").read()).decode()
    req = urllib.request.Request(URL + "/functions/v1/vg-photo", data=json.dumps({"key": key, "image": img}).encode(),
                                 headers={"apikey": KEY, "Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=30).read()
    if approve:
        rpc("vg_admin_decide", {"p_session": ADMIN, "p_driver": card["id"], "p_decide": "ok"})
    return {"key": key, "id": card["id"], "phone": ph, "plate": plate or ("TST" + ph[-4:] + "AA")}


def driver_extra(drv, dev):
    return ("try{localStorage.setItem('vg-role',%s);localStorage.setItem('vg-key',%s);localStorage.setItem('vg-dev',%s);}catch(e){}\n"
            % (json.dumps(json.dumps("driver")), json.dumps(json.dumps(drv["key"])), json.dumps(json.dumps(dev))))


def client_extra(dev, phone=None):
    s = "try{localStorage.setItem('vg-role',%s);localStorage.setItem('vg-dev',%s);" % (json.dumps(json.dumps("client")), json.dumps(json.dumps(dev)))
    if phone:
        s += "localStorage.setItem('vg-client-phone',%s);" % json.dumps(json.dumps(phone))
    return s + "}catch(e){}\n"


def admin_extra():
    return "try{localStorage.setItem('vg-admin-session',%s);}catch(e){}\n" % json.dumps(json.dumps(ADMIN))


def open_app(page, q=""):
    for _ in range(3):
        try:
            page.goto(BASE + q, wait_until="domcontentloaded")
            break
        except Exception:
            page.wait_for_timeout(800)
    page.wait_for_selector("#app")
    page.wait_for_timeout(900)


def open_admin(page, q=""):
    page.goto(BASE + "admin.html" + q, wait_until="domcontentloaded")
    page.wait_for_selector("#tab-pending", timeout=20000)
    page.wait_for_timeout(500)


def check(cond, msg):
    if not cond:
        raise SystemExit("FAIL: " + msg)
    print("OK:", msg)


def shot_el(loc, name):
    """скриншот одного элемента (карточка админки), чтобы не получать картинку на сотни экранов"""
    loc.scroll_into_view_if_needed()
    path = os.path.join(OUT, f"{STAMP}-{name}.png")
    loc.screenshot(path=path)
    print("SHOT", path)
    return path
