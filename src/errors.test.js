import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmGone, mapYtDlpError } from './errors.js';
import { extractYouTubeUrl } from './urls.js';

const msg = (s) => mapYtDlpError(s).userMessage;

// Первые шесть строк — живые ответы YouTube серверу 18.12.2026.
for (const [said, expect] of [
  ['ERROR: [youtube] HtVdAasjOgU: Sign in to confirm your age. Use --cookies-from-browser', /18\+/],
  ['ERROR: [youtube] yZIXLfi8CZQ: Private video', /приватн/],
  ['ERROR: [youtube] aaaaaaaaaaa: This video is unavailable', /нет: оно удалено/],
  ['ERROR: [youtube] jfKfPfyJRdk: This live stream recording is not available.', /Эфир закончился/],
  ['[download] File is larger than max-filesize (10014354 bytes > 1048576 bytes). Aborting.', /слишком большое/],
  ['ERROR: [youtube:truncated_id] abc: Incomplete YouTube ID abc. URL looks truncated.', /неполная/],
  ['ERROR: Sign in to confirm you’re not a bot. Use --cookies', /не пускает сервер/],
  ["ERROR: Video unavailable. This content isn't available, try again later.", /не пускает сервер/],
  ['ERROR: The uploader has not made this video available in your country', /страны/],
  ['ERROR: Join this channel to get access to members-only content', /спонсоров/],
  ['ERROR: Premieres in 3 hours', /ещё не вышло/],
  ['[download] lofi does not pass filter (!is_live), skipping ..', /прямой эфир/],
  ['ERROR: Video unavailable. This video has been removed by the uploader', /удалено с YouTube/],
  ['ERROR: unable to download video data: HTTP Error 403: Forbidden', /дважды отказал/],
  ['ERROR: [youtube] x: Requested format is not available', /слишком большое/],
  ['что-то новое', /причину YouTube не назвал/],
]) test(`причина: ${said.slice(0, 70)}`, () => assert.match(msg(said), expect));

test('«видео нет» перепроверяем: YouTube его знает → дело в сервере', async () => {
  const e = mapYtDlpError('This video is unavailable');
  assert.match((await confirmGone(e, 'u', async () => ({ status: 200 }))).userMessage, /серверу бота его не отдают/);
  assert.equal(await confirmGone(e, 'u', async () => ({ status: 404 })), e);
  assert.equal(await confirmGone(e, 'u', async () => { throw new Error('net'); }), e);
});

test('ссылки: одно видео проходит, канал и плейлист — нет', () => {
  const V = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  for (const s of [V, V + '&list=PL1&t=5', 'youtu.be/dQw4w9WgXcQ?si=x', 'смотри https://youtube.com/shorts/dQw4w9WgXcQ?feature=share audio',
    'https://m.youtube.com/live/dQw4w9WgXcQ', 'https://music.youtube.com/watch?v=dQw4w9WgXcQ']) {
    assert.deepEqual(extractYouTubeUrl(s), { ok: true, url: V }, s);
  }
  for (const [s, reason] of [['https://www.youtube.com/@YouTube', 'channel'], ['https://youtube.com/', 'channel'],
    ['https://www.youtube.com/playlist?list=PL1', 'playlist'], ['https://youtube.com/watch?v=abc', 'bad_id'],
    ['https://vimeo.com/1', 'bad_domain'], ['https://notyoutube.com/watch?v=dQw4w9WgXcQ', 'bad_domain'], ['привет', 'no_url']]) {
    assert.equal(extractYouTubeUrl(s).reason, reason, s);
  }
});
