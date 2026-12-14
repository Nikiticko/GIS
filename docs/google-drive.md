# Імпорт вкладень із Google Drive

## Google Cloud Console

1. Створіть окремий Google Cloud проєкт для тестування. У **APIs & Services → Library** увімкніть **Google Drive API**.
2. У **Google Auth Platform** налаштуйте назву застосунку, контактну адресу, тип аудиторії та OAuth consent screen. Додайте тільки `https://www.googleapis.com/auth/drive.readonly`. Для режиму **Testing** додайте потрібні Google-адреси до списку тестувальників.
3. Створіть **OAuth Client ID → Web application**. У **Authorized redirect URIs** додайте точні адреси, які використовуватимете: `http://localhost:5173/api/google/oauth/callback`, `https://<тестовий-домен>/api/google/oauth/callback` та `https://<production-домен>/api/google/oauth/callback`. У кожному середовищі `GOOGLE_REDIRECT_URI` має точно збігатися з одним із цих URI. Рекомендовано окремі OAuth clients для тесту й production.
4. Встановіть `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` і `GOOGLE_TOKEN_ENCRYPTION_KEY` у конфігурації сервера. Ключ згенеруйте командою `openssl rand -base64 32`, зберігайте окремо від бази даних і не змінюйте без плану ротації: без старого ключа підключені акаунти доведеться підключати повторно.

## Локальний запуск

1. Налаштуйте локальну БД за чинною інструкцією проєкту та застосуйте міграцію `0015_google_drive` через `npm run db:migrate` або звичайний `npm run dev`, якщо використовується локальна БД проєкту.
2. Запустіть `npm run dev`, відкрийте `http://localhost:5173`, увійдіть у GIS і відкрийте вибір вкладень через **Google Drive** у формі об’єкта. Оберіть **Підключити Google Drive**. OAuth відкриється в окремій вкладці, а сторінка GIS з незбереженими даними залишиться відкритою.
3. Для Telegram Mini App надайте локальному Vite публічну HTTPS-адресу через тунель, налаштуйте цю адресу в Telegram-боті, `TELEGRAM_WEBHOOK_URL` для дозволеного хоста Vite та Google redirect URI на ту саму HTTPS-адресу. Відкривайте Mini App через бота. Google OAuth відкриється зовнішнім браузером; після підключення скористайтеся кнопкою повернення до Telegram.

`GOOGLE_REDIRECT_URI` має бути адресою того самого середовища, через яке починається OAuth. Для локального браузера використовуйте localhost; для тесту через Telegram — адресу тунелю. Не додавайте секрети до репозиторію.

## Робота й обмеження

- У картці об’єкта та при створенні об’єкта оберіть **Google Drive**, позначте файли й збережіть об’єкт. Імпорт починається після збереження; скасування чернетки не створює вкладень. Для приватних вкладень діють чинні права GIS.
- Кожний імпорт є незалежною копією в чинному сховищі GIS. Хід роботи, помилки окремих файлів, скасування та повтор доступні в панелі імпорту. Документи Google експортуються в DOCX, XLSX та PPTX. `files.export` має [ліміт 10 МБ](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export). Інші нативні типи Google не імпортуються.
- Пошук за назвою використовує `name contains` Google Drive API: [він знаходить початок назви, а не довільний фрагмент](https://developers.google.com/workspace/drive/api/guides/ref-search-terms).
- `drive.readonly` є [обмеженим дозволом](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Для production поза винятками Google потрібна перевірка OAuth-застосунку; за зберігання таких даних на сервері може знадобитися оцінка безпеки. У режимі External/Testing доступ мають лише тестові користувачі, а [refresh token зазвичай діє 7 днів](https://developers.google.com/identity/protocols/oauth2). Після закінчення доступу користувач має підключити акаунт повторно.
- Для відкриття Mini App із зовнішнього браузера використовується посилання на бота `t.me/<бот>?startapp`; бот повинен мати налаштований Main Mini App. Повернення до вже відкритого WebView залежить від платформи Telegram.
