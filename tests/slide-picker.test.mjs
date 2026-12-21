import assert from 'node:assert/strict';
import test from 'node:test';
import { FakeDocument, setGlobals } from './fakes.mjs';
import { createActivityPicker } from '../src/clients/www.openstreetmap.org/slide/index.js';

const ride = { stravaSwatch: 'purple', id: 'strava-heatmap-ride', name: () => 'Strava Heatmap All Cycle Sports' };
const run = { stravaSwatch: 'blue', id: 'strava-heatmap-sport_Run', name: () => 'Strava Heatmap Run' };

function setup(t, blocked = false) {
  const document = new FakeDocument();
  const storage = new Map();
  const localStorage = {
    getItem(key) {
      if (blocked) throw new Error('storage blocked');
      return storage.get(key);
    },
    setItem(key, value) {
      if (blocked) throw new Error('storage blocked');
      storage.set(key, value);
    },
  };
  setGlobals(t, { document, localStorage });
  return document.body.appendChild(document.createElement('div'));
}

test('the picker stays in place for zero, one and multiple layers and follows toolbar rebuilds', (t) => {
  const modes = setup(t);
  const picker = createActivityPicker();
  picker.update(modes, []);
  const select = document.querySelector('select');
  const control = select.parentElement.parentElement;
  assert.equal(control.querySelector('label').textContent, 'Follow Heatmap');
  assert.equal(control.style.visibility, 'hidden');
  assert.equal(modes.nextElementSibling, control);
  assert.equal(select.disabled, true);
  picker.update(modes, [run]);
  assert.equal(select.value, run.id);
  assert.equal(control.style.visibility, 'visible');
  assert.equal(select.disabled, true);
  picker.update(modes, [run], undefined, [ride, run]);
  assert.equal(select.disabled, false);
  assert.equal(select.value, run.id);
  assert.equal(select.children[0].textContent, 'All Cycle Sports');
  assert.equal(select.children[0].disabled, true);
  assert.equal(select.children[1].disabled, false);
  assert.match(select.parentElement.title, /Press B and select additional activities under Overlays/);
  picker.update(modes, [ride, run]);
  assert.equal(select.disabled, false);
  assert.deepEqual(select.children.map((option) => option.textContent), ['All Cycle Sports', 'Run']);
  assert.equal(select.value, ride.id);
  assert.equal(modes.querySelector('select'), null);
  assert.equal(modes.nextElementSibling, control);
  assert.match(select.parentElement.title, /Slide .*Shift \+ S.*Heatmap .*4.*Shift \+ A/);
  assert.equal(document.querySelector('.strava-heatmap-swatch').style.backgroundImage, 'purple');
  const group = document.body.appendChild(document.createElement('div'));
  picker.update(group.appendChild(document.createElement('div')), [ride, run]);
  assert.equal(group.querySelector('select'), select);
  picker.update(modes, []);
  assert.equal(document.querySelector('select'), select);
  assert.equal(control.style.visibility, 'hidden');
  assert.equal(modes.nextElementSibling, control);
  assert.equal(picker.selected([]), undefined);
});

test('the selected activity survives reloads and falls back while disabled', async (t) => {
  const modes = setup(t);
  const picker = createActivityPicker();
  picker.update(modes, [ride, run]);
  const select = document.querySelector('select');
  select.value = run.id;
  await select.dispatch('keydown', { key: 'ArrowDown', stopPropagation() {} });
  await select.dispatch('change');
  assert.equal(picker.selected([ride, run]), run);
  assert.equal(document.querySelector('.strava-heatmap-swatch').style.backgroundImage, 'blue');
  const hint = 'Zoom in and make sure OSM data is visible.';
  picker.update(modes, [ride, run], undefined, [ride, run], hint);
  const control = document.querySelector('.strava-activity-control');
  assert.equal(select.disabled, true);
  assert.equal(control.classList.contains('disabled'), true);
  assert.equal(control.title.endsWith(hint), true);
  assert.equal(select.value, run.id);
  picker.update(modes, [ride, run]);
  assert.equal(select.disabled, false);
  assert.equal(control.classList.contains('disabled'), false);
  assert.equal(control.title.includes(hint), false);
  assert.equal(select.value, run.id);
  const restored = createActivityPicker();
  assert.equal(restored.selected([ride]), ride);
  const refreshed = { ...run };
  assert.equal(restored.selected([ride, refreshed]), refreshed);
});

test('drawing keeps its source fixed and blocked storage still allows selection', async (t) => {
  const modes = setup(t, true);
  const picker = createActivityPicker();
  picker.update(modes, [ride, run], run);
  const select = document.querySelector('select');
  assert.equal(select.disabled, true);
  assert.equal(select.value, run.id);
  picker.update(modes, [ride, run]);
  assert.equal(select.disabled, false);
  select.blur = () => {};
  select.value = run.id;
  await select.dispatch('change');
  assert.equal(picker.selected([ride, run]), run);
});

test('iD restarting after a palette change restores the complete picker and its selection', async (t) => {
  const modes = setup(t);
  const picker = createActivityPicker();
  picker.update(modes, [ride, run]);
  const select = document.querySelector('select');
  select.blur = () => {};
  select.value = run.id;
  await select.dispatch('change');

  // ui.restart() calls selectAll('*').remove(), detaching even the options.
  for (const element of document.body.descendants) element.remove();
  const rebuilt = document.body.appendChild(document.createElement('div'));
  const recolored = { ...run, stravaSwatch: 'orange' };
  picker.update(rebuilt, [ride, recolored]);
  assert.equal(document.querySelector('label').textContent, 'Follow Heatmap');
  assert.equal(document.querySelector('.strava-heatmap-swatch').style.backgroundImage, 'orange');
  const restored = document.querySelector('select');
  assert.equal(restored.children.length, 2);
  assert.equal(restored.value, run.id);
  restored.value = ride.id;
  await restored.dispatch('change');
  assert.equal(picker.selected([ride, recolored]), ride);
});
