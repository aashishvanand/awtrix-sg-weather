import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { VARIANTS, loadWorkflow, runNode, config } from './helpers.mjs';

for (const v of VARIANTS) {
  describe(`Validate Config [${v.file}]`, () => {
    const wf = loadWorkflow(v.file);
    const run = (cfg) => runNode(wf, 'Validate Config', { input: [cfg] });

    test('passes a good config through', async () => {
      const [{ json }] = await run(config());
      assert.deepEqual(json, config());
      await run(config({ CLOCK2_IP: '' }));
      await run(config({ CLOCK2_IP: 'YOUR_CLOCK2_IP', CLOCK_IP: 'clock.lan:8080' }));
    });

    test('rejects placeholders and malformed values in one message', async () => {
      await assert.rejects(run(config({ HOME_LAT: 'YOUR_HOME_LAT', CLOCK_IP: '300.1.1.1' })),
        /^Error: Config \(edit per location\): HOME_LAT must be .*; CLOCK_IP must be/);
    });

    test('a clock login needs both halves, and is never echoed', async () => {
      await run(config({ CLOCK_USER: 'admin', CLOCK_PASS: 's3cret', CLOCK2_USER: '', CLOCK2_PASS: '' }));
      await assert.rejects(run(config({ CLOCK_PASS: 's3cret' })),
        (e) => /CLOCK_USER and CLOCK_PASS must both be set/.test(e.message) && !e.message.includes('s3cret'));
      await assert.rejects(run(config({ CLOCK2_USER: 'admin' })), /CLOCK2_USER and CLOCK2_PASS must both be set/);
      await assert.rejects(run(config({ CLOCK_USER: 'a:b', CLOCK_PASS: 'x' })), /must not contain a colon/);
    });

    test('refuses an API key left in Config', async () => {
      await assert.rejects(run(config({ DATA_GOV_SG_API_KEY: 'v2:abc' })), /DATA_GOV_SG_API_KEY must not be in Config/);
      await run(config({ DATA_GOV_SG_API_KEY: 'YOUR_DATA_GOV_SG_API_KEY' }));
    });
  });
}
