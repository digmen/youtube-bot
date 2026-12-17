// Ошибки, понятные пользователю. Причину называем только ту, которую назвал сам YouTube;
// тексты в RULES сверены с живыми ответами 18.12.2026. Порядок важен: «Sign in to confirm
// your age» и «Sign in to confirm you're not a bot» — разные вещи, и обе не «приватное».

export class UserFacingError extends Error {
  constructor(userMessage, opts = {}) {
    super(userMessage);
    this.name = 'UserFacingError';
    this.userMessage = userMessage;
    this.alertAdmin = Boolean(opts.alertAdmin);
    this.gone = Boolean(opts.gone);
  }
}

const RULES = [
  {
    test: /not a bot|rate.?limited|too many requests|HTTP Error 429|try again later|page needs to be reloaded/i,
    message: '⏳ YouTube временно не пускает сервер бота, с видео всё в порядке. Автор уже знает, попробуй позже.',
    alertAdmin: true,
  },
  {
    test: /confirm your age|age.?restrict|inappropriate for some users/i,
    message: '🔞 Видео 18+: YouTube показывает его только после входа в аккаунт, скачать не получится.',
  },
  {
    test: /members.?only|join this channel|available to this channel's members/i,
    message: '⭐ Видео только для спонсоров канала, скачать не получится.',
  },
  { test: /private video|video is private/i, message: '🔒 Автор сделал это видео приватным.' },
  {
    test: /(in|from) your (country|location|region)|geo.?restrict|blocked it in/i,
    message: '🌍 Видео закрыто для страны, где стоит сервер бота.',
  },
  {
    test: /premieres? (in|will)|live event will|live stream will|is upcoming/i,
    message: '📡 Видео ещё не вышло: это будущая премьера или эфир. Пришли ссылку, когда закончится.',
  },
  { test: /live stream recording is not available/i, message: '📡 Эфир закончился, а записи YouTube не хранит.' },
  { test: /does not pass filter/i, message: '📡 Это прямой эфир. Скачать можно, когда он закончится и появится запись.' },
  {
    test: /larger than max-filesize|requested format is not available|file too large/i,
    message: '📦 Видео слишком большое: ни одно качество не влезает в предел Telegram (около 2 ГБ).',
  },
  { test: /requires payment|purchase|\brent(al)?\b|music premium|youtube premium/i, message: '💳 Видео платное, скачать не получится.' },
  { test: /\bdrm\b/i, message: '🔐 Видео защищено от копирования (DRM), скачать не получится.' },
  { test: /copyright/i, message: '❌ Видео заблокировано по жалобе правообладателя.' },
  { test: /account .*terminated|account .*closed/i, message: '❌ Канал автора удалён, видео больше нет.' },
  { test: /removed|deleted/i, message: '❌ Видео удалено с YouTube.' },
  { test: /unavailable|does not exist/i, message: '❌ Такого видео на YouTube нет: оно удалено или в ссылке ошибка.', gone: true },
  { test: /truncated|Unsupported URL|is not a valid URL/i, message: '🔗 Ссылка неполная или с ошибкой. Скопируй её ещё раз.' },
  {
    test: /HTTP Error 403/i,
    message: '⛔ YouTube дважды отказал серверу бота в загрузке (403), с видео всё в порядке. Автор уже знает, попробуй позже.',
    alertAdmin: true,
  },
  {
    test: /timed? ?out|connection|resolve|HTTP Error 5\d\d|network/i,
    message: '🌐 Связь с YouTube оборвалась на середине. Попробуй ещё раз.',
    alertAdmin: true,
  },
];

export function mapYtDlpError(output) {
  const text = String(output || '').replace(/[’‘]/g, "'");
  const rule = RULES.find((r) => r.test.test(text));
  if (rule) return new UserFacingError(rule.message, rule);
  return new UserFacingError('🔧 Бот не смог скачать это видео, причину YouTube не назвал. Автор уже знает.', { alertAdmin: true });
}

/** «Видео нет» проверяем вторым путём: если YouTube знает это видео, дело не в нём. */
export async function confirmGone(err, url, fetchImpl = fetch) {
  if (!err.gone) return err;
  try {
    const r = await fetchImpl(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 200) {
      return new UserFacingError('🚧 Видео на YouTube есть, но серверу бота его не отдают. Автор уже знает.', { alertAdmin: true });
    }
  } catch { /* не проверили — остаётся ответ YouTube */ }
  return err;
}
