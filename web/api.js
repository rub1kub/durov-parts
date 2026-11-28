import { copy, locale } from './i18n.js';
import { base } from './environment.js';
// A restricted launch authenticates before loading the application, including in cookie-less WebViews.
const entry = document.getElementById('launch-entry');
let initialSession = entry?.verifiedSession || '';
if (entry) delete entry.verifiedSession;
let bearer = initialSession;

export function useSession(session) {
  bearer = session || '';
}

function failure(path, status) {
  if (status === 401) return copy.signInAgain;
  if (status >= 500) return copy.serverDown;
  if (path === 'wallet/link') return status === 409
    ? copy.walletConflict
    : copy.invalidProof;
  if (path === 'chat') return copy.chatUnavailable;
  if (status === 403) return copy.fromBot;
  return copy.requestFailed;
}

export async function request(path, body) {
  if (path === 'session' && initialSession) {
    const session = initialSession;
    initialSession = '';
    return {ok:true,session};
  }
  const headers = { 'Accept-Language': locale };
  const options = { headers, credentials: 'same-origin', cache: 'no-store' };
  if (body !== undefined) {
    options.method = 'POST';
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  if (bearer && path !== 'session') headers.Authorization = 'Bearer ' + bearer;
  const controller = new AbortController();
  options.signal = controller.signal;
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    const response = await fetch(base + 'api/' + path, options);
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      if (data?.code === 'launch_closed') location.reload();
      const localized = response.headers.get('Content-Language') === locale && typeof data?.error === 'string';
      throw Object.assign(new Error(localized ? data.error : failure(path, response.status)), { status: response.status,
        code: typeof data?.code === 'string' ? data.code : '', retryAfter: Number(data?.retryAfter) || 0 });
    }
    return await response.json();
  } catch (error) {
    if (error.status) throw error;
    throw new Error(copy.offline);
  } finally {
    clearTimeout(timer);
  }
}
