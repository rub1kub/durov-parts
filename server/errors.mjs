export const giftNotReady='Checkout is currently unavailable.';
export const storefrontClosed='Durov Parts sales have closed.';
const russian = new Map([
  [storefrontClosed,'Продажи Durov Parts закрыты.'],
  ['Only the treasury can change the price.','Изменение цены доступно только с кошелька казны.'],
  ['The collection is not active yet.','Коллекция ещё не активирована.'],
  ['Only the custodian of this release can change its price.','Цену может менять только кошелёк хранителя этого выпуска.'],
  ['The price changed. Refresh before signing.','Цена уже изменилась. Обновите данные перед подписью.'],
  ['Enter the TON price with at most two decimals.','Введите цену в TON с точностью до двух знаков.'],
  ['Enter a different positive price.','Введите новую цену больше нуля.'],
  ['Primary sales are closed.','Первичная продажа закрыта.'],
  [giftNotReady,"Сейчас не удаётся оформить покупку."],
  ["Voting is unavailable for this release or round.","Голосование недоступно для этого выпуска или раунда."],
  ["Invalid voting action.","Некорректный запрос голосования."],
  ["This NFT cannot vote in this round.","Эта NFT не может проголосовать в этом раунде."],
  ["This listing has changed. Refresh the market.","Лот изменился. Обновите список маркета."],
  ["Invalid market action.","Некорректные параметры операции маркета."],
  ["Trading has ended.","Торги завершены."],
  ["This NFT is not available from your wallet.","Эта NFT недоступна для операции с вашего кошелька."],
  ["This NFT already has market access.","Маркет для этой NFT уже включён."],
  ["Enable market access for this NFT first.","Сначала включите маркет для этой NFT."],
  ["A withdrawal is already awaiting confirmation.","Вывод уже ожидает подтверждения."],
  ["This withdrawal request has already been used. Start a new request.","Этот запрос вывода уже использован. Создайте новый запрос."],
  ["There is no confirmed referral credit for this wallet.","Для этого кошелька пока нет подтверждённой реферальной комиссии."],
  ["There is no confirmed balance to withdraw.","Пока нет подтверждённых средств для вывода."],
  ["Send a withdrawal request without payment details.","Сумму и адрес вывода определяет контракт. Отправьте запрос без платёжных реквизитов."],
  ["Select TON testnet in your wallet.","Выберите тестовую сеть TON в кошельке."],
  ["Referral registration is being confirmed. Retry the quote shortly.","Контракт подтверждает реферальную привязку. Запросите котировку ещё раз через несколько секунд."],
  ["The referral registrar is unavailable.","Регистратор рефералов временно недоступен."],
  ["This wallet has another referral attribution.","У этого кошелька уже есть другая реферальная привязка."],
  ["The release index is catching up. Retry shortly.","Данные выпуска обновляются. Повторите запрос через несколько секунд."],
  ["Reconnect the wallet used for this quote.","Подключите кошелёк, для которого создана котировка."],
  ["Primary sales have ended.","Первичная продажа завершена."],
  ["Connect and verify your wallet before requesting a quote.","Перед получением котировки подтвердите свой кошелёк."],
  ["Send a quantity from 1 to 1000 and a request ID.","Укажите от 1 до 1000 частей и идентификатор запроса."],
  ["This request ID belongs to a different quote.","Этот идентификатор запроса уже используется другой котировкой."],
  ["There are fewer parts available than requested.","Доступно меньше частей, чем запрошено."],
  ["TON is temporarily unavailable. Please try again.", "Сервис TON временно недоступен. Попробуйте ещё раз."],
  ["Open the app in Telegram.", "Откройте приложение через Telegram."],
  ["Invalid Telegram sign-in data.", "Данные Telegram недействительны."],
  ["Reopen the app in Telegram to sign in again.", "Откройте приложение заново в Telegram."],
  ["Sign in with a personal Telegram account.", "Нужен личный профиль Telegram."],
  ["Select TON mainnet in your wallet.", "Выберите основную сеть TON."],
  ["Reconnect your wallet and confirm the request again.", "Подтвердите подключение кошелька заново."],
  ["Invalid wallet proof.", "Некорректное подтверждение кошелька."],
  ["The wallet address does not match its initial state.", "Адрес не совпадает с состоянием кошелька."],
  ["This wallet type is not supported yet.", "Этот тип кошелька пока не поддерживается."],
  ["Could not verify the wallet key.", "Не удалось проверить ключ кошелька."],
  ["The wallet public key does not match.", "Ключ кошелька не совпадает."],
  ["The wallet signature is invalid.", "Подпись кошелька не прошла проверку."],
  ["Wallet state is temporarily unavailable.", "Не удалось получить состояние кошелька."],
  ["Could not verify the active wallet contract.", "Не подтверждён активный код кошелька."],
  ["The wallet key is currently unavailable.", "Ключ этого кошелька сейчас недоступен."],
  ["This wallet confirmation has expired or has already been used.", "Подтверждение уже использовано или истекло."],
  ["This wallet is already linked to another profile.", "Кошелёк уже привязан к другому профилю."],
  ["Connect the designated signing wallet again.", "Подключите кошелёк хранителя или регистратора."],
  ["Refresh the current signature step.", "Обновите текущий шаг подписи."],
  ["Mainnet is updating.", "Ожидаем свежие данные основной сети TON."],
  ["Only the registrar can confirm referrals.", "Привязки подтверждает кошелёк регистратора."],
  ["Invalid referral batch size.", "Недопустимое число привязок за подпись."],
  ["Referral requests changed. Refresh the queue.", "Запросы изменились. Обновите очередь."],
  ["Access denied.", "Доступ закрыт."],
  ["Invalid request origin.", "Недопустимый источник."],
  ["Invalid page number.", "Некорректная страница."],
  ["Open the app in Telegram to sign in.", "Откройте приложение в Telegram."],
  ["Request a new wallet connection.", "Обновите запрос на подключение."],
  ["Use true or false for this setting.", "Выберите значение настройки."],
  ["Sales will open after the original gift is secured on-chain.", "Выпуск откроется после размещения оригинального подарка в контракте."],
  ["This action is currently unavailable.", "Действие сейчас недоступно."],
  ["Page not found.", "Страница не найдена."],
  ["Method not allowed.", "Метод недоступен."],
  ["The service is temporarily unavailable. Please try again.", "Сервис временно недоступен. Попробуйте ещё раз."],
  ["Send a JSON object.", "Отправьте JSON-объект."],
  ["Request body is too large.", "Слишком большой запрос."],
  ["Invalid JSON.", "Некорректный JSON."],
  ["Holders’ chat opens after ownership can be verified.", "Чат откроется после подтверждения владения частями выпуска."],
  ["A confirmed NFT part in your linked wallet is required to join.", "Для входа нужна подтверждённая NFT-доля на привязанном кошельке."],
  ["The market opens after all 1,000 parts have been sold.", "Маркет откроется после продажи всех 1 000 частей."]
]);

const unavailable = 'The service is temporarily unavailable. Please try again.';

export function languageTag(tag) {
  const base=tag.trim().toLowerCase().split(/[-_]/)[0];
  return base === 'ru' || base === 'en' ? base : null;
}

export function publicError(error, accepted = '') {
  const supported = accepted.toLowerCase().split(',').map(entry => {
    const [tag, quality] = entry.trim().split(/\s*;\s*q=/);
    return { lang: languageTag(tag), q: quality === undefined ? 1 : Number(quality) };
  }).filter(({lang,q}) => lang && q > 0 && q <= 1);
  const lang = supported.sort((a,b) => b.q-a.q)[0]?.lang ?? 'en';
  const known = Number.isInteger(error?.status) && russian.has(error.message);
  const message = known ? error.message : unavailable;
  return { status:known ? error.status : 503, lang, message:lang === 'ru' ? russian.get(message) : message };
}
