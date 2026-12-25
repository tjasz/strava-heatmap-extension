import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = (await readFile(new URL('../src/background/index.js', import.meta.url), 'utf8'))
  .replace(/^import[\s\S]*?;\s*$/gm, '')
  .replace(/main\(\);\s*$/, 'globalThis.started = main();');

test('background registers messages and login actions with or without context menus', async () => {
  for (const hasMenus of [false, true]) {
    const listeners = {};
    const calls = [];
    const event = (name) => ({ addListener: (listener) => { listeners[name] = listener; } });
    const browser = {
      action: { onClicked: event('action') },
      runtime: {
        onMessage: event('message'),
        onInstalled: event('installed'),
        onStartup: event('startup'),
      },
      storage: { local: { get: async () => ({}) } },
      ...(hasMenus && { contextMenus: { onClicked: event('menu') } }),
    };
    const context = {
      browser,
      console: { log() {}, warn() {} },
      onContextMenuClicked() {},
      requestLayerPresets: async () => 'run:orange',
      requestCredentials: async () => { calls.push('credentials'); return false; },
      resetCredentials() {}, expireCredentials() {}, redirectComplete() {}, openSettings() {},
      checkPermissions: async () => { calls.push('permissions'); },
      resetLayerPresets: async () => { calls.push('defaults'); },
      migrateLayerPresets: async () => { calls.push('migration'); },
      createContextMenu: async () => { calls.push('menus'); },
      showInstalledNotification: async () => {},
      openLogin: async (tabId) => { calls.push(['login', tabId]); },
    };
    vm.runInNewContext(source, context);
    await context.started;
    assert.equal(typeof listeners.message, 'function');
    assert.equal(typeof listeners.installed, 'function');
    assert.equal(typeof listeners.startup, 'function');
    assert.equal(typeof listeners.menu, hasMenus ? 'function' : 'undefined');
    assert.equal(await listeners.message({ type: 'requestLayerPresets' }), 'run:orange');
    await listeners.startup();
    assert.deepEqual(calls, ['permissions', 'defaults', 'migration', 'menus', 'credentials']);
    await listeners.action({ id: 7 });
    assert.deepEqual(calls.at(-1), ['login', 7]);
  }
});
