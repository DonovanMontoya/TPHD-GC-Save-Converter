import assert from "node:assert/strict";
import test from "node:test";
import { checksumPair, chooseSlot, detectFormat, gcBody, gcSlotSummary, gciToTphd, profileCoverage, tphdToGci, validateHd, GC_OFFSETS } from "../web/converter.mjs";

function writeU32(data, offset, value) { new DataView(data.buffer).setUint32(offset, value, false); }
function hdFixture(fill = 0x71) { const data = new Uint8Array(0xE00).fill(fill); data.set([0,1],0); const pair=checksumPair(data.subarray(0,-8)); writeU32(data,0xDF8,pair[0]); writeU32(data,0xDFC,pair[1]); return data; }
function gciFixture(fill = 0x41) { const data=new Uint8Array(0x8040).fill(fill); data.set(new TextEncoder().encode("GZ2E01"),0); for(let slot=0;slot<3;slot++){const body=new Uint8Array(0xA8C).fill(fill+slot); const pair=checksumPair(body); data.set(body,GC_OFFSETS[slot]); writeU32(data,GC_OFFSETS[slot]+0xA8C,pair[0]); writeU32(data,GC_OFFSETS[slot]+0xA90,pair[1]);} return data; }

test("TPHD to GCI maps shifted status and keeps a valid target checksum",()=>{const hd=hdFixture(); hd.set([0,20,0,16,1,65],2); const pair=checksumPair(hd.subarray(0,-8)); writeU32(hd,0xDF8,pair[0]); writeU32(hd,0xDFC,pair[1]); const out=tphdToGci(hd,gciFixture(),{slot:1}); assert.deepEqual([...gcBody(out,1).subarray(0,6)],[0,20,0,16,1,65]);});
test("GCI to TPHD maps status, preserves HD-only tail, and validates",()=>{const template=hdFixture(0x63); const gci=gciFixture(); const out=gciToTphd(gci,template,{slot:2,profile:"progress"}); validateHd(out); assert.deepEqual([...out.subarray(2,12)],[...gcBody(gci,2).subarray(0,10)]); assert.deepEqual([...out.subarray(0xA99,0xAA5)],[...template.subarray(0xA99,0xAA5)]);});
test("invalid source checksum is rejected",()=>{const gci=gciFixture(); gci[GC_OFFSETS[0]]^=1; assert.throws(()=>gciToTphd(gci,hdFixture()),/checksum is invalid/);});

// An explicit reference may supply only return place, stage memory, and event
// flags; mapped TPHD inventory must survive, matching tphd_to_gci.py.
test("explicit reference grafts only documented ranges and keeps mapped TPHD inventory",()=>{
  const hd=hdFixture(0x71); hd.set(new Uint8Array(0x30).fill(0x5A),0x09C);
  const pair=checksumPair(hd.subarray(0,-8)); writeU32(hd,0xDF8,pair[0]); writeU32(hd,0xDFC,pair[1]);
  const reference=gciFixture(0x20);
  const out=tphdToGci(hd,gciFixture(0x41),{slot:0,profile:"progress",reference,referenceSlot:0});
  const body=gcBody(out,0), ref=gcBody(reference,0);
  for(const [start,end] of [[0x058,0x064],[0x1F0,0x5F0],[0x7F0,0x8F0]])
    assert.deepEqual([...body.subarray(start,end)],[...ref.subarray(start,end)]);
  // Inventory is TPHD-derived, not silently replaced by the reference.
  assert.deepEqual([...body.subarray(0x09C,0x0CC)],[...hd.subarray(0x09C,0x0CC)]);
  assert.notDeepEqual([...body.subarray(0x09C,0x0CC)],[...ref.subarray(0x09C,0x0CC)]);
});

test("reference mode still honours the profile selector",()=>{
  const hd=hdFixture(0x71); const reference=gciFixture(0x20);
  const safe=gcBody(tphdToGci(hd,gciFixture(0x41),{slot:0,profile:"safe",reference}),0);
  const progress=gcBody(tphdToGci(hd,gciFixture(0x41),{slot:0,profile:"progress",reference}),0);
  assert.notDeepEqual([...safe.subarray(0x09C,0x0CC)],[...progress.subarray(0x09C,0x0CC)]);
});

test("forward conversion never grafts TPHD location structs",()=>{
  const hd=hdFixture(0x71);
  for(const [offset,size] of [[0x040,0x18],[0x058,0x0C],[0x064,0x1C],[0x080,0x1C]]) hd.set(new Uint8Array(size).fill(0xC5),offset);
  const pair=checksumPair(hd.subarray(0,-8)); writeU32(hd,0xDF8,pair[0]); writeU32(hd,0xDFC,pair[1]);
  const template=gciFixture(0x41);
  const body=gcBody(tphdToGci(hd,template,{slot:0,profile:"progress"}),0);
  const templateBody=gcBody(template,0);
  for(const [offset,size] of [[0x040,0x18],[0x058,0x0C],[0x064,0x1C],[0x080,0x1C]])
    assert.deepEqual([...body.subarray(offset,offset+size)],[...templateBody.subarray(offset,offset+size)]);
});

test("reverse conversion keeps every location struct from the HD template",()=>{
  const template=hdFixture(0x63); const gci=gciFixture(0x41);
  const out=gciToTphd(gci,template,{slot:0,profile:"progress"});
  for(const [offset,size] of [[0x040,0x18],[0x058,0x0C],[0x064,0x1C],[0x080,0x1C]])
    assert.deepEqual([...out.subarray(offset,offset+size)],[...template.subarray(offset,offset+size)]);
});

test("format detection distinguishes HD saves, GCIs, and unrelated files", () => {
  assert.equal(detectFormat(hdFixture()), "tphd");
  assert.equal(detectFormat(gciFixture()), "gc");
  assert.equal(detectFormat(new Uint8Array(0x8040)), null, "a GCI-sized blob without the GZ2 game code is not a TP save");
  assert.equal(detectFormat(new Uint8Array(64)), null);
});

test("slot summary reports the player name and ignores checksum-valid empty logs", () => {
  const gci = gciFixture();
  const named = new Uint8Array(gcBody(gci, 1));
  named.fill(0, 0x1B4, 0x1C4);
  named.set(new TextEncoder().encode("LINK"), 0x1B4);
  gci.set(named, GC_OFFSETS[1]);
  const pair = checksumPair(named);
  writeU32(gci, GC_OFFSETS[1] + 0xA8C, pair[0]);
  writeU32(gci, GC_OFFSETS[1] + 0xA90, pair[1]);

  // A zeroed body still checksums cleanly, so only the name marks a real save.
  const blank = new Uint8Array(0xA8C);
  const blankPair = checksumPair(blank);
  gci.set(blank, GC_OFFSETS[2]);
  writeU32(gci, GC_OFFSETS[2] + 0xA8C, blankPair[0]);
  writeU32(gci, GC_OFFSETS[2] + 0xA90, blankPair[1]);

  const summary = gcSlotSummary(gci);
  assert.equal(summary[1].usable, true);
  assert.equal(summary[1].name, "LINK");
  assert.equal(summary[2].usable, false, "an all-zero quest log must not read as populated");
});

test("profile coverage grows with the profile and never counts location structs", () => {
  const [safe, balanced, progress] = ["safe", "balanced", "progress"].map(profileCoverage);
  assert.ok(safe < balanced && balanced < progress);
  assert.ok(safe > 0 && progress < 1, "the destination save always supplies some of the body");
  // player.return_place is load_unsafe and the other location rules are excluded,
  // so no profile may reach the 0x92 bytes they occupy.
  assert.ok(progress * 0xA8C < 0xA8C - 0x92);
});

test("slot choice keeps a usable selection and only moves off an unusable one", () => {
  const summary = [
    { slot: 0, name: "", usable: false },
    { slot: 1, name: "LINK", usable: true },
    { slot: 2, name: "ZELDA", usable: true },
  ];
  // The picker is rebuilt on every profile change; a deliberate choice of quest
  // log 3 must survive it rather than snapping back and patching quest log 2.
  assert.equal(chooseSlot(summary, 2), 2);
  assert.equal(chooseSlot(summary, 1), 1);
  assert.equal(chooseSlot(summary, 0), 1, "an empty slot falls back to the first real save");
  assert.equal(chooseSlot([{ slot: 0, name: "", usable: false }], 0), 0, "with no usable slot the selection stands");
});

test("profile coverage discounts ranges an explicit reference overwrites", () => {
  // stage_memory (0x400) and event_flags (0x100) are mapped by progress and sit
  // exactly inside REFERENCE_RANGES, so a reference replaces them afterwards.
  const plain = profileCoverage("progress");
  const withReference = profileCoverage("progress", { reference: true });
  assert.equal(Math.round((plain - withReference) * 0xA8C), 0x500);
  assert.ok(withReference < plain);

  // safe and balanced never enable the structural rules, so nothing they map
  // falls inside the reference ranges and the figure must not move.
  for (const profile of ["safe", "balanced"]) {
    assert.equal(profileCoverage(profile, { reference: true }), profileCoverage(profile));
  }
});

test("reverse coverage is measured against the TPHD body it writes into", () => {
  // Rules write the same bytes in both directions, but a reverse conversion
  // patches the 0xDF8-byte checksummed TPHD body, not the 0xA8C-byte GC body.
  for (const profile of ["safe", "balanced", "progress"]) {
    const forward = profileCoverage(profile);
    const reverse = profileCoverage(profile, { reverse: true });
    assert.ok(Math.abs(forward * 0xA8C - reverse * 0xDF8) < 1e-9, `${profile} must map the same byte count`);
    assert.ok(reverse < forward);
  }
  // progress writes 2,174 bytes: 81% of the GC body but only 61% of the TPHD body.
  assert.equal(Math.round(profileCoverage("progress") * 100), 81);
  assert.equal(Math.round(profileCoverage("progress", { reverse: true }) * 100), 61);
  assert.throws(() => profileCoverage("progress", { reverse: true, reference: true }));
});

test("progress reads each TPHD block from its own offset, in both directions",()=>{
  // TPHD order is event 0x1F0, stage memory 0x2F0, visited rooms 0x6F0;
  // GC order is stage memory 0x1F0, visited rooms 0x5F0, event 0x7F0.
  const hd=hdFixture(0x71); hd[0x018]=0;
  hd.fill(0xE1,0x1F0,0x2F0); hd.fill(0x52,0x2F0,0x6F0); hd.fill(0x7B,0x6F0,0x8F0);
  const pair=checksumPair(hd.subarray(0,-8)); writeU32(hd,0xDF8,pair[0]); writeU32(hd,0xDFC,pair[1]);
  const template=gciFixture(0x41);
  const body=gcBody(tphdToGci(hd,template,{slot:0,profile:"progress"}),0);
  assert.ok(body.subarray(0x7F0,0x8F0).every((b)=>b===0xE1),"event flags from TPHD 0x1F0");
  assert.ok(body.subarray(0x1F0,0x5F0).every((b)=>b===0x52),"stage memory from TPHD 0x2F0");
  assert.ok(body.subarray(0x5F0,0x7F0).every((b)=>b===0x7B),"visited rooms from TPHD 0x6F0");
  assert.deepEqual([...body.subarray(0x040,0x09C)],[...gcBody(template,0).subarray(0x040,0x09C)],"location structs stay the template's");

  const back=gciToTphd(tphdToGci(hd,template,{slot:0,profile:"progress"}),hdFixture(0x63),{slot:0,profile:"progress"});
  assert.deepEqual([...back.subarray(0x1F0,0x8F0)],[...hd.subarray(0x1F0,0x8F0)],"round trip restores the TPHD block order");
});

test("progress keeps the copied TPHD event block; balanced still derives wolf flags",()=>{
  const hd=hdFixture(0); hd.set([0,1],0); hd[0x018]=0xB4;
  const pair=checksumPair(hd.subarray(0,-8)); writeU32(hd,0xDF8,pair[0]); writeU32(hd,0xDFC,pair[1]);
  const on=(body,flag)=>Boolean(body[0x7F0+(flag>>8)]&(flag&0xFF));
  const progress=gcBody(tphdToGci(hd,gciFixture(0),{slot:0,profile:"progress"}),0);
  const balanced=gcBody(tphdToGci(hd,gciFixture(0),{slot:0,profile:"balanced"}),0);
  for(const flag of [0x4308,0x0501,0x0C10,0x2240]){
    assert.equal(on(progress,flag),false,`progress must not force ${flag.toString(16)}`);
    assert.equal(on(balanced,flag),true,`balanced derives ${flag.toString(16)}`);
  }
  assert.equal(progress[0x016],0xB4);
});

test("wallet is clamped to GC limits and the HD-only item leaves the wheel",()=>{
  const hd=hdFixture(0x71);
  hd[0x01B]=3; hd.set([0x0C,0xD3],0x006); // wallet size 3, 3283 rupees
  hd.set([0x40,0x48,0x41,0x45,0x43,0x3E,0x42,0xE8,...new Array(16).fill(0xFF)],0x09C);
  hd.set([7,0,1,2,3,4,5,6,...new Array(16).fill(0xFF)],0x0B4);
  hd[0x00D]=7;
  const pair=checksumPair(hd.subarray(0,-8)); writeU32(hd,0xDF8,pair[0]); writeU32(hd,0xDFC,pair[1]);
  const body=gcBody(tphdToGci(hd,gciFixture(),{slot:0,profile:"balanced"}),0);
  assert.equal(body[0x019],2);
  assert.equal((body[0x004]<<8)|body[0x005],1000);
  assert.equal(body[0x09C+7],0xFF);
  assert.deepEqual([...body.subarray(0x0B4,0x0BC)],[0,1,2,3,4,5,6,0xFF]);
  assert.equal(body[0x00B],0xFF);
});

test("play time converts between the Wii U and GameCube clocks in both directions",()=>{
  const hd=hdFixture(0x71);
  new DataView(hd.buffer).setBigUint64(0x1A8,40n*3600n*62_156_250n,false);
  const pair=checksumPair(hd.subarray(0,-8)); writeU32(hd,0xDF8,pair[0]); writeU32(hd,0xDFC,pair[1]);
  const gci=tphdToGci(hd,gciFixture(),{slot:0,profile:"safe"});
  const body=gcBody(gci,0);
  assert.equal(new DataView(body.buffer,body.byteOffset).getBigUint64(0x1A8,false),40n*3600n*40_500_000n);
  const back=gciToTphd(gci,hdFixture(0x63),{slot:0,profile:"safe"});
  assert.equal(new DataView(back.buffer).getBigUint64(0x1A8,false),40n*3600n*62_156_250n);
});
