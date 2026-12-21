import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, crc32 } from 'node:zlib';
import { setImmediate } from 'node:timers/promises';
import { FakeDocument, FakeElement, setGlobals } from './fakes.mjs';
import { Node, Way, Graph } from './slide-graph.mjs';
import { bindOverlaysShortcuts } from '../src/clients/www.openstreetmap.org/overlays.js';
import { setupSlide } from '../src/clients/www.openstreetmap.org/slide/index.js';
import { unproject } from '../src/clients/www.openstreetmap.org/slide/algorithm.js';
import { reslideAfterDrag } from '../src/clients/www.openstreetmap.org/slide/draw.js';

// A horizontal trail through the middle of a zoom 15 grayscale tile.
function trailTile() {
  function chunk(type, data) {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length);
    out.write(type, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
  }
  const rows = Buffer.alloc(513 * 512);
  for (let y = 250; y <= 262; y++)
    rows.fill(Math.round(255 * Math.exp(-((y - 256) ** 2) / 5)), y * 513 + 1, (y + 1) * 513);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from('00000200000002000800000000', 'hex')),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const loc = (x, y = 256) => unproject([2 ** 23 + x, 2 ** 23 + y]);
const select = (id) => ({ id: 'select', selectedIDs: () => [id] });

async function editor(t) {
  const document = new FakeDocument();
  document.body.append(document.build(['div', { className: 'top-toolbar' },
    ['svg', { id: 'iD-operation-slide' }],
    ['div', { className: 'toolbar-item old-modes' }, ['div', { className: 'joined' }]],
  ]));
  const keys = {}, events = {}, draw = {}, requests = [];
  const bindings = {
    off(key) { delete keys[key]; return this; },
    on(key, fn) { keys[key] = fn; return this; },
  };
  const behavior = () => ({ on(key, fn) { draw[key] = fn; return this; } });
  const tooltip = { placement() { return this; }, title() { return this; },
    keys() { return this; }, scrollContainer() {} };
  let next = 0;
  const iD = {
    uiCmd: key => key, uiTooltip: () => tooltip,
    behaviorAddWay: behavior, behaviorDraw: behavior,
    geoExtent: () => ({ padByMeters() {} }),
    osmNode: class extends Node { constructor({ loc }) { super('new' + ++next, loc); } },
    actionAddVertex: (id, vertex) => graph => {
      const way = graph.entity(id);
      return graph.replace(way.update({ nodes: [...way.nodes, vertex] }));
    },
  };
  const tile = trailTile();
  setGlobals(t, {
    document, iD, window: { iD }, Element: FakeElement, HTMLInputElement: class {},
    fetch: async url => { requests.push(url); return new Response(tile); },
  });
  t.mock.method(document, 'createElement', tag => {
    const element = new FakeElement(document, tag);
    if (tag === 'dialog') Object.assign(element, { showModal() {}, close() {} });
    return element;
  });
  const way = new Way('w', ['a', 'b', 'c']);
  const initial = new Graph({ w: way, a: new Node('a', loc(200)), b: new Node('b', loc(240, 259)),
    c: new Node('c', loc(280)), d: new Node('d', loc(320)) });
  const edits = [initial];
  const flash = { duration() { return this; }, iconName() { return this; },
    iconClass() { return this; }, label: () => () => {} };
  const sources = ['ride', 'run'].map(name => ({
    id: 'strava-heatmap-' + name, name: () => name,
    url: ([x, y, z]) => `https://content-a.strava.com/identified/globalheat/${name}/gray/${z}/${x}/${y}.png`,
  }));
  const state = { editable: true, login: true, sources, mode: select('w') };
  const listen = (key, handler) => { events[key] = handler; };
  const context = {
    on: listen, keybinding: () => bindings,
    container: () => ({ node: () => document.body, select: () => ({ call() {} }) }),
    ui: () => ({ flash, closeEditMenu() {} }),
    map: () => ({ on: listen, dblclickZoomEnable() {} }),
    surface: () => ({ on: listen, select: () => ({ empty: () => true }) }),
    background: () => ({ overlayLayerSources: () => state.sources }),
    editable: () => state.editable, inIntro: () => false,
    mode: () => state.mode,
    enter(mode) { state.mode = mode; events['enter.strava-slide'](); },
    install() {}, connection: () => null, validator: () => ({ validate() {} }),
    features: () => ({ hasHiddenConnections: () => false }),
    graph: () => edits.at(-1), hasEntity: id => edits.at(-1).hasEntity(id),
    history: () => ({ on: listen, intersects: () => [], undoAnnotation: () => 'Drag' }),
    perform(action) { edits.push(action(edits.at(-1))); },
    replace(action) { edits[edits.length - 1] = action(edits.at(-1)); },
    undo() { edits.pop(); },
  };
  bindOverlaysShortcuts(context);
  await setupSlide(context, () => state.login);
  const picker = document.querySelector('select');
  async function choose(source) {
    picker.value = source.id;
    await picker.dispatch('keydown', { key: 'ArrowDown', stopPropagation() {} });
    await picker.dispatch('change');
  }
  await choose(sources[1]);
  async function press(key) {
    await keys[key]({ shiftKey: key.startsWith('⇧'), preventDefault() {}, stopImmediatePropagation() {} });
    await setImmediate();
  }
  return { state, context, sources, picker, choose, press, requests, draw, edits,
    redraw: () => events['drawn.strava-heatmap-button']() };
}

test('Heatmap and Follow Heatmap update on redraw and explain unavailable actions', async t => {
  const { state, redraw, picker, sources, press } = await editor(t);
  const button = document.querySelector('.strava-draw-button');
  function disabled(reason) {
    redraw();
    assert.equal(button.getAttribute('aria-disabled'), 'true');
    assert.match(button.title, reason);
  }
  state.editable = false;
  disabled(/Zoom in.*OSM data/);
  assert.equal(picker.disabled, true);
  assert.equal(picker.getAttribute('aria-description'), button.title);
  await press('4');
  assert.equal(state.mode.id, 'select');
  state.editable = true;
  state.login = false;
  disabled(/Log into Strava/);
  state.login = true;
  state.sources = [];
  disabled(/Press B.*Overlays/);
  state.sources = sources;
  sources[1].offset = () => [1, 0];
  disabled(/Reset.*offset/);
  sources[1].offset = () => [0, 0];
  redraw();
  assert.equal(button.getAttribute('aria-disabled'), 'false');
  assert.equal(picker.disabled, false);
});

test('visibility shortcuts preserve the activity for Draw, Slide and Continue', { timeout: 5000 }, async t => {
  const { context, press, picker, sources, redraw, requests, edits, draw } = await editor(t);
  for (const [key, hidden] of [['⇧H', 'strava-hidden'], ['⇧Q', 'overlays-hidden']]) {
    await press(key);
    redraw();
    assert.ok(document.body.classList.contains(hidden));
    assert.equal(picker.disabled, false);
    assert.equal(picker.value, sources[1].id);
    await press(key);
  }
  await press('4');
  assert.equal(context.mode().heatmapSource, sources[1]);
  assert.equal(picker.disabled, true);
  context.enter(select('w'));
  const original = context.graph();
  await press('⇧S');
  assert.ok(requests.length && requests.every(url => url.includes('/run/')));
  assert.equal(edits.length, 2);
  assert.notDeepEqual(context.graph().entities, original.entities);
  context.undo();
  assert.equal(context.graph(), original);

  context.enter(select('c'));
  await press('⇧A');
  assert.equal(context.mode().heatmapSource, sources[1]);
  context.mode().enter();
  // Drawing queues clicks while tiles load. Wait for the actual history edit.
  const performed = new Promise(resolve => {
    const perform = context.perform;
    t.mock.method(context, 'perform', action => {
      perform(action);
      resolve();
    });
  });
  draw.clickNode(original.entity('d'));
  await performed;
  assert.equal(edits.length, 2);
  assert.equal(context.graph().entity('w').nodes.at(-1), 'd');
  draw.undo();
  assert.equal(context.graph(), original);
});

test('drag follows the original checked activity and shares the drag undo step', async t => {
  const { context, press, choose, sources, edits } = await editor(t);
  const original = context.graph();
  original.entity('w').isNew = () => true;
  context.enter(select('c'));
  await press('⇧A');
  context.enter(select('w'));
  await choose(sources[0]);
  context.perform(g => g.replace(g.entity('b').move(loc(240, 261))));
  const dragged = context.graph();
  const originalUrl = t.mock.method(sources[1], 'url');
  const otherUrl = t.mock.method(sources[0], 'url');
  const options = { notify: assert.fail, sources: [sources[0]] };
  await reslideAfterDrag(context, 'b', options);
  assert.equal(context.graph(), dragged);
  await reslideAfterDrag(context, 'b', { ...options, sources });
  assert.ok(originalUrl.mock.callCount() > 0);
  assert.equal(otherUrl.mock.callCount(), 0);
  assert.notEqual(context.graph(), dragged);
  assert.deepEqual(context.graph().entity('b').loc, loc(240, 261));
  assert.equal(edits.length, 2);
  context.undo();
  assert.equal(context.graph(), original);
});
