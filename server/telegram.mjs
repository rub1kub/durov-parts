export class TelegramError extends Error {
  constructor(message, code, retryAfter = 0, kind = '') {
    super(message);
    this.code = code;
    this.kind = kind;
    this.retryAfter = Number.isSafeInteger(retryAfter) && retryAfter > 0 ? retryAfter : 0;
  }
}

function failureKind(description = '') {
  if (/invite_hash_(?:expired|invalid)|invite link (?:is |has been )?(?:expired|revoked)/i.test(description)) return 'invite-closed';
  if (/hide_requester_missing|requester (?:is )?missing|no pending join request/i.test(description)) return 'join-missing';
  if (/user_already_participant|already a (?:participant|member)/i.test(description)) return 'already-member';
  if (/chat not found|can't initiate conversation/i.test(description)) return 'dm-unavailable';
  if (/stickerset_invalid|sticker[_ ]?set (?:not found|is invalid)|sticker_?set_not_found/i.test(description)) return 'set-missing';
  if (/short_name_occupied|name is already (?:occupied|taken)|stickerset_name_occupied/i.test(description)) return 'set-exists';
  if (/user_id_invalid|user[_ ]not[_ ]found|user id is invalid|peer_id_invalid|user_is_bot|user is a bot|bot.on.bot|owner.*invalid/i.test(description)) return 'owner';
  if (/emoji|premium/i.test(description)) return 'emoji';
  return '';
}

export async function telegram(method, data = {}, token = process.env.BOT_TOKEN, request = fetch) {
  if (!token) throw new TelegramError('Telegram is not configured', 401);
  let response, json;
  try {
    response = await request(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', ...(data instanceof FormData
        ? {body: data} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(data)}),
      signal: AbortSignal.timeout(12000)
    });
    json = await response.json();
  } catch {
    throw new Error(`No response from Telegram for ${method}`);
  }
  if (json?.ok === false && Number.isInteger(json.error_code)) {
    throw new TelegramError(`Telegram ${method} (${json.error_code})`, json.error_code,
      json.parameters?.retry_after, failureKind(json.description));
  }
  if (!response.ok || json?.ok !== true) throw new Error(`Invalid Telegram response for ${method}`);
  return json.result;
}
