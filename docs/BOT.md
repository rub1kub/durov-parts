# Личные контакты бота

Бот записывает в `bot_private_contacts` автора входящей команды, текста или вложения в личном чате. Поле `first_message_at` содержит Unix-время самого раннего зафиксированного сообщения. Для профиля Mini App используется таблица `users`. Запись о личном контакте появляется, только когда пользователь сам отправляет боту сообщение.

```sql
SELECT user_id AS chat_id
FROM bot_private_contacts
ORDER BY user_id;
```

Контакт можно сопоставить с профилем по `users.id = bot_private_contacts.user_id`. Учёт начинается с установки этой версии. Для старых профилей без нового сообщения источник обращения остаётся неизвестным. Запись сохраняется и после блокировки бота.

## Тестовые ссылки

`/start test` открывает `/test/` кнопкой Mini App. Для `/start test_r_<code>` бот выдаёт URL-кнопку `https://t.me/durovparts_app?startapp=test_r_<code>`. Telegram передаёт исходный параметр в подписанном `initData` основного приложения. Публичная точка входа должна направить такой запуск в `/test/`, сохранив параметры Telegram. Атрибуцию выполняет тестовая среда после проверки подписи.

## Эмодзи и аватар

Исходники оформления — `assets/telegram/emoji/{figurine,share,vote}.tgs` и `assets/telegram/avatar.jpg`. Для локальной проверки файлов выполните `node scripts/bot-branding.mjs`. Команда проверяет gzip/Lottie, размер, холст, частоту кадров, длительность и сигнатуру JPEG. Обычный запуск работает офлайн. [Требования к TGS](https://core.telegram.org/stickers#animated-stickers-and-emoji)

Установку выполняет координатор на сервере с настроенным `BOT_TOKEN` командой `node scripts/bot-branding.mjs --apply`. По умолчанию путь к состоянию — `DATA_DIR/telegram-media.json` (для обычной установки `var/data/telegram-media.json`). Переопределение — `BOT_MEDIA_CONFIG`. Бот и установщик должны видеть один постоянный файл. В нём сохраняются проверенные ID трёх ролей, их Telegram file_id и SHA-256 исходников. В production с текущим unit-файлом путь по умолчанию — `/var/lib/durov-parts/telegram-media.json`. Сохраните файл при переносе сервиса, чтобы повторный запуск мог распознать установленный аватар.

Для создания набора нужен числовой Telegram `user_id` его владельца. Если администратор указал `BOT_STICKER_OWNER_ID`, установщик использует этот ID. Иначе он пробует ID самого бота из проверенного `getMe()`. Если Telegram отклонит владение ботом, задайте ID согласившегося владельца и повторите команду. Владелец может узнать свой ID из `from.id` собственной входящей команды. Уже установленный набор читается без выбора владельца. [createNewStickerSet](https://core.telegram.org/bots/api#createnewstickerset) · [Владение наборами](https://core.telegram.org/api/stickers#sticker-sets)

Имя набора зависит от содержимого трёх TGS. Установщик ищет его через `getStickerSet` и при отсутствии создаёт одним multipart-запросом. Затем сверяет роли, ID файлов, тип `custom_emoji` и признаки анимации через `getStickerSet` и `getCustomEmojiStickers`. При изменении одной анимации для остальных установщик использует сохранённые file_id. В сообщениях бот читает sidecar заново для каждой команды. При явном отказе Telegram в оформлении он один раз отправляет обычный текст с той же кнопкой. [getStickerSet](https://core.telegram.org/bots/api#getstickerset) · [getCustomEmojiStickers](https://core.telegram.org/bots/api#getcustomemojistickers)

Установщик сначала вызывает `setMyProfilePhoto` с JPEG. Перед запросом он сохраняет отметку `pending`, после подтверждения — `applied`. Только затем начинается проверка набора эмодзи. Если Telegram отклонит владельца набора, повторный запуск с `BOT_STICKER_OWNER_ID` пропустит уже установленный аватар. При потере ответа на загрузку аватара координатор сверяет изображение в профиле бота. Если аватар установлен, `--apply --confirm-avatar` подтвердит сохранённый хеш. Если профиль по-прежнему показывает прежний аватар, `--apply --retry-avatar` повторит загрузку. [setMyProfilePhoto](https://core.telegram.org/bots/api#setmyprofilephoto)

## Профиль, меню и проверка ответа

`scripts/bot-setup.mjs --apply` публикует About и What can this bot do для RU, EN и языка по умолчанию, перечитывает значения и задаёт общее меню **Open App**. В личном чате после русской команды бот устанавливает кнопку меню **Открыть приложение**. При смене языка на английский он возвращает общее меню. Обычная inline-кнопка ведёт в нужный раздел приложения. Тестовые ссылки сохраняют отдельные подписи и маршруты. [setChatMenuButton](https://core.telegram.org/bots/api#setchatmenubutton)

Telegram разрешает кастомные эмодзи в тексте и иконках inline-кнопок ботам с дополнительным именем, купленным на Fragment. Для сообщений, отправленных самим ботом в личные чаты, группы и супергруппы, также подходит Premium у владельца **бота**. Владелец набора может быть другим человеком. Этот бот отвечает на команды в личном чате. Клиенты могут показывать обычное Unicode-эмодзи и текст кнопки. [Правила форматирования](https://core.telegram.org/bots/api#formatting-options) · [Поля inline-кнопки](https://core.telegram.org/bots/api#inlinekeyboardbutton)

Офлайн-проверка — `node --test tests/bot.test.mjs tests/bot-media.test.mjs`. Для проверки в Telegram координатор после установки сам открывает личный чат с ботом и отправляет одну команду `/help`. В ответе будут эмодзи доли и голосования, кнопка откроет приложение. Этот сценарий не обращается к списку контактов.

Баннер над What can this bot do координатор устанавливает через BotFather → Edit Bot → Edit Description Picture (`/setdescriptionpic`, если команда доступна в клиенте). В опубликованном HTTP Bot API отдельного метода для этого баннера нет. Методы `setMyDescription` и `setMyProfilePhoto` меняют текст и аватар соответственно. [BotFather](https://core.telegram.org/bots/features#botfather) · [Методы профиля](https://core.telegram.org/bots/api#setmydescription)
