// Вход через подписку на канал владельца: «все, кто пользуется моими ботами, подписаны
// на @DigmenDevLogs» (его просьба 23.10). Тот же принцип, что в станке и в нарезчике видео:
//  - проверка — getChatMember, Telegram отдаёт её только АДМИНАМ канала, поэтому бот должен быть
//    в канале админом (без прав). Пока это не так — «не знаю», и человека НЕ блокируем: наша
//    недонастройка не должна стоить пользователя; владельцу раз в сутки пишем, что делать;
//  - проверяем при каждом сообщении: отписался — скачивать нельзя, пока не вернётся (его просьба
//    18.12.2026). На диске помним, кто уже был подписан, чтобы сказать ему именно про отписку;
//  - владельца бота не проверяем.
import fs from 'node:fs';
import path from 'node:path';
import { InlineKeyboard } from 'grammy';
import { config } from './config.js';

const DATA_DIR = path.resolve(config.tmpDir, '..', 'data');
const FILE = path.join(DATA_DIR, 'subscribed.json');

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    return new Set();
  }
}
const passed = load();

function persist() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify([...passed]));
  } catch {
    /* не критично: человека просто попросят подтвердить ещё раз после рестарта */
  }
}

/** Статус участника канала → подписан ли. Чистая функция — под тесты. */
export function isMemberStatus(status, isMember) {
  if (status === 'creator' || status === 'administrator' || status === 'member') return true;
  if (status === 'restricted') return isMember === true;
  return false; // left, kicked
}

export async function checkSubscribed(api, userId) {
  try {
    const m = await api.getChatMember(config.channel, userId);
    return isMemberStatus(m.status, m.is_member) ? 'yes' : 'no';
  } catch {
    return 'unknown';
  }
}

export const hasPassed = (id) => passed.has(String(id));
export function markPassed(id) {
  if (passed.has(String(id))) return;
  passed.add(String(id));
  persist();
}

export function unmarkPassed(id) {
  if (passed.delete(String(id))) persist();
}

export const channelUrl = () => 'https://t.me/' + config.channel.replace(/^@/, '');

export const SUBSCRIBE_TEXT = (channel) =>
  `📢 Чтобы пользоваться ботом, подпишись на канал ${channel}.\n\n` +
  'Там я пишу про свои проекты и когда что-то обновляется или ломается. Подписался — жми «Я подписался».';

// Второй бот владельца: показываем каждому новому пользователю (просьба 18.12.2026).
export const PROMO = '🎵 А видео из TikTok до 1900 МБ качает мой второй бот: @dwl_robot';

export const UNSUBSCRIBED_TEXT = (channel) =>
  `📢 Ты отписался от канала ${channel}, поэтому скачивание закрыто.\n\n` +
  'Подпишись снова и жми «Я подписался» — доступ вернётся сразу.';

export const sendSubscribePrompt = (ctx, { left = false } = {}) =>
  ctx.reply((left ? UNSUBSCRIBED_TEXT : SUBSCRIBE_TEXT)(config.channel), { reply_markup: subscribeKb() });

const subscribeKb = () =>
  new InlineKeyboard().url('📢 Подписаться', channelUrl()).row().text('✅ Я подписался', 'subcheck');

/**
 * Ставит вход через подписку на бота. Вызывать ДО проверки доступа (access.js): неподписанному
 * не нужно слать владельцу карточку «хочет пользоваться».
 */
export function subscriptionGate(bot, { onSubscribed } = {}) {
  if (!config.channel) return; // CHANNEL пуст — вход выключен
  let alertAt = 0;

  bot.use(async (ctx, next) => {
    const from = ctx.from;
    if (!from) return next();
    if (String(from.id) === String(config.ownerId)) return next();
    if (ctx.callbackQuery?.data === 'subcheck') return next();

    const st = await checkSubscribed(ctx.api, from.id);
    if (st === 'yes') {
      markPassed(from.id);
      return next();
    }
    if (st === 'unknown') {
      // Бот не админ канала — проверить нельзя. Не блокируем, но владельцу говорим (раз в сутки).
      if (Date.now() - alertAt > 24 * 3600_000) {
        alertAt = Date.now();
        await ctx.api
          .sendMessage(
            config.ownerId,
            `📢 Не могу проверить подписку на ${config.channel}: бот не админ канала. Добавь @${ctx.me.username} ` +
              'в администраторы канала (права не нужны) — пока пускаю всех без проверки.',
          )
          .catch(() => {});
      }
      return next();
    }
    // Не подписан.
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Сначала подпишись на канал' }).catch(() => {});
    const left = hasPassed(from.id);
    unmarkPassed(from.id);
    await sendSubscribePrompt(ctx, { left });
  });

  bot.callbackQuery('subcheck', async (ctx) => {
    const st = await checkSubscribed(ctx.api, ctx.from.id);
    if (st === 'no') {
      await ctx.answerCallbackQuery({ text: 'Пока не вижу подписки. Подпишись и нажми ещё раз.', show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    if (st === 'unknown') {
      // Проверить не вышло — доступ решит владелец по карточке (access.js).
      await ctx.reply('Не получилось проверить подписку. Напиши /start — передам запрос автору.');
      return;
    }
    markPassed(ctx.from.id);
    const open = onSubscribed ? onSubscribed(ctx.from.id) : true;
    await ctx.reply(open ? `✅ Подписка есть — скачивание разрешено! Пришли ссылку на YouTube-видео.\n\n${PROMO}` : '🚫 Доступ закрыт автором бота.');
  });
}
