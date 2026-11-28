# TON testnet V4 — обычный подарок Telegram

Код контракта V4 отдельный. Новый выпуск использует off-chain custody, сеть -3, 1000 уникальных частей и фиксированный commitment модели подарка. Кошелёк хранителя и независимый регистратор отдельно подтверждают одну привязку. Учёт TON доказывает поступившие средства. Цена сделки в Telegram и затраты на апгрейд являются заявлением хранителя.

| Получатель | ABI сообщения в порядке полей | Приложить |
| --- | --- | --- |
| Коллекция | ConfirmGift#44500501 giftCommitment:uint256 (хранитель) | 0,04 tTON |
| Коллекция | AttestGift#44500502 giftCommitment:uint256 (регистратор) | 0,04 tTON |
| Своя NFT | RequestGiftRound#44500510 round:uint32 (следующий номер) | 0,06 tTON |
| Коллекция | HolderRoundAck#44500511 round:uint32 index:uint16 holder:address issuedAt:uint32 (от канонической NFT) | остаток NFT |
| Своя NFT | CastGiftVote#44500512 round:uint32 choice:uint2 | 0,06 tTON за NFT |
| Коллекция | GiftVoteAck#44500513 round:uint32 index:uint16 choice:uint2 holder:address issuedAt:uint32 (от NFT) | остаток NFT |
| Коллекция | FinishGiftVote#44500514 round:uint32 | 0,04 tTON |
| Коллекция | ReportGiftExecution#44500520 round:uint32 choice:uint2 gross:coins upgradeCost:coins evidenceHash:uint256 (хранитель) | 0,04 tTON |
| Коллекция | FundGiftProceeds#44500521 round:uint32 amount:coins evidenceHash:uint256 (хранитель) | amount + 0,04 tTON |

Choice 0 keep, 1 sell, 2 upgrade_sell. Значение 3 недействительно. Раунд может открыть владелец любой подтверждённой части через её контракт с момента готовности выпуска. Вес одной NFT равен одному. Первый раунд 1. Приём голосов при openedAt < issuedAt <= now < endsAt. Окно 604800 с. Для любого решения нужно минимум 501 из 1000. При keep или отсутствии большинства исходное хранение продолжается, следующий раунд разрешён спустя 86400 с после закрытия. Открытие и голосование при владении коллекцией в escrow запрещены. Дедупликация по индексу и раунду переживает переводы. Прямые V3 OpenVote и StartAuction исключены.

- get_gift_governance() → version=4, round, state, openedAt, endsAt, nextOpenAt, keepVotes, sellVotes, upgradeSellVotes, threshold=501, total=1000, canRequestRound. Состояния 0 idle, 1 open, 2 no_majority, 3 keep, 4 sell, 5 upgrade_sell. canRequestRound относится к выпуску; дополнительно проверить TEP-62 get_nft_data и подтверждённый get_unit(index).
- get_part_vote(round,index) → −1 для отсутствующего голоса или другого раунда, иначе 0/1/2.
- get_gift_execution() → phase, custodianReady, registrarReady, round, choice, reportedAt, fundedAt, gross, upgradeCost, expectedDeposit, deposited, platformFee, distributable, perPart, redeemed, evidenceHash. До решения choice = −1.
- phase 0 awaiting_readiness, 1 trading, 2 awaiting_custodian_report, 3 awaiting_proceeds, 4 settled. Для keep фазой остаётся trading. После одобрения продажи первичка закрывается. Завершаются уже оплаченные минты. Только хранитель фиксирует исполнение для принятого round и choice. Для sell upgradeCost=0. В testnet суммы обозначают nano test TON. expectedDeposit = gross − upgradeCost. Все expectedDeposit должны физически поступить отдельным внутренним сообщением. platformFee = floor(expectedDeposit × settlementFeeBps / 10000), distributable = expectedDeposit − platformFee. perPart = floor(distributable / 1000). Выплата держателю доступна через существующие RedeemPart и Withdraw только после депозита. Казне причитаются невыпущенные доли и остаток округления.
- Манифест contractVersion=4, custodyModel=telegram-gift, exitPolicy=holder-vote-telegram, custodian, giftCommitment, original=null, originalCollection=null. Публиковать доступные действия только при совпадении кода V4, адреса StateInit, конфигурации и актуальной фазы. Публичный план сам по себе не свидетельствует о принятой выручке или владении подарком в Telegram.

## Чтение состояния

Начальный StateInit содержит тег 0x00 и ссылку на GiftConfig. Активное состояние имеет тег 0x04, затем phase:uint8, custodianReady:bool, registrarReady:bool, nextIndex:uint16, soldCount:uint16 и четыре ссылки в порядке config, book, ledger, exchange. GiftConfig содержит четыре ссылки — gift, wallets, terms, content. Gift хранит custodian:address и commitment:uint256. Wallets, PrimaryBook, Ledger, индивидуальный StateInit NFT и TradeSettled сохраняют формат V3. Terms содержит networkId:int32, unitPrice:coins, primaryFeeBps:uint16, marketFeeBps:uint16, settlementFeeBps:uint16, primaryEndsAt:uint32. Эта дата информационная. Котировка имеет свой validUntil. Exchange содержит lots:HashmapE 16 ^Lot и ссылки ballot, execution. get_release_status() возвращает phase, custodianReady, registrarReady, nextIndex, soldCount, denominator, secondaryUnlocked, tradingOpen.

Поле ledger.auctionGross зарезервировано для исторической схемы учёта. Цену, внесённый объём и распределение V4 читайте через get_gift_execution(). Показанные gross и upgradeCost после отчёта являются заявлением хранителя. До финансирования deposited, platformFee, distributable и perPart остаются нулевыми. Для продажи прямые V3-аукционные opcodes исключены из диспетчера. Смарт-контракт V4 принимает отдельные test TON, физическое хранение и исполнение в Telegram остаются у хранителя.

## Пилот durov-parts-pilot-04

Публичный план и три неподписанных сообщения StateInit и готовности получены из утверждённого профиля. [План](public/pilot-plan.json) · [Неподписанные сообщения](public/pilot-setup.json)

Code hash коллекции V4 — `6bb1c8b133c5f196fe0e4bf0ca79145a1cbd7049a645af92ed2c16ce0f26769b`, части — `72724dab128ffb21d1aa5ae931cb480fdcebbf15387ae8eb495063d53824dfc0`. Обе ячейки поставляются с V4 CLI. В StateInit закреплён базовый адрес метаданных `https://durov.grampump.app/test/nft/v4/`. Для пересборки требуются Acton 1.1.0 и Node.js 22. Команды выполняются из корня проекта.

```sh
npm ci --prefix chain/testnet --ignore-scripts
(cd chain/v4 && acton build && acton test tests)
./chain/v4/pilot emulate --out /tmp/durov-v4-preview
```

Оператор использует выделенные testnet-кошельки в прежнем приватном формате `wallets.<role>` и отдельный каталог V4. Если публичный профиль назначает sponsor хранителем, используется тот же ключ. Для развёртывания прикладывается 0,18 tTON, для двух подтверждений — по 0,04, для привязки реферера — 0,045, для контрольной покупки одной части — 0,13. При нехватке средств регистратора или покупателя `run` пополняет их со sponsor. Для V4 используется отдельный постоянный журнал с привязкой к StateInit. Сохранённый подписанный пакет позволяет продолжить тот же шаг после сетевого таймаута. Открытие и голосование используют средства держателя, для одного сообщения требуется 0,06 tTON плюс расходы кошелька.

```sh
PLAN=chain/v4/public/pilot-plan.json
OUT=output/testnet/pilot-04
KEYS=/private/operator/pilot.json

./chain/v4/pilot plan --input /tmp/durov-v4-public-plan-input.json --out "$OUT"
./chain/v4/pilot prepare-operator --plan "$PLAN" --private "$PREVIOUS_KEYS" --operator "$KEYS"
./chain/v4/pilot run --plan "$PLAN" --private "$KEYS" --out "$OUT"
./chain/v4/pilot verify --plan "$PLAN" --out "$OUT"
./chain/v4/pilot export-registrar --plan "$PLAN" --private "$KEYS" --signer /private/operator/v4-registrar.json
./chain/v4/pilot open --plan "$PLAN" --private "$KEYS" --role buyer --index 0 --round 1 --out "$OUT"
./chain/v4/pilot governance --plan "$PLAN" --holder "$HOLDER" --indices 0 --out "$OUT"
```

`verify` читает обычный или архивный источник TON Center и проверяет подлинные входящие квитанции обоих участников, канонический MintAck и TradeSettled контрольной покупки. В фазах 3 и 4 он проверяет отчёт, а в фазе 4 также тело, отправителя и полную сумму фактического внесения. Результат — `release.testnet.json`. `governance` записывает текущие показатели и подтверждённые права выбранного кошелька в `governance.testnet.json`. Для уже открытого раунда повтор с тем же номером использует его текущее состояние.

Контрольный покупатель использует `--role buyer`. Любой другой владелец подтверждённой NFT может использовать `--role holder` и свой файл с записью `wallets.holder` в том же формате. Перед отправкой CLI проверяет владельца каждой выбранной части через TEP-62. Для одной части держатель выбирает один вариант из трёх. Несколько частей можно указать через `--indices 0,1,2`. С момента открытия должна пройти хотя бы одна секунда для принятия новых квитанций.

```sh
./chain/v4/pilot vote --plan "$PLAN" --private "$KEYS" --role buyer --indices 0 --round 1 --choice keep --out "$OUT"
```

Варианты параметра — `keep`, `sell` и `upgrade_sell`. Команда `emulate --out` сохраняет `governance.preview.json` с открытием раунда, отдельным голосом и большинством для каждого решения, отчётом хранителя и внесением средств. Состояния получены из локальной TVM. [Снимки для проверки интерфейса](public/governance.preview.json)

Для backend укажите абсолютный `TESTNET_REGISTRAR_COMMAND` на `chain/v4/bind-referral` и `TESTNET_REGISTRAR_FILE` на отдельный credential регистратора. Задайте префикс постоянного журнала через `TESTNET_REGISTRAR_STATE`. V4 добавляет к префиксу пространство своего выпуска. Поддерживается read-only systemd LoadCredential. Для контрольной пары `registration-request --plan "$PLAN" --out "$OUT"` сохраняет публичный запрос, последующий вызов `"$TESTNET_REGISTRAR_COMMAND" < "$OUT/registration-request.json"` возвращает `confirmed` при существующей привязке.
