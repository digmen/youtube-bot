import { Bot, InlineKeyboard, InputFile } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';
import { config } from './config.js';
import { extractYouTubeUrl } from './urls.js';
import { enqueueDownload, queuePosition } from './queue.js';
import { cleanupJob, downloadYouTube, hasEnoughDisk } from './downloader.js';
import { UserFacingError } from './errors.js';
import { addPending, approve, deny, isAllowed, isBlocked, isPending, listAllowed, revoke } from './access.js';
import { PROMO, checkSubscribed, sendSubscribePrompt, subscriptionGate } from './channel.js';
import { logUsage, usageStats, usersByActivity } from './usage.js';

export const bot = new Bot(config.botToken, {
  // Отправка файла в 1,9 ГБ не укладывается в обычный предел grammY (500 секунд).
  client: config.telegramApiRoot ? { apiRoot: config.telegramApiRoot, timeoutSeconds: 1800 } : undefined,
});

bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 30 }));

// Вход через подписку на канал — раньше доступа: неподписанному не нужна карточка владельцу.
// Только личка. 07.12.2026: в личных сообщениях канала боты-админы отвечали друг другу
// «подпишись на канал» без остановки.
bot.use((ctx, next) => (ctx.chat && ctx.chat.type !== 'private' ? undefined : next()));
subscriptionGate(bot, {
  onSubscribed: (id) => {
    if (isBlocked(id)) return false;
    approve(id);
    return true;
  },
});

// Подписан на канал → доступ сразу (просьба владельца 17.12.2026). Карточка владельцу
// остаётся на случай, когда Telegram не дал проверить подписку. Кому владелец отказал
// или отозвал доступ, тех подписка не возвращает.
bot.use(async (ctx, next) => {
  const from = ctx.from;
  if (!from) return;
  if (isAllowed(from.id)) return next();
  if (ctx.callbackQuery) return next();
  if (isBlocked(from.id)) {
    await ctx.reply('🚫 Доступ закрыт автором бота.');
    return;
  }

  if (config.channel) {
    const st = await checkSubscribed(ctx.api, from.id);
    if (st === 'yes') {
      approve(from.id);
      // На /start следом придёт приветствие, реклама уже в нём.
      const start = ctx.message?.text?.startsWith('/start');
      await ctx.reply('✅ Вижу подписку на канал — скачивание разрешено!' + (start ? '' : `\n\n${PROMO}`));
      return next();
    }
    if (st === 'no') return sendSubscribePrompt(ctx);
  }

  if (isPending(from.id)) {
    await ctx.reply('⏳ Запрос уже отправлен автору бота — жди подтверждения.');
    return;
  }
  addPending(from.id, { username: from.username, firstName: from.first_name });
  await ctx.reply('📨 Запрос отправлен автору бота. Подтвердит — напишу тебе.');
  const who = from.username ? '@' + from.username : from.first_name || `id ${from.id}`;
  await bot.api
    .sendMessage(config.ownerId, `🆕 Хочет пользоваться YouTube-ботом: ${who} (id ${from.id})`, {
      reply_markup: new InlineKeyboard().text('✅ Разрешить', `allow:${from.id}`).text('🚫 Отклонить', `deny:${from.id}`),
    })
    .catch(() => {});
});

bot.callbackQuery(/^allow:(\d+)$/, async (ctx) => {
  if (String(ctx.from.id) !== String(config.ownerId)) return ctx.answerCallbackQuery();
  const id = ctx.match[1];
  approve(id);
  await ctx.answerCallbackQuery({ text: 'Разрешено' });
  await ctx.editMessageReplyMarkup(undefined).catch(() => {});
  await ctx.editMessageText(`${ctx.callbackQuery.message.text}\n\n✅ Разрешено`).catch(() => {});
  await bot.api.sendMessage(id, `✅ Доступ открыт! Пришли ссылку на YouTube-видео.\n\n${PROMO}`).catch(() => {});
});

bot.callbackQuery(/^deny:(\d+)$/, async (ctx) => {
  if (String(ctx.from.id) !== String(config.ownerId)) return ctx.answerCallbackQuery();
  const id = ctx.match[1];
  deny(id);
  await ctx.answerCallbackQuery({ text: 'Отклонено' });
  await ctx.editMessageReplyMarkup(undefined).catch(() => {});
  await ctx.editMessageText(`${ctx.callbackQuery.message.text}\n\n🚫 Отклонено`).catch(() => {});
  await bot.api.sendMessage(id, '🚫 Доступ не дали.').catch(() => {});
});

// /users — кому разрешено; /revoke <id> — отозвать (только владельцу).
bot.command('users', (ctx) => {
  if (String(ctx.from?.id) !== String(config.ownerId)) return;
  const list = listAllowed();
  ctx.reply(list.length ? '👥 Разрешены:\n' + list.join('\n') : 'Пока никого, кроме тебя.');
});
bot.command('revoke', (ctx) => {
  if (String(ctx.from?.id) !== String(config.ownerId)) return;
  const id = (ctx.match ?? '').trim();
  if (!id) return ctx.reply('/revoke <id>');
  revoke(id);
  ctx.reply(`Отозвано: ${id}`);
});

const WELCOME = [
  '👋 Личный YouTube-загрузчик.',
  '',
  'Пришли ссылку — верну видео файлом. В конце ссылки допиши `audio`, чтобы получить только звук.',
  '',
  PROMO,
].join('\n');

async function alertAdmin(text) {
  const to = config.adminChatId || config.ownerId;
  try {
    await bot.api.sendMessage(to, `⚠️ ${text}`);
  } catch (e) {
    console.error('[bot] Не удалось уведомить админа:', e.message);
  }
}

bot.command('start', (ctx) => ctx.reply(WELCOME));
bot.command('help', (ctx) => ctx.reply(WELCOME));
bot.command('ping', (ctx) => ctx.reply('🏓 pong'));

const startedAt = Date.now();
const stats = { ok: 0, fail: 0 };
function formatUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return [d ? `${d}д` : '', h ? `${h}ч` : '', `${m}м`].filter(Boolean).join(' ');
}
// /stats — только владельцу. Верх с рестарта процесса, низ из usage.jsonl (переживает рестарт).
bot.command('stats', (ctx) => {
  if (String(ctx.from?.id) !== String(config.ownerId)) return;
  const u = usageStats();
  return ctx.reply(
    [
      '📊 Статистика (с рестарта)',
      `⏱ Аптайм: ${formatUptime(Date.now() - startedAt)}`,
      `✅ ${stats.ok} · ❌ ${stats.fail}`,
      `📋 в очереди: ${queuePosition()}`,
      '',
      '📊 За всё время (с запуска журнала)',
      `👥 Уникальных пользователей: ${u.uniqueUsersAllTime}`,
      `📈 Всего скачиваний: ${u.totalEvents} (✅ ${u.ok} · ❌ ${u.fail}, звук: ${u.audio})`,
      `🗓 За 7 дней: ${u.last7d.users} чел., ${u.last7d.events} загрузок`,
      `🗓 За 30 дней: ${u.last30d.users} чел., ${u.last30d.events} загрузок`,
    ].join('\n'),
  );
});

// /activeusers — кто реально скачивал (не путать с /users — там просто допущенные).
bot.command('activeusers', (ctx) => {
  if (String(ctx.from?.id) !== String(config.ownerId)) return;
  const list = usersByActivity();
  if (!list.length) return ctx.reply('Пока никто ничего не скачивал.');
  const lines = list.slice(0, 50).map((u) => {
    const who = u.username ? '@' + u.username : `id ${u.userId}`;
    const last = new Date(u.lastTs).toISOString().slice(0, 16).replace('T', ' ');
    return `${who} — ${u.events} загрузок (✅${u.ok}), последний раз ${last}`;
  });
  const more = list.length > 50 ? `\n…и ещё ${list.length - 50}` : '';
  return ctx.reply(`👥 Активные пользователи (${list.length}):\n` + lines.join('\n') + more);
});

function fmtDuration(sec) {
  if (!sec) return '';
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Задача целиком (скачать + отправить) не дольше этого: загрузка + 40 минут на отправку
// большого файла. Иначе одна повисшая отправка держит задачу вечно.
const JOB_TIMEOUT_MS = (config.downloadTimeoutSec + 2400) * 1000;

class JobTimeoutError extends UserFacingError {
  constructor() {
    super('⏱️ Видео не успело скачаться и отправиться за отведённое время. Попробуй ещё раз.');
    this.name = 'JobTimeoutError';
  }
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new JobTimeoutError()), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// Работу НЕ ждём: grammY берёт следующее сообщение, только когда обработчик вернулся.
// Соседний tiktok-бот на той же архитектуре 08.11.2026 встал на 4,5 дня из-за одной
// зависшей отправки. Обработчик сразу отпускает очередь сообщений, задача живёт отдельно
// (параллельность ограничивает очередь загрузок).
bot.on('message:text', (ctx) => {
  handleLink(ctx).catch((e) => console.error('[bot] Задача упала мимо обработчика:', e));
});

async function handleLink(ctx) {
  const rawText = ctx.message.text.trim();
  if (rawText.startsWith('/')) return;

  const audioOnly = /\baudio\b/i.test(rawText);
  const result = extractYouTubeUrl(rawText);
  if (!result.ok) {
    const msg = {
      no_url: '🤷 Не вижу здесь ссылки на YouTube.',
      bad_domain: '🤷 Это не похоже на ссылку YouTube.',
      too_long: '📏 Слишком длинная ссылка.',
      playlist: '📃 Это плейлист. Я качаю по одному видео: открой нужное и пришли ссылку на него.',
      channel: '👤 Это не видео, а канал или другая страница YouTube. Пришли ссылку на само видео.',
      bad_id: '🔗 Ссылка неполная или с ошибкой. Скопируй её ещё раз.',
    }[result.reason];
    await ctx.reply(msg);
    return;
  }

  if (!(await hasEnoughDisk())) {
    await ctx.reply('💾 На сервере бота закончилось место, загрузки на паузе. Автор уже знает, попробуй позже.');
    await alertAdmin('Мало места на диске (youtube-downloader).');
    return;
  }

  const position = queuePosition();
  const status = await ctx.reply(position > 0 ? `⏳ В очереди (${position + 1})…` : '⏳ Скачиваю…');

  let job;
  try {
    await withTimeout((async () => {
    job = await enqueueDownload(() => downloadYouTube(result.url, { audioOnly }));

    await ctx.api.editMessageText(status.chat.id, status.message_id, '📤 Отправляю…').catch(() => {});

    if (job.type === 'audio') {
      await ctx.replyWithAudio(new InputFile(job.filePath), { title: job.title, caption: job.title });
    } else if (!/\.mp4$/i.test(job.filePath)) {
      await ctx.replyWithDocument(new InputFile(job.filePath), { caption: job.title });
    } else {
      const caption = [job.title, job.meta.duration ? `⏱ ${fmtDuration(job.meta.duration)}` : null]
        .filter(Boolean)
        .join('\n');
      await ctx.replyWithVideo(new InputFile(job.filePath), {
        caption,
        width: job.meta.width,
        height: job.meta.height,
        duration: job.meta.duration,
        supports_streaming: true,
      });
    }
    })(), JOB_TIMEOUT_MS);
    stats.ok++;
    logUsage({ userId: ctx.from.id, username: ctx.from.username, ok: true, audio: audioOnly });
    await ctx.api.deleteMessage(status.chat.id, status.message_id).catch(() => {});
  } catch (e) {
    stats.fail++;
    logUsage({ userId: ctx.from.id, username: ctx.from.username, ok: false, audio: audioOnly });
    let userMessage = e.userMessage;
    if (!(e instanceof UserFacingError)) {
      console.error('[bot] Непредвиденная ошибка:', e);
      await alertAdmin(`${job ? 'Telegram не принял файл' : 'Сбой бота'}: ${e.message?.slice(0, 300)}\n${result.url}`);
      userMessage = job
        ? '📤 Видео скачано, но Telegram не принял файл. Автор уже знает, попробуй ещё раз позже.'
        : '🔧 Сбой в самом боте, с видео всё в порядке. Автор уже знает, попробуй позже.';
    } else if (e.alertAdmin) {
      await alertAdmin(`Проблема загрузки: ${userMessage}\n${result.url}`);
    }
    await ctx.api.editMessageText(status.chat.id, status.message_id, userMessage).catch(() => ctx.reply(userMessage).catch(() => {}));
  } finally {
    if (job?.jobDir) await cleanupJob(job.jobDir); // файл всегда удаляем сразу после отправки
  }
}

bot.catch((err) => {
  console.error('[bot] Ошибка обработчика:', err.error);
});
