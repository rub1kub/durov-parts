# Тестовые NFT Durov Parts

## Действующая коллекция

Редакция `studio-01` содержит отдельную обложку коллекции и 1 000 пронумерованных изображений 896 × 896 с фигуркой на золотом пазле и именем `@durovparts_app`. У каждой NFT есть английское описание, номер, вес голоса и ссылка на бота. Публичные метаданные testnet отмечают учебный характер выпуска. [Коллекция](https://durov.grampump.app/test/nft/v4/collection.json) · [Part 004](https://durov.grampump.app/test/nft/v4/item-3.json) · [Обложка](https://durov.grampump.app/nft/images/part-004.webp)

Команда `python3 scripts/edition.py` создаёт обложки пилота в `var/mainnet-nft/images/` и метаданные в `var/testnet-nft/studio-01/`. Для основного выпуска `python3 scripts/puzzle_edition.py` упаковывает 1 000 индивидуальных карточек в `var/mainnet-nft/puzzle-01/`. Контракт пилота продолжает использовать опубликованные URI `/test/nft/v4/collection.json` и `/test/nft/v4/item-<index>.json`. Первоначальные документы V4 доступны под `/test/nft/legacy-v4/`, следующая архивная редакция с именем бота — под `/test/nft/v4-art-1/`. [Архив V4](https://durov.grampump.app/test/nft/legacy-v4/collection.json) · [Редакция v4-art-1](https://durov.grampump.app/test/nft/v4-art-1/item-0.json)

## Исторический тестовый выпуск

Команда из корня проекта создаёт полный статический набор для TON testnet (global ID `-3`).

```sh
python3 scripts/metadata_testnet.py
```

Результат лежит в `var/testnet-nft/`. Содержимое этого каталога публикуется под `https://durov.grampump.app/test/nft/` с сохранением вложенного каталога `images/`. Параметр `--dest` позволяет собрать такой же пакет в другом локальном каталоге.

| Назначение | Значение для TON CLI |
| --- | --- |
| Коллекция частей, `CollectionContent.collectionUri` | `https://durov.grampump.app/test/nft/collection.json` |
| Общий префикс частей, `CollectionContent.itemBaseUri` | `https://durov.grampump.app/test/nft/` |
| Содержимое NFT части | `item-<index>.json`, десятичный индекс 0…999. Например, `item-16.json` для Part 017. |
| Коллекция тестового оригинала | `https://durov.grampump.app/test/nft/original-collection.json` |
| Тестовый оригинал | `https://durov.grampump.app/test/nft/original.json` |

Для URI коллекций и оригинала используется off-chain представление TEP-64. Геттер коллекции частей добавляет к общему префиксу строку из NFT и возвращает полный URI с префиксом `0x01`. [TEP-64](https://github.com/ton-blockchain/TEPs/blob/master/text/0064-token-data-standard.md)

Локальные `item-0.json`…`item-999.json` ссылаются на `images/part-001.webp`…`images/part-1000.webp`. Все обложки имеют размер 512×512 и английскую подпись, соответствующую номеру. Коллекция частей использует `images/collection.webp`, тестовый оригинал и его коллекция — `images/original.webp`. Названия и описания обозначают тестовую природу объектов. Доля 1/1000 относится только к симуляции. Во всех документах выставлено `durov_parts.realGiftRights = false`.

В `manifest.json` записаны URI для CLI, версии рендерера и SHA-256 каждого из 2005 файлов пакета. Сборка выполняется локально, а повтор в тот же каталог проверяет совпадение байтов.

Две контрольные сборки дали SHA-256 манифеста `a5763c38c0cc111e5851c08948d9684f14b1b30dd1cf641abf8a39eb700d9a63`. Вместе с манифестом набор занимает 19 915 478 байт. Проверены все 1000 пар индекса и номера, включая пиксели подписей в WebP.
