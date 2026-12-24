// Safety rules of the Slide edit (src/clients/www.openstreetmap.org/slide/action.js),
// on a minimal in-memory stand-in for iD's graph. Run with `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyImagery } from '../src/clients/www.openstreetmap.org/imagery.js';
import { setupSlide } from '../src/clients/www.openstreetmap.org/slide/index.js';
import { loadSlideTiles } from '../src/clients/www.openstreetmap.org/slide/tiles.js';
import {
  cleanSlideResult,
  createSlideAction,
  fixedIndices,
  restoreSourceNodes,
  sharpSlideBends,
  slideConstraints,
  getSlideSelection,
  isStructure,
  movableFixedIndices,
} from '../src/clients/www.openstreetmap.org/slide/action.js';

import { Node, Way, Graph } from './slide-graph.mjs';
import { FakeDocument } from './fakes.mjs';

// Metres east/north of (0, 0) as [lon, lat].
const at = (east, north) => [east / 111319.49, north / 110574];
let nextId = 0;
const factory = ({ loc }) => new Node(`new${++nextId}`, loc);

// A 110 m line a–b–c whose end `a` is a junction with another 110 m way o
// (a path, unless `otherTags` say otherwise).
function junctionCase(junctionTags = {}, otherTags = { highway: 'path' }) {
  const nodes = {
    a: new Node('a', at(0, 0), junctionTags),
    b: new Node('b', at(55, 33)),
    c: new Node('c', at(110, 33)),
    o1: new Node('o1', at(0, -55)),
    o2: new Node('o2', at(0, 55)),
  };
  const way = new Way('w', ['a', 'b', 'c']);
  const graph = new Graph({ ...nodes, w: way, o: new Way('o', ['o1', 'a', 'o2'], otherTags) });
  return {
    graph,
    selection: { way, start: 0, end: 2, nodes: [nodes.a, nodes.b, nodes.c] },
  };
}

for (const period of ['global', 'weekly', 'personal']) {
  test(`iD Slide enables ${period} imagery and requests tiles at its native zoom`, async (t) => {
    const zoom = period === 'personal' ? 14 : 15;
    const id = `strava-heatmap-run${period === 'global' ? '' : `-${period}`}`;
    const document = new FakeDocument();
    document.body.append(document.build(['svg', { id: 'iD-operation-slide' }]));
    const globals = {
      iD: {
        uiCmd: (shortcut) => shortcut,
        rendererBackgroundSource: ({ id, name, template }) => ({
          id, name: () => name, offset: () => [0, 0],
          url: ([x, y, z]) => template.replace('{x}', x).replace('{y}', y).replace('{z}', z),
        }),
      },
      document,
      location: new URL(`https://www.openstreetmap.org/edit?editor=id#overlays=${id}`),
      localStorage: { getItem: () => null },
    };
    globals.window = { iD: globals.iD };
    for (const [name, value] of Object.entries(globals)) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, name);
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, name, previous);
        else delete globalThis[name];
      });
    }
    const imagery = { backgrounds: [] };
    let active = [];
    const background = {
      ensureLoaded: async () => imagery,
      overlayLayerSources: () => active.slice(),
      toggleOverlayLayer(source) {
        active = active.includes(source) ? active.filter((entry) => entry !== source) : [...active, source];
      },
      findSource: (id) => imagery.backgrounds.find((source) => source.id === id),
      init: async () => {},
    };
    const { graph } = junctionCase();
    const mode = { id: 'select', selectedIDs: () => ['w'], operations: () => [] };
    const keys = { on() { return this; }, off() { return this; } };
    const context = {
      background: () => background,
      history: () => ({ hasRestorableChanges: () => true }),
      graph: () => graph, mode: () => mode, keybinding: () => keys,
      container: () => ({ node: () => document.body }),
      map: () => ({ on() {} }),
      editable: () => true, inIntro: () => false, on() {},
    };
    await applyImagery(context, [{ activity: 'run', color: 'blue', period }], true, '0', '12345');
    assert.equal(active.length, 1);
    const source = active[0];
    assert.equal(source.maxZoom, zoom);
    await setupSlide(context, () => true);
    const operation = mode.operations().find((operation) => operation.id === 'slide');
    assert.ok(operation);
    assert.equal(operation.disabled(), false);
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      requests.push(new URL(url));
      return new Response(null, { status: 404 });
    });
    await assert.rejects(loadSlideTiles([[-105, 40], [-105.001, 40]], source,
      new AbortController().signal), { code: 'SLIDE_NO_SIGNAL' });
    assert.ok(requests.length > 0);
    const requestedZooms = requests.map((url) =>
      Number(url.pathname.match(/\/(\d+)\/\d+\/\d+(?:@2x\.png|\.png)?$/)[1]));
    assert.equal(requestedZooms[0], zoom);
    assert.ok(requestedZooms.every((value) => value === zoom || value === zoom - 1));
    if (period === 'personal') {
      assert.ok(requests.every((url) => url.hostname === 'personal-heatmaps-external.strava.com'));
    }
  });
}

test('fixed vertices: tagged, relation members, junctions, partial-range boundaries', () => {
  const { graph, selection } = junctionCase();
  assert.deepEqual(fixedIndices(graph, selection), [0]); // untagged junction

  const tagged = junctionCase({ ford: 'yes' });
  assert.deepEqual(fixedIndices(tagged.graph, tagged.selection), [0]);

  const member = new Graph(graph.entities, { b: [{ id: 'r' }] });
  assert.deepEqual(fixedIndices(member, selection), [0, 1]);

  const partial = { ...selection, start: 1, nodes: selection.nodes.slice(1) };
  assert.deepEqual(fixedIndices(graph, partial), [0]);
});

test('every junction stays fixed; free line ends are left to the caller', () => {
  const nodes = {
    a: new Node('a', at(0, 0)),
    b: new Node('b', at(100, 0)),
    c: new Node('c', at(200, 0)),
    e: new Node('e', at(300, 0)),
    d: new Node('d', at(400, 0)),
    f: new Node('f', at(200, 25)),
    g: new Node('g', at(100, 300)),
  };
  const road = new Way('road', ['a', 'b', 'c', 'e']);
  const graph = new Graph({
    ...nodes,
    road,
    bridge: new Way('bridge', ['e', 'd'], { bridge: 'yes' }),
    short: new Way('short', ['c', 'f']),
    long: new Way('long', ['b', 'g']),
  });
  const selection = {
    way: road,
    start: 0,
    end: 3,
    nodes: road.nodes.map((id) => nodes[id]),
  };
  assert.deepEqual(fixedIndices(graph, selection), [1, 2, 3]);
  assert.equal(isStructure(new Way('x', [], { tunnel: 'culvert' })), true);
  assert.equal(isStructure(new Way('x', [], { bridge: 'no' })), false);
});

test('moving a junction off a way through it, or a tagged node, is refused', () => {
  const result = [
    { loc: at(2, 3), nodeIndex: 0 },
    { loc: at(55, 30), nodeIndex: 1 },
    { loc: at(110, 33), nodeIndex: 2 },
  ];
  for (const { graph, selection } of [
    junctionCase(),
    junctionCase({ ford: 'yes' }),
    junctionCase({}, { waterway: 'stream' }),
  ]) {
    assert.throws(
      () => createSlideAction(graph, selection, result, factory),
      /protected node/
    );
  }
});

test('a junction slides along a road or path through it; one ending there follows it', () => {
  const along = [
    { loc: at(0, 10), nodeIndex: 0 }, // on the segment a–o2 of the path o
    { loc: at(55, 30), nodeIndex: 1 },
    { loc: at(110, 33), nodeIndex: 2 },
  ];
  const through = junctionCase();
  assert.deepEqual(movableFixedIndices(through.graph, through.selection), [0, 2]); // 2: free end
  const after = createSlideAction(through.graph, through.selection, along, factory)(through.graph);
  assert.deepEqual(after.entity('a').loc, at(0, 10));
  assert.deepEqual(after.entity('o').nodes, ['o1', 'a', 'o2']);

  // A path ending at the junction only shifts its last point.
  const ending = junctionCase();
  const graph = ending.graph.replace(new Way('o', ['o1', 'a'], { highway: 'path' }));
  const moved = [{ loc: at(3, 4), nodeIndex: 0 }, ...along.slice(1)];
  const edited = createSlideAction(graph, ending.selection, moved, factory)(graph);
  assert.deepEqual(edited.entity('a').loc, at(3, 4));
  assert.deepEqual(edited.entity('o').nodes, ['o1', 'a']);
});

test('tagged nodes, relation members, other features and closing nodes never move', () => {
  // The junction `a` (index 0) stays; the free end `c` may move.
  const { graph, selection } = junctionCase();
  const tagged = junctionCase({ ford: 'yes' });
  assert.deepEqual(movableFixedIndices(tagged.graph, tagged.selection), [2]);
  assert.deepEqual(movableFixedIndices(new Graph(graph.entities, { a: [{ id: 'r' }] }), selection), [2]);
  const stream = junctionCase({}, { waterway: 'stream' });
  assert.deepEqual(movableFixedIndices(stream.graph, stream.selection), [2]);
  // The first node of a partial selection belongs to the rest of the way too.
  const partial = { ...selection, start: 1, nodes: selection.nodes.slice(1) };
  assert.deepEqual(movableFixedIndices(graph, partial), [1]);
  const nodes = {
    p: new Node('p', at(0, 0)),
    q: new Node('q', at(100, 0)),
    r: new Node('r', at(50, 80)),
  };
  const loop = new Way('loop', ['p', 'q', 'r', 'p'], { highway: 'track' });
  const closed = new Graph({ ...nodes, loop });
  assert.deepEqual(movableFixedIndices(closed, getSlideSelection(closed, ['loop'])), []);
  assert.equal(slideConstraints(closed, getSlideSelection(closed, ['loop']), () => true).protectedCount, 1);
});

test('vertices closer than 1.5 m merge; Slide-created ones go first', () => {
  const { graph, selection } = junctionCase();
  const result = [
    { loc: at(0, 0), nodeIndex: 0 },
    { loc: at(30, 15), nodeIndex: null },
    { loc: at(55, 33), nodeIndex: 1 },
    { loc: at(56, 33), nodeIndex: null }, // 1 m from b
    { loc: at(110, 33), nodeIndex: 2 },
  ];
  const cleaned = cleanSlideResult(graph, selection, result);
  assert.deepEqual(
    cleaned.map((p) => p.nodeIndex),
    [0, null, 1, 2]
  );
});

test('dropped nodes move to Slide-created points before any is created', () => {
  const { graph, selection } = junctionCase();
  // b was dropped and three points were created: b takes the nearest one.
  const result = [
    { loc: at(0, 0), nodeIndex: 0 },
    { loc: at(20, 10), nodeIndex: null },
    { loc: at(50, 30), nodeIndex: null },
    { loc: at(80, 33), nodeIndex: null },
    { loc: at(110, 33), nodeIndex: 2 },
  ];
  const cleaned = cleanSlideResult(graph, selection, result);
  assert.deepEqual(
    cleaned.map((p) => p.nodeIndex),
    [0, null, 1, null, 2]
  );
  assert.deepEqual(cleanSlideResult(graph, selection, cleaned), cleaned);
  const after = createSlideAction(graph, selection, result, factory)(graph);
  assert.deepEqual(after.entity('b').loc, at(50, 30));
});

test('a vertex turning back by more than 150 degrees is removed', () => {
  const { graph, selection } = junctionCase();
  const result = [
    { loc: at(0, 0), nodeIndex: 0 },
    { loc: at(30, 20), nodeIndex: null },
    { loc: at(40, -60), nodeIndex: null }, // spike
    { loc: at(50, 25), nodeIndex: null },
    { loc: at(55, 33), nodeIndex: 1 },
    { loc: at(110, 33), nodeIndex: 2 },
  ];
  const cleaned = cleanSlideResult(graph, selection, result);
  assert.ok(!cleaned.some((p) => p.loc[1] < 0));
});

test('running along the other way into a junction is trimmed', () => {
  const result = [
    { loc: at(0, 0), nodeIndex: 0 },
    { loc: at(5, 11), nodeIndex: null }, // within 8 m of the other way
    { loc: at(7, 20), nodeIndex: null },
    { loc: at(16, 27), nodeIndex: null },
    { loc: at(55, 33), nodeIndex: 1 },
    { loc: at(110, 33), nodeIndex: 2 },
  ];
  const { graph, selection } = junctionCase();
  const kept = cleanSlideResult(graph, selection, result);
  assert.equal(kept.length, 4);
  assert.deepEqual(kept[0].loc, at(0, 0)); // the junction stays
  assert.deepEqual([...cleanSlideResult(graph, selection, kept)], [...kept]); // idempotent
});

test('a firebreak or other non-road way at a junction is not trimmed along', () => {
  // A firebreak sharing nodes with a path runs right along it: it has no heat
  // of its own, so the slid line next to it is the path's own trail.
  const result = [
    { loc: at(0, 0), nodeIndex: 0 },
    { loc: at(5, 11), nodeIndex: null },
    { loc: at(7, 20), nodeIndex: null },
    { loc: at(16, 27), nodeIndex: null },
    { loc: at(55, 33), nodeIndex: 1 },
    { loc: at(110, 33), nodeIndex: 2 },
  ];
  const { graph, selection } = junctionCase({}, { man_made: 'cutline' });
  const kept = cleanSlideResult(graph, selection, result);
  assert.equal(kept.length, result.length);
  assert.equal(kept.alongOther, 0);
});

test('a line slid along the way it joins is left as drawn, not trimmed', () => {
  // Example 4 of #43: a path joined to a track at both ends, slid onto the
  // track's heat 5 m beside it. Trimming would leave a straight line.
  const nodes = {
    a: new Node('a', at(0, 0)),
    b: new Node('b', at(-30, -100)),
    c: new Node('c', at(-30, -200)),
    d: new Node('d', at(0, -300)),
    t1: new Node('t1', at(0, 50)),
    t2: new Node('t2', at(0, -350)),
  };
  const path = new Way('path', ['a', 'b', 'c', 'd']);
  const graph = new Graph({
    ...nodes,
    path,
    track: new Way('track', ['t1', 'a', 'd', 't2'], { highway: 'track' }),
  });
  const selection = getSlideSelection(graph, ['path']);
  const result = [{ loc: at(0, 0), nodeIndex: 0 }];
  for (let north = -20; north > -300; north -= 20) {
    const nodeIndex = north === -100 ? 1 : north === -200 ? 2 : null;
    result.push({ loc: at(-5, north), nodeIndex });
  }
  result.push({ loc: at(0, -300), nodeIndex: 3 });
  const cleaned = cleanSlideResult(graph, selection, result);
  assert.equal(cleaned.alongOther, 1);
  assert.deepEqual(
    cleaned.map((p) => p.loc),
    selection.nodes.map((node) => node.loc)
  );
  const after = createSlideAction(graph, selection, result, factory)(graph);
  assert.deepEqual(after.entity('path').nodes, ['a', 'b', 'c', 'd']);
  assert.ok(after.hasEntity('b') && after.hasEntity('c'));
});

test('junctions and endpoints are never deleted; untagged duplicates are', () => {
  const { graph, selection } = junctionCase();
  const result = [
    { loc: at(0, 0), nodeIndex: 0 },
    { loc: at(109, 33), nodeIndex: 1 }, // b slid onto c: duplicate
    { loc: at(110, 33), nodeIndex: 2 },
  ];
  const after = createSlideAction(graph, selection, result, factory)(graph);
  assert.deepEqual(after.entity('w').nodes, ['a', 'c']);
  assert.equal(after.hasEntity('b'), undefined);
  assert.ok(after.hasEntity('a') && after.hasEntity('c'));
});

test('tagged nodes and relation members are never deleted, even as duplicates', () => {
  // A Slide-created point 1 m from b: a near-duplicate pair, where cleanup
  // drops one. Tagged, or a relation member, b is the one that stays.
  const result = [
    { loc: at(0, 0), nodeIndex: 0 },
    { loc: at(54, 33), nodeIndex: null },
    { loc: at(55, 33), nodeIndex: 1 },
    { loc: at(110, 33), nodeIndex: 2 },
  ];
  const plain = junctionCase();
  const tagged = new Graph({ ...plain.graph.entities, b: new Node('b', at(55, 33), { barrier: 'gate' }) });
  const member = new Graph(plain.graph.entities, { b: [{ id: 'r' }] });
  for (const graph of [tagged, member]) {
    const selection = { ...plain.selection, nodes: ['a', 'b', 'c'].map((id) => graph.entity(id)) };
    const kept = cleanSlideResult(graph, selection, result);
    assert.ok(kept.some((p) => p.nodeIndex === 1), 'protected b dropped by cleanup');
    const after = createSlideAction(graph, selection, result, factory)(graph);
    assert.ok(after.hasEntity('b'));
    assert.deepEqual(after.entity('w').nodes, ['a', 'b', 'c']);
    // A result that leaves b out is refused outright.
    assert.throws(
      () => createSlideAction(graph, selection, [result[0], result[1], result[3]], factory),
      /Invalid Slide result/
    );
  }
});

test('closed lines can be slid; the closing node moves as one', () => {
  const nodes = {
    p: new Node('p', at(0, 0)),
    q: new Node('q', at(100, 0)),
    r: new Node('r', at(50, 80)),
  };
  const loop = new Way('loop', ['p', 'q', 'r', 'p'], { highway: 'track' });
  const graph = new Graph({ ...nodes, loop });
  const selection = getSlideSelection(graph, ['loop']);
  assert.ok(selection);
  assert.deepEqual(fixedIndices(graph, selection), []); // untagged closing node may move
  const result = [
    { loc: at(2, 1), nodeIndex: 0 },
    { loc: at(100, 3), nodeIndex: 1 },
    { loc: at(52, 80), nodeIndex: 2 },
    { loc: at(2, 1), nodeIndex: 3 },
  ];
  const after = createSlideAction(graph, selection, result, factory)(graph);
  assert.deepEqual(after.entity('loop').nodes, ['p', 'q', 'r', 'p']);
  assert.deepEqual(after.entity('p').loc, at(2, 1));

  const split = result.map((p, i) => (i === 3 ? { ...p, loc: at(0, 0) } : p));
  assert.throws(() => createSlideAction(graph, selection, split, factory), /closed line/);

  const area = new Way('area', ['p', 'q', 'r', 'p'], { area: 'yes' });
  assert.equal(getSlideSelection(new Graph({ ...nodes, area }), ['area']), null);
});

test('source-only shape points follow the fit and retain their IDs and tags', () => {
  const { graph, selection } = junctionCase();
  selection.nodes[1].tags = { source: 'Bing' };
  const { free, fixedIndices, movableIndices } = slideConstraints(graph, selection, () => true);
  assert.deepEqual([...free], [1]);
  assert.deepEqual(fixedIndices, [0, 2]);
  assert.deepEqual(movableIndices, [0, 2]);
  const fit = [
    { nodeIndex: 0, loc: at(0, 0) },
    { nodeIndex: null, loc: at(20, 0) },
    { nodeIndex: 2, loc: at(110, 0) },
  ];
  fit.skipped = 1;
  const restored = restoreSourceNodes(selection.nodes, fit, free);
  assert.equal(restored.skipped, 1);
  assert.deepEqual(restored.map((p) => p.nodeIndex), [0, null, 1, 2]);
  const after = createSlideAction(graph, selection, restored, factory)(graph);
  assert.deepEqual(after.entity('b').tags, { source: 'Bing' });
  assert.equal(after.entity('b').loc[1], 0);
  assert.ok(after.entity('w').nodes.includes('b'));
});

test('source does not override feature tags, hidden connections, relations or structures', () => {
  const { graph, selection } = junctionCase({ source: 'Bing' }, { highway: 'path', bridge: 'yes' });
  selection.nodes[1].tags = { source: 'Bing' };
  assert.deepEqual(slideConstraints(graph, selection, () => false).free.size, 0);
  const member = new Graph(graph.entities, { b: [{ id: 'r' }] });
  assert.deepEqual(movableFixedIndices(member, selection), [2]);
  selection.nodes[1].tags.barrier = 'gate';
  assert.deepEqual(movableFixedIndices(graph, selection), [2]);
});

test('warn only for newly sharp bends at retained anchors', () => {
  const nodes = [0, 10, 20].map((x) => ({ loc: at(x, 0) }));
  const result = nodes.map(({ loc }, nodeIndex) => ({ loc, nodeIndex }));
  result[1].loc = at(10, 25);
  assert.deepEqual(sharpSlideBends({ nodes }, result, [0, 1, 2]), [result[1].loc]);
  assert.deepEqual(sharpSlideBends({ nodes }, result, [0, 2]), []);
  assert.deepEqual(sharpSlideBends({ nodes: result }, result, [1]), []);
});

test('protected count excludes movable junctions and source-only points', () => {
  const { graph, selection } = junctionCase();
  selection.nodes[1].tags = { source: 'Bing' };
  assert.equal(slideConstraints(graph, selection, () => true).protectedCount, 0);
  selection.nodes[1].tags.barrier = 'gate';
  assert.equal(slideConstraints(graph, selection, () => true).protectedCount, 1);
  assert.equal(slideConstraints(graph, selection, (i) => i !== 0).protectedCount, 2);
});
