# TimeSync: общие тайм-коды Lampa на нескольких ТВ без CUB Premium

Отметки «Просмотрено» и «Осталось N мин» Lampa хранит на каждом устройстве отдельно. С CUB Premium
они переходят между устройствами, без Premium — нет. TimeSync делает это через свой маленький
сервер на Cloudflare (бесплатный тариф).

- `timesync.js` — плагин Lampa.
- `timesync-worker/` — сервер (Cloudflare Worker + KV).

## Как это работает

- Lampa хранит отметки в памяти приложения под именем `file_view_<id профиля>` (или `file_view` без
  входа в CUB). У каждой серии свой хеш: `Lampa.Utils.hash(сезон + (сезон > 10 ? ':' : '') + серия + оригинальное название)`,
  у фильма — `hash(оригинальное название)`. Так считают и Lampa, и Online Mod, поэтому хеш одинаковый на всех ТВ.
- Плагин ловит свои изменения (`Lampa.Timeline.listener 'update'`) и отправляет их пачкой:
  раз в 90 секунд во время просмотра, сразу после выхода из плеера и когда Lampa уходит в фон.
- Забирает отметки при запуске Lampa, при открытии карточки (не чаще раза в минуту) и раз в 10 минут.
  Чужие отметки применяет через `Lampa.Timeline.update({..., received: true})`, как это делает сам CUB.
- Правило: для каждой серии побеждает отметка, изменённая позже (по часам ТВ). Отметки разных профилей
  CUB хранятся на сервере отдельно.
- Если связи нет, изменения ждут в очереди (`timesync_dirty`) и уйдут позже, даже после перезапуска Lampa.

**На сервер уходят только:** хеш серии, процент, минута, длительность, время изменения и имя хранилища
(`file_view_<id профиля>`). Названия, почта и данные CUB не отправляются. Cloudflare видит IP-адрес.

## Развернуть сервер

Нужен аккаунт Cloudflare (бесплатный). Пароль придумайте длинный и случайный, например
`[guid]::NewGuid().ToString('N')` в PowerShell.

### Способ 1: из командной строки (Node.js 18+)

```powershell
cd timesync-worker
npx wrangler@3 login                              # откроется браузер, вход в Cloudflare
npx wrangler@3 kv namespace create TIMESYNC_KV    # выдаст id
# скопировать wrangler.toml в wrangler.local.toml (он в .gitignore) и вписать id вместо REPLACE_WITH_KV_ID
npx wrangler@3 deploy -c wrangler.local.toml      # выдаст адрес https://lampa-timesync.<имя>.workers.dev
npx wrangler@3 secret put TOKEN -c wrangler.local.toml   # ввести пароль
```

(`wrangler@3`, потому что свежий wrangler 4 требует Node.js 22.)

### Способ 2: в браузере

1. dash.cloudflare.com → **Storage & Databases → KV** → Create → имя `TIMESYNC_KV`.
2. **Workers & Pages** → Create → Worker → имя `lampa-timesync` → Deploy → **Edit code**: заменить код
   содержимым `timesync-worker/worker.js` → Deploy.
3. Worker → **Settings → Bindings** → Add → KV namespace: имя переменной `TIMESYNC_KV`, пространство `TIMESYNC_KV`.
4. Worker → **Settings → Variables and Secrets** → Add → тип **Secret**, имя `TOKEN`, значение — пароль.

Проверка (PowerShell):

```powershell
Invoke-RestMethod https://lampa-timesync.<имя>.workers.dev/v1/ping -Headers @{Authorization="Bearer <пароль>"}
```

Ответ `ok : True`. Без пароля сервер отвечает 401.

## Подключить в Lampa (на каждом ТВ)

1. Настройки → Расширения → «Добавить плагин»:
   `https://cdn.jsdelivr.net/gh/vanchor/laview@main/timesync.js`
2. Перезапустить Lampa. Появится раздел Настройки → **Синхронизация тайм-кодов**.
3. Ввести «Адрес сервера» и «Пароль», нажать «Синхронизировать сейчас» — внизу появится
   «TimeSync: отправлено N, получено M». Ошибка `unauthorized` — неверный пароль.

Пароль хранится только на ТВ (CUB его не синхронизирует).

## Выключить и откатить

- Временно: Настройки → Синхронизация тайм-кодов → «Синхронизировать: Нет». Отметки на ТВ остаются.
- Совсем: удалить плагин в Настройки → Расширения и перезапустить Lampa.
- Сервер: удалить Worker `lampa-timesync` и KV `TIMESYNC_KV` в Cloudflare.
- Плагин ничего не удаляет на ТВ: он только добавляет и обновляет отметки, как это делает CUB Premium.

## Лимиты бесплатного тарифа

KV: 100 000 чтений и 1 000 записей в сутки. Сервер пишет в KV только когда что-то изменилось,
плагин во время просмотра шлёт не чаще раза в 90 секунд — это примерно 40 записей в час на ТВ.

## Проверено

Логика сервера и двух «ТВ» — имитацией в Node.js (отправка, получение в обе стороны, без эха,
старая отметка не перетирает новую, первая синхронизация большой истории).
