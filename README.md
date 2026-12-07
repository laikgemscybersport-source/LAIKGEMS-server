# LAIKGEMS — сервер мессенджера

Node.js бэкенд без внешних зависимостей. Хранит пользователей, контакты и
сообщения в JSON-файле `data.json`. Раздаёт фронтенд `messenger_v2.html` по корневому адресу.

## Локальный запуск

```bash
node server.js
# или
npm start
```

Сервер слушает на порту из переменной окружения `PORT` (по умолчанию `3000`).
Откройте `http://localhost:3000/` — мессенджер работает с общим серверным хранилищем.

## Размещение в облаке (бесплатно)

Сервер готов к деплою. Главное — переменная `PORT` уже читается, а слушает сервер `0.0.0.0`.
Файл `package.json` присутствует, CORS открыт (`*`).

### Способ A — Render (самый простой)
1. Создайте публичный (Public) GitHub-репозиторий и залейте в него **файлы из `server/`**
   (обязательно: `server.js`, `db.js`, `package.json`).
2. На [render.com](https://render.com) → **New → Web Service** → connect repo.
3. Настройки:
   - Build Command: (оставьте пустым, зависимостей нет)
   - Start Command: `node server.js`
   - Instance Type: **Free**.
4. Deploy. Render автоматически задаст `PORT` и отдаст публичный URL вида
   `https://laikgems-server.onrender.com`.

### Способ B — Railway
1. Тот же GitHub-репозиторий → [railway.app](https://railway.app) → **New Project → Deploy from GitHub repo**.
2. Railway сам задаст `PORT` и запустит `node server.js` (из `package.json` start).
3. Получите URL вида `https://<app>.up.railway.app`.

### Способ C — Replit
1. [replit.com](https://replit.com) → New Repl → import from GitHub.
2. Запуск по умолчанию — `npm start`. Порт берётся из `PORT`.

> ВАЖНО: в бесплатном облаке данные хранятся в `data.json` на эфемерном диске
> и могут сбрасываться при перезапуске/сне. Для постоянства нужен платный тариф
> с постоянным томом, либо подключение внешней БД. Для демо/личного использования — ок.

## SMS-вход по номеру телефона (TextBee)

Чтобы работал вход по телефону (SMS-код), задайте серверу переменную окружения
`TEXTBEE_API_KEY` (ваш ключ из https://textbee.dev → Account → API Key).

Локально: создайте `server/.env` (см. `.env.example`) со строкой
`TEXTBEE_API_KEY=ваш_ключ`.

В облаке (Render/Railway): добавьте переменную окружения `TEXTBEE_API_KEY`
в настройках сервиса (не в код/репозиторий).

Важно: ключ хранится ТОЛЬКО на сервере. Фронтенд SMS не отправляет — он зовёт
`/api/otp/request` → `/api/otp/verify`, а сервер через TextBee отправляет SMS на
подключённый к аккаунту Android-телефон пользователя.

## Подключение сайта (GitHub Pages или любого клиента) к облачному серверу

После деплоя в облако вы получите публичный URL, например
`https://laikgems-server.onrender.com`.

Чтобы фронтенд (статический сайт, например `https://laikgemscybersport-source.github.io/Neon/`)
подключался к этому серверу, сделайте одно из:

1. **В браузере (быстро):** откройте сайт, в консоли (F12) выполните
   ```js
   localStorage.setItem('neon_server','https://laikgems-server.onrender.com'); location.reload();
   ```
   Фронтенд начнёт ходить на ваш облачный сервер.

2. **Постоянно в коде:** в `messenger_v2.html` у константы `API_ORIGIN` приоритет
   берётся из `localStorage.neon_server`. Можно зашить адрес напрямую в логику
   (см. комментарий в коде), если хотите, чтобы это было встроено жёстко.

## API

| Метод | Путь | Что делает |
|-------|------|-----------|
| POST  | `/api/register` | Регистрация `{email,password,name}` → `{token,user}` |
| POST  | `/api/login` | Вход `{email,password}` → `{token,user}` |
| POST  | `/api/logout` | Выход |
| GET   | `/api/users` | Список всех пользователей (нужен токен) |
| GET   | `/api/me` | Текущий пользователь (нужен токен) |
| POST  | `/api/update` | Обновить профиль (нужен токен) |
| GET   | `/api/contacts` | Мои контакты (нужен токен) |
| POST  | `/api/contacts` | Добавить контакт `{email,name}` (нужен токен) |
| DELETE| `/api/contacts?email=` | Удалить контакт (нужен токен) |
| GET   | `/api/chat?with=` | История чата с пользователем (нужен токен) |
| POST  | `/api/message` | Отправить сообщение `{to,text}` (нужен токен) |

Авторизация: заголовок `Authorization: Bearer <token>`.