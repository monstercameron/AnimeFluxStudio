import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getPropDef, PROP_LIBRARY } from '../../src/core/props';
import { buildPropPrimitives } from '../../src/renderer/PropBuilder';

test('bokken and bo_staff props are registered with dojo-accurate prompt phrases while staff stays intact', () => {
  const bokken = getPropDef('bokken');
  assert.equal(bokken.id, 'bokken');
  assert.equal(bokken.name, 'Bokken (Wooden Sword)');
  assert.equal(bokken.category, 'Samurai');
  assert.equal(bokken.promptPhrase, 'wielding wooden bokken sparring sword');
  assert.equal(bokken.hasSmear, true);

  const boStaff = getPropDef('bo_staff');
  assert.equal(boStaff.id, 'bo_staff');
  assert.equal(boStaff.name, 'Wooden Bo Staff');
  assert.equal(boStaff.category, 'Samurai');
  assert.equal(boStaff.promptPhrase, 'wielding traditional wooden bo staff');
  assert.equal(boStaff.hasSmear, true);

  const crystalStaff = getPropDef('staff');
  assert.equal(crystalStaff.id, 'staff');
  assert.equal(crystalStaff.promptPhrase, 'wielding glowing crystal staff');
});

test('every prop in PROP_LIBRARY builds 3D primitives cleanly, and bokken/bo_staff use wood color overrides', () => {
  for (const prop of PROP_LIBRARY) {
    const prims = buildPropPrimitives(prop.id);
    if (prop.id === 'none') {
      assert.equal(prims.length, 0);
    } else {
      assert.ok(prims.length > 0, `expected primitives for ${prop.id}`);
    }
  }

  const bokkenPrims = buildPropPrimitives('bokken');
  assert.ok(bokkenPrims.every((p) => typeof p.colorOverride === 'string' && p.colorOverride.startsWith('#')));

  const boStaffPrims = buildPropPrimitives('bo_staff');
  assert.ok(boStaffPrims.every((p) => typeof p.colorOverride === 'string' && p.colorOverride.startsWith('#')));
});
