import {test} from 'node:test';
import assert from 'node:assert/strict';
import {limitedGainFilter,limiterLinear,nextMasteringGain,MASTERING_MAX_PASSES,MASTERING_PEAK_MARGIN_DB,MASTERING_TOLERANCE_LU} from '../../server/episodeMastering';

const target=-16;
const input=(lufs:number|null)=>({gainDb:0,measuredLufs:lufs});

test('the first render applies the gain that reaches target, with the limiter always in the chain', () => {
  // Production case: input measured -19.24 LUFS, +0.67 dBTP.
  assert.deepEqual(nextMasteringGain({targetLufs:target,points:[input(-19.24)]}),{done:false,gainDb:3.24});
  // Production case with the short sound effect: input -19.25 LUFS.
  assert.deepEqual(nextMasteringGain({targetLufs:target,points:[input(-19.25)]}),{done:false,gainDb:3.25});
  // Input already on target still needs one render, so the peak limiter runs.
  assert.deepEqual(nextMasteringGain({targetLufs:target,points:[input(-16.1)]}),{done:false,gainDb:0.1});
});

test('a measured result within the tolerance of target is accepted', () => {
  assert.equal(MASTERING_TOLERANCE_LU,0.3);
  assert.deepEqual(nextMasteringGain({targetLufs:target,points:[input(-19.24),{gainDb:3.24,measuredLufs:-16.2}]}),{done:true,gainDb:3.24});
});

test('the production -16.4 LUFS result is no longer accepted and gets a corrective step', () => {
  assert.deepEqual(nextMasteringGain({targetLufs:target,points:[input(-19.24),{gainDb:3.24,measuredLufs:-16.4}]}),{done:false,gainDb:3.64});
});

test('a result 1 to 2 LU under target gets a corrective step of the measured difference', () => {
  // Production case with the sound effect: 3.25 dB gave -17.9 LUFS, which is 1.9 LU under.
  assert.deepEqual(nextMasteringGain({targetLufs:target,points:[input(-19.25),{gainDb:3.25,measuredLufs:-17.9}]}),{done:false,gainDb:5.15});
  // The other production reading, -17.1 LUFS, is 1.1 LU under.
  assert.deepEqual(nextMasteringGain({targetLufs:target,points:[input(-19.25),{gainDb:3.25,measuredLufs:-17.1}]}),{done:false,gainDb:4.35});
});

test('a result above target is pulled down by the measured difference', () => {
  assert.deepEqual(nextMasteringGain({targetLufs:target,points:[input(-19.25),{gainDb:3.25,measuredLufs:-14.8}]}),{done:false,gainDb:2.37});
});

test('with no point above target yet the step extrapolates the last two, slope capped at 2 dB per LU', () => {
  // The limiter bought 3.4 LU from 5.4 dB more gain: 1.59 dB per LU, so 2.0 LU short needs 3.18 dB.
  const points=[input(-23.2),{gainDb:7.2,measuredLufs:-21.4},{gainDb:12.6,measuredLufs:-18}];
  assert.deepEqual(nextMasteringGain({targetLufs:target,points}),{done:false,gainDb:15.78});
});

test('once target is bracketed the next gain is interpolated between the bracketing points', () => {
  // Measured on the base signal: 12.6 dB gave -18.0 LUFS and 15.78 dB gave -15.4 LUFS.
  const points=[input(-23.2),{gainDb:7.2,measuredLufs:-21.4},{gainDb:12.6,measuredLufs:-18},{gainDb:15.78,measuredLufs:-15.4}];
  assert.deepEqual(nextMasteringGain({targetLufs:target,points}),{done:false,gainDb:15.05});
});

test('when more gain stops making the programme louder the run stops rather than squashing it', () => {
  const points=[input(-23.2),{gainDb:7.2,measuredLufs:-21.4},{gainDb:12.6,measuredLufs:-21.4}];
  assert.deepEqual(nextMasteringGain({targetLufs:target,points}),{done:true,gainDb:12.6});
});

test('the run stops at the pass limit even when still off target', () => {
  assert.equal(MASTERING_MAX_PASSES,4);
  const three=[input(-23.2),{gainDb:7.2,measuredLufs:-21.4},{gainDb:12.6,measuredLufs:-18},{gainDb:15.05,measuredLufs:-16.6}];
  assert.equal(nextMasteringGain({targetLufs:target,points:three}).done,false);
  // Four renders made and still 0.6 LU under: stop at the current gain.
  const four=[...three,{gainDb:15.8,measuredLufs:-16.6}];
  assert.deepEqual(nextMasteringGain({targetLufs:target,points:four}),{done:true,gainDb:15.8});
});

test('silence cannot be corrected and stops at once', () => {
  assert.deepEqual(nextMasteringGain({targetLufs:target,points:[input(null)]}),{done:true,gainDb:0});
});

test('the limiter sits 0.6 dB under the ceiling at 192 kHz and does not auto-level', () => {
  assert.equal(limiterLinear(-1).toFixed(6),'0.891251');
  assert.equal(MASTERING_PEAK_MARGIN_DB,0.6);
  assert.equal(limitedGainFilter(3.24,-1),'volume=3.240dB,aresample=192000,alimiter=limit='+limiterLinear(-1.6).toFixed(6)+':level=disabled');
});
