import assert from 'node:assert/strict';

export function assertDemoActions(language, example, actions) {
  const label = language + ' / ' + example.name;
  if (example.expected) {
    assert.deepEqual(actions, example.expected, label);
    return;
  }
  const help = actions.find(action => action.method === 'sendMessage');
  assert.ok(help, label);
  assert.match(help.params.text, /\/sum/, label);
  assert.equal(help.params.reply_markup.inline_keyboard[0][1].callback_data, 'id', label);
}
