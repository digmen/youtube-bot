// Разбор YouTube-ссылок. Дальше идёт только ссылка на ОДНО видео: по ссылке на канал или
// плейлист yt-dlp качал бы все ролики подряд, пока не выйдет время.

const MAX_URL_LENGTH = 500;
const URL_REGEX = /(?:https?:\/\/|(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\/)[^\s]+/i;
const ID = /^[\w-]{11}$/;

/**
 * @param {string} text
 * @returns {{ ok: true, url: string } | { ok: false, reason: 'no_url'|'bad_domain'|'too_long'|'playlist'|'channel'|'bad_id' }}
 */
export function extractYouTubeUrl(text) {
  const fail = (reason) => ({ ok: false, reason });
  const match = typeof text === 'string' && text.match(URL_REGEX);
  if (!match) return fail('no_url');

  let raw = match[0].replace(/[)\]}>,.'"]+$/, '');
  if (raw.length > MAX_URL_LENGTH) return fail('too_long');
  if (!/^https?:/i.test(raw)) raw = 'https://' + raw;

  let u;
  try {
    u = new URL(raw);
  } catch {
    return fail('no_url');
  }

  const host = u.hostname.toLowerCase();
  const short = host === 'youtu.be' || host === 'www.youtu.be';
  if (!short && host !== 'youtube.com' && !host.endsWith('.youtube.com')) return fail('bad_domain');

  const [first = '', second = ''] = u.pathname.split('/').filter(Boolean);
  if (first === 'clip' && second) return { ok: true, url: u.toString() };

  let id = null;
  if (short) id = first;
  else if (first === 'watch') id = u.searchParams.get('v') ?? '';
  else if (['shorts', 'live', 'embed', 'v'].includes(first)) id = second;

  if (id) return ID.test(id) ? { ok: true, url: `https://www.youtube.com/watch?v=${id}` } : fail('bad_id');
  if (first === 'playlist' || u.searchParams.has('list')) return fail('playlist');
  if (id === '') return fail('bad_id');
  return fail('channel');
}
