import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { run as go } from '../dist/demo/tgcloud/lib/tgcloud-bindings/go.js';
import { run as php } from '../dist/demo/tgcloud/lib/tgcloud-bindings/php.js';
import { createHost } from '../dist/demo/tgcloud/lib/tgcloud-bindings/host.js';
import { assertDemoActions } from '../scripts/demo-cases.mjs';
import { previewSDK } from '../scripts/preview-host.mjs';
import { openPreview } from '../scripts/preview-sqlite.mjs';
import cases from './fixtures/cloud-cases.json' with { type: 'json' };
import fixtures from './fixtures/portable.json' with { type: 'json' };

const database = openPreview(':memory:');
after(() => database.close());

for (const example of cases) {
  test(example.name, async () => {
    const event = JSON.stringify(example.input);
    const results = {};
    for (const [language, run] of Object.entries({ go, php })) {
      const call = createHost(previewSDK(fixtures, database.db));
      results[language] = JSON.parse(await run(event, call));
      assertDemoActions(language, example, results[language]);
    }
    assert.deepEqual(results.go, results.php);
  });
}
