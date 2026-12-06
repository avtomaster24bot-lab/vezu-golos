"""Случайный тестовый телефон +7 700 0XX XX XX (повторные прогоны не упираются в phone_taken)."""
import random


def phone(prefix="09"):
    return "+7 700 %s%d %02d %02d" % (prefix, random.randint(1, 9), random.randint(0, 99), random.randint(0, 99))


def screenshot(page, path, full=True):
    """Снимок страницы; в Firefox страница длиннее 32767px не снимается целиком — тогда только экран."""
    try:
        page.screenshot(path=path, full_page=full)
    except Exception as e:
        if not full or "32767" not in str(e):
            raise
        page.screenshot(path=path, full_page=False)
