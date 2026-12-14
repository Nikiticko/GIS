# Імпорт вкладень із Google Drive

## Google Cloud Console

1. Створіть окремі Google Cloud проєкти для тестування й production. У **APIs & Services → Library** кожного увімкніть **Google Drive API**.
2. У **Google Auth Platform** налаштуйте назву застосунку, контактну адресу, тип аудиторії та OAuth consent screen. Додайте тільки `https://www.googleapis.com/auth/drive.readonly`. Для режиму **Testing** додайте потрібні Google-адреси до списку тестувальників.
3. Створіть **OAuth Client ID → Web application** у кожному проєкті. Для локального тесту додайте `http://localhost:5173/api/google/oauth/callback`, для production — `https://<production-домен>/api/google/oauth/callback`. `GOOGLE_REDIRECT_URI` кожного середовища має точно збігатися з дозволеним URI його клієнта. Production OAuth client не повинен містити тестових адрес.
4. Встановіть `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` і `GOOGLE_TOKEN_ENCRYPTION_KEY` у конфігурації сервера. Ключ згенеруйте командою `openssl rand -base64 32`, зберігайте окремо від бази даних і не змінюйте без плану ротації: без старого ключа підключені акаунти доведеться підключати повторно.

## Локальний запуск

1. Налаштуйте локальну БД за чинною інструкцією проєкту та застосуйте міграцію `0015_google_drive` через `npm run db:migrate` або звичайний `npm run dev`, якщо використовується локальна БД проєкту.
2. Запустіть `npm run dev`, відкрийте `http://localhost:5173`, увійдіть у GIS і відкрийте вибір вкладень через **Google Drive** у формі об’єкта. Оберіть **Підключити Google Drive**. OAuth відкриється в окремій вкладці, а сторінка GIS з незбереженими даними залишиться відкритою.
3. Для Telegram Mini App надайте локальному Vite публічну HTTPS-адресу через тунель, налаштуйте цю адресу в Telegram-боті, `TELEGRAM_WEBHOOK_URL` для дозволеного хоста Vite та Google redirect URI на ту саму HTTPS-адресу. Відкривайте Mini App через бота. Google OAuth відкриється зовнішнім браузером; після підключення скористайтеся кнопкою повернення до Telegram.

`GOOGLE_REDIRECT_URI` має бути адресою того самого середовища, через яке починається OAuth. Для локального браузера використовуйте localhost; для тесту через Telegram — адресу тунелю. Не додавайте секрети до репозиторію.

## Production

1. Перевірте, що production-домен спрямований на GIS з HTTPS. Налаштуйте екран згоди, підтвердьте домен і додайте production redirect URI у Google Cloud. `drive.readonly` належить до restricted scopes; для публічного доступу без винятку потрібна [перевірка Google](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) і може знадобитися оцінка безпеки.
2. У `/opt/gis-calendar/.env` на VPS задайте `GOOGLE_CLIENT_ID` та `GOOGLE_CLIENT_SECRET` production OAuth client, `GOOGLE_REDIRECT_URI=https://<production-домен>/api/google/oauth/callback` і постійний `GOOGLE_TOKEN_ENCRYPTION_KEY`. Згенеруйте ключ один раз командою `openssl rand -base64 32`, збережіть окремо від БД і резервної копії. Не друкуйте значення в логах або CI. Зміна ключа без перенесення зашифрованих токенів змусить усіх користувачів підключитися знову.
3. Наявний деплой автоматично перевіряє міграції, створює резервну копію БД і вкладень та застосовує адитивну `0015_google_drive` перед запуском нового API. Перевірте доступність сховища резервних копій і вільне місце на VPS. Після деплою перевірте `/api/health`, підключення тестового Google-акаунта, перегляд приватної мініатюри, імпорт звичайного й конфіденційного файла, відмову в доступі іншому користувачу та повтор помилкового імпорту.

## Робота й обмеження

- У картці об’єкта та при створенні об’єкта оберіть **Google Drive**, позначте файли й збережіть об’єкт. Імпорт починається після збереження; скасування чернетки не створює вкладень. Для приватних вкладень діють чинні права GIS.
- Кожний імпорт є незалежною копією в чинному сховищі GIS. Помилки фонових завдань з'являються компактним повідомленням із повтором для кожного невдалого файла. Завершені файли повторно не імпортуються. Після перезапуску API незавершені завдання позначаються помилкою й доступні для повтору, а завдання в очікуванні відновлюються. Документи Google експортуються в DOCX, XLSX та PPTX. `files.export` має [ліміт 10 МБ](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export). Інші нативні типи Google не імпортуються.
- Мініатюри приватних файлів завантажуються через захищений GIS API з токеном підключеного Google-акаунта. Браузер не отримує прямий `thumbnailLink` або Google-токен; production CSP залишається без змін. Якщо Drive не надає мініатюру, показується іконка файла.
- Пошук за назвою використовує `name contains` Google Drive API: [він знаходить початок назви, а не довільний фрагмент](https://developers.google.com/workspace/drive/api/guides/ref-search-terms).
- `drive.readonly` є [обмеженим дозволом](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Для production поза винятками Google потрібна перевірка OAuth-застосунку; за зберігання таких даних на сервері може знадобитися оцінка безпеки. У режимі External/Testing доступ мають лише тестові користувачі, а [refresh token зазвичай діє 7 днів](https://developers.google.com/identity/protocols/oauth2). Після закінчення доступу користувач має підключити акаунт повторно.
- Для відкриття Mini App із зовнішнього браузера використовується посилання на бота `t.me/<бот>?startapp`; бот повинен мати налаштований Main Mini App. Повернення до вже відкритого WebView залежить від платформи Telegram.
