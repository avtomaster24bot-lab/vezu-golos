/* Публичные настройки облака. service_role сюда не вставлять. */
window.VG_CFG = {
  SUPABASE_URL: 'https://sfgrwquitlnzlkyzashb.supabase.co',
  SUPABASE_KEY: 'sb_publishable_YAwB9N3mFTTnrb4SjD4-TQ_equzK7-s',
  SITE: 'https://avtomaster24bot-lab.github.io/vezu-golos/',
  VEZU: 'https://avtomaster24bot-lab.github.io/vezu/',
  PHOTO_FN: 'https://sfgrwquitlnzlkyzashb.supabase.co/functions/v1/vg-photo',
  CONSENT: 'vg_driver_v1',
  WAIT_SEC: 180,
  PUSH_FN: 'https://sfgrwquitlnzlkyzashb.supabase.co/functions/v1/vg-push',
  /* Примерная цена по маршруту: base + perKm × км доставки, округление вверх до round ₸.
     Это только подсказка — цену всегда ставит клиент. */
  PRICE_EST: {
    round: 500,
    tons: {
      500:  { base: 3000,  perKm: 120 },
      1000: { base: 4000,  perKm: 150 },
      2000: { base: 6000,  perKm: 200 },
      3000: { base: 8000,  perKm: 250 },
      5000: { base: 12000, perKm: 350 }
    }
  },
  /* Подписка водителя. Цены от владельца (06.12): месяц 10 000 ₸, год 95 000 ₸ (экономия 25 000 ₸).
     Оплата пока вручную: водитель платит через Kaspi и жмёт «Я оплатил», админ ставит дату в админке.
     TODO: KASPI_PHONE / KASPI_LINK — реквизиты Kaspi владельца; пока пусто, показываем только сумму.
     ENFORCE_SUBSCRIPTION нужен только для подсказок в интерфейсе; запрет брать заявки проверяет сервер. */
  SUBSCRIPTION: {
    ENFORCE_SUBSCRIPTION: false,
    month: 10000,
    year: 95000,
    save: 25000,
    KASPI_PHONE: '',
    KASPI_LINK: ''
  },
  /* WhatsApp владельца для оплаты, пока платёжные сервисы не подключены (тот же номер, что в privacy.html) */
  PAY_WA: '77714105797',
  VAPID_PUBLIC: 'BMSscuonlsOpZ7vugCp7hPztw7oN60zlLuwN30aNgzBXxD-_iuIb-iDdIdqwsMkILvk_rBxb-4xzoe4wWea8RXQ'
};

