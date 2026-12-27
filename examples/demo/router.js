import { api } from 'sdk';
import { run as runGo } from './go.js';
import { run as runPhp } from './php.js';
import { dispatch } from './dispatch.js';
import { botUsername } from './config.js';

const runtimes = {
  go: { run: runGo, label: 'Go' },
  php: { run: runPhp, label: 'PHP' },
};

function demoRun(language) {
  const { run, label } = runtimes[language];
  return async (input, call) => {
    const actions = JSON.parse(await run(JSON.stringify({ ...JSON.parse(input), botUsername }), call));
    const result = [];
    for (const action of actions) {
      const keyboard = action.params.reply_markup?.inline_keyboard;
      if (keyboard) {
        for (const row of keyboard) {
          for (const button of row) {
            if (typeof button.callback_data === 'string') {
              button.callback_data = language + ':' + button.callback_data;
            }
          }
        }
      }
      if (action.method === 'sendMessage') {
        // Telegram caps sendMessage at 4096 characters. Keep room for the label.
        const characters = Array.from(action.params.text);
        for (let start = 0; start < characters.length; start += 4000) {
          result.push({
            ...action,
            params: { ...action.params, text: label + ' · ' + characters.slice(start, start + 4000).join('') },
          });
        }
      } else {
        result.push(action);
      }
    }
    return JSON.stringify(result);
  };
}

export async function message(payload, ctx) {
  if (typeof payload.text !== 'string' || !payload.chat?.id) return;
  const mention = /^\/[a-zA-Z0-9_]+@([a-zA-Z0-9_]+)/.exec(payload.text);
  if (mention && mention[1].toLowerCase() !== botUsername.toLowerCase()) return;
  if (/^\/start(?:@[a-zA-Z0-9_]+)?(?:\s|$)/.test(payload.text)) {
    await api.sendMessage({
      chat_id: payload.chat.id,
      text: 'Go и PHP в Telegram Serverless\n\n/go Привет — ответ из Go\n/php Привет — ответ из PHP\n/go /db hello — запрос SQLite\n/go /sql hello — запрос через database/sql\n/go /note чай — сохранить заметку\n/php /note — прочитать ту же заметку\n/php /http — запрос к сайту Telegram\n/go /help — команды Go-бота\n/php /help — команды PHP-бота\n\nОбычные команды и текст обрабатывает Go.',
    });
    return;
  }
  const command = /^\/(go|php)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(payload.text);
  const language = command?.[1] ?? 'go';
  const text = command ? command[2] || '/help' : payload.text;
  await dispatch(demoRun(language), 'message', { ...payload, text }, ctx);
}

export async function callbackQuery(payload, ctx) {
  const language = payload.data?.startsWith('php:') ? 'php' : 'go';
  const data = payload.data?.replace(/^(go|php):/, '');
  await dispatch(demoRun(language), 'callback_query', { ...payload, data }, ctx);
}
