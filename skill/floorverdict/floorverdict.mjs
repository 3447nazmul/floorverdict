#!/usr/bin/env node
// Floor-plan engine prototype v1. Zero dependencies.
// Spec JSON in -> SVG plan + validation report JSON out.
// Units: feet. Rooms are rectangles {name,x,y,w,h}; doors/windows sit
// on a room wall: {room, wall: north|south|east|west, at, width}.
// Usage: node plan.mjs <spec.json> [out.svg]
// Exit: 0 ok/warn, 1 fail, 2 usage/unreadable.
import { readFileSync, writeFileSync } from 'node:fs';

let [file, outSvg] = process.argv.slice(2);
let briefSpec = null;
if (file === '--brief') {
  const brief = outSvg || ''; outSvg = process.argv[4];
  const bed = +(brief.match(/(\d+)\s*bed/i)?.[1] || 2);
  const bath = +(brief.match(/(\d+)\s*bath/i)?.[1] || 1);
  const sqft = +(brief.match(/(\d+)\s*(sqft|sq ft|sf)/i)?.[1] || 1000);
  const floors = +(brief.match(/(\d+)\s*(floor|storey|story|tala)/i)?.[1] || 1);
  // layout v2: living+kitchen top, hallway strip, bedrooms bottom,
  // bathrooms at realistic 5x8 with store filling the rest
  const W = Math.round(Math.sqrt(sqft * 1.4)), H = Math.round(sqft / W);
  const topH = 13, hallH = 4, botH = H - topH - hallH;
  const rooms = [], doors = [], windows = [];
  const livW = Math.round(W * 0.58);
  rooms.push({ name: 'Living', x: 0, y: 0, w: livW, h: topH });
  rooms.push({ name: 'Kitchen', x: livW, y: 0, w: W - livW - (floors > 1 ? 7 : 0), h: topH });
  rooms.push({ name: 'Hallway', x: 0, y: topH, w: W, h: hallH });
  doors.push({ room: 'Living', wall: 'south', at: 2, width: 3 }, { room: 'Kitchen', wall: 'south', at: 2, width: 3 },
             { room: 'Hallway', wall: 'north', at: 2, width: 3 });
  windows.push({ room: 'Living', wall: 'north', at: 2, width: Math.min(10, livW - 4) },
               { room: 'Living', wall: 'west', at: 3, width: 6 },
               { room: 'Kitchen', wall: 'north', at: 2, width: 6 });
  const bathW = 5, bedTotalW = W - bath * bathW, bedW = Math.floor(bedTotalW / bed);
  let x = 0;
  for (let i = 0; i < bed; i++) {
    const w = i === bed - 1 ? bedTotalW - bedW * (bed - 1) : bedW;
    rooms.push({ name: `Bedroom ${i + 1}`, x, y: topH + hallH, w, h: botH });
    doors.push({ room: `Bedroom ${i + 1}`, wall: 'north', at: 2, width: 3 });
    windows.push({ room: `Bedroom ${i + 1}`, wall: 'south', at: 2, width: Math.min(6, w - 3) });
    x += w;
  }
  for (let i = 0; i < bath; i++) {
    const bathH = Math.min(8, botH);
    rooms.push({ name: `Bathroom ${i + 1}`, x, y: topH + hallH, w: bathW, h: bathH });
    doors.push({ room: `Bathroom ${i + 1}`, wall: 'north', at: 1, width: 2.5 });
    windows.push({ room: `Bathroom ${i + 1}`, wall: 'east', at: 2, width: 2 });
    if (botH > bathH + 2) {
      rooms.push({ name: `Store ${i + 1}`, x, y: topH + hallH + bathH, w: bathW, h: botH - bathH });
      doors.push({ room: `Store ${i + 1}`, wall: 'north', at: 1, width: 2.5 });
    }
    x += bathW;
  }
  if (floors > 1) {
    // stair: 10ft floor height, 7in riser -> 18 risers, 10in tread,
    // dog-legged two flights in a 7x14ft stair room at the east end
    rooms.push({ name: 'Stair', x: W - 7, y: 0, w: 7, h: 13 });
    windows.push({ room: 'Stair', wall: 'east', at: 4, width: 3 });
    doors.push({ room: 'Stair', wall: 'south', at: 2, width: 3 });
  }
  briefSpec = { name: `${bed} bed ${bath} bath ~${sqft} sqft${floors > 1 ? `, ${floors} floors` : ''}`, rooms, doors, windows, floors };
  file = null;
}
if (!file && !briefSpec) { console.error('usage: node plan.mjs <spec.json> [out.svg]'); process.exit(2); }
let spec = briefSpec;
if (!spec) {
  try { spec = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { console.error('cannot read/parse ' + file + ': ' + e.message); process.exit(2); }
}

const findings = [];
const add = (level, rule, message) => findings.push({ level, rule, message });
const rooms = Array.isArray(spec.rooms) ? spec.rooms : [];
if (!rooms.length) add('fail', 'no-rooms', 'Spec has no rooms.');

const byName = new Map();
for (const r of rooms) {
  if (!r.name || ![r.x, r.y, r.w, r.h].every(Number.isFinite))
    add('fail', 'bad-room', `Room "${r.name || '?'}" needs name and numeric x,y,w,h.`);
  if (byName.has(r.name)) add('fail', 'duplicate-room', `Duplicate room name "${r.name}".`);
  byName.set(r.name, r);
  if (r.w < 4 || r.h < 4) add('warn', 'tiny-room', `"${r.name}" is ${r.w}x${r.h} ft — under 4 ft on a side, check this is intended.`);
  const area = r.w * r.h;
  if (/bed/i.test(r.name) && area < 70) add('warn', 'small-bedroom', `"${r.name}" is ${area} sqft; 70 sqft is a common minimum for a bedroom.`);
  if (/bath/i.test(r.name) && area < 25) add('warn', 'small-bathroom', `"${r.name}" is ${area} sqft; under 25 sqft is very tight for a bathroom.`);
}
// overlaps
for (let i = 0; i < rooms.length; i++)
  for (let j = i + 1; j < rooms.length; j++) {
    const a = rooms[i], b = rooms[j];
    const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (ox > 0.01 && oy > 0.01)
      add('fail', 'room-overlap', `"${a.name}" overlaps "${b.name}" by ${(ox * oy).toFixed(1)} sqft.`);
  }
// doors/windows on walls
const openings = [...(spec.doors || []).map(d => ({ ...d, kind: 'door' })),
                  ...(spec.windows || []).map(d => ({ ...d, kind: 'window' }))];
for (const o of openings) {
  const r = byName.get(o.room);
  if (!r) { add('fail', 'opening-unknown-room', `${o.kind} references unknown room "${o.room}".`); continue; }
  const wallLen = (o.wall === 'north' || o.wall === 'south') ? r.w : r.h;
  if (!['north', 'south', 'east', 'west'].includes(o.wall))
    add('fail', 'opening-bad-wall', `${o.kind} in "${o.room}" has wall "${o.wall}"; use north/south/east/west.`);
  else if (o.at < 0 || o.at + (o.width || 3) > wallLen)
    add('fail', 'opening-off-wall', `${o.kind} in "${o.room}" at ${o.at}ft width ${o.width || 3}ft does not fit the ${wallLen}ft ${o.wall} wall.`);
  if (o.kind === 'door' && (o.width || 3) < 2.5)
    add('warn', 'narrow-door', `Door in "${o.room}" is ${o.width}ft wide; under 2.5ft is hard to use.`);
}
const doorsPerRoom = {};
for (const d of spec.doors || []) doorsPerRoom[d.room] = (doorsPerRoom[d.room] || 0) + 1;
for (const r of rooms)
  if (!doorsPerRoom[r.name]) add('warn', 'room-no-door', `"${r.name}" has no door. How does anyone get in?`);

// ---- engineering checks (professional / seismic / liveability) ----
// Light & ventilation: window width vs room floor area (rule of thumb:
// glazed area >= 8% of floor area; assume 4ft window height)
for (const r of rooms) {
  if (/bath|closet|store|hallway|corridor/i.test(r.name)) continue;
  const winW = (spec.windows || []).filter(w => w.room === r.name).reduce((s, w) => s + (w.width || 3), 0);
  const glazed = winW * 4, need = r.w * r.h * 0.08;
  if (glazed < need) add('warn', 'low-light-ventilation', `"${r.name}": window area ~${glazed} sqft is under 8% of floor area (${need.toFixed(0)} sqft). Add or widen windows.`);
}
// Seismic / structural: plan symmetry, wall density, aspect ratio,
// long unsupported spans, re-entrant corners (L-shape stress)
const maxX0 = Math.max(...rooms.map(r => r.x + r.w), 1), maxY0 = Math.max(...rooms.map(r => r.y + r.h), 1);
const aspect = Math.max(maxX0, maxY0) / Math.min(maxX0, maxY0);
if (aspect > 3) add('warn', 'seismic-aspect-ratio', `Plan aspect ratio ${aspect.toFixed(1)}:1 exceeds 3:1; long thin plans twist in earthquakes. Add a seismic joint or reshape.`);
const footprint = maxX0 * maxY0, covered = rooms.reduce((s, r) => s + r.w * r.h, 0);
if (covered / footprint < 0.85) add('warn', 'seismic-irregular-plan', `Rooms cover ${Math.round(covered / footprint * 100)}% of the bounding rectangle; irregular/L-shaped plans concentrate earthquake stress at the inner corner.`);
for (const r of rooms)
  if (!/hallway|corridor/i.test(r.name) && Math.max(r.w, r.h) > 20) add('warn', 'long-span', `"${r.name}" spans ${Math.max(r.w, r.h)}ft; over 20ft needs a beam/column line, not just walls.`);
const wallLen = rooms.reduce((s, r) => s + 2 * (r.w + r.h), 0);
add('info', 'structural-estimate', `Wall length ~${Math.round(wallLen)}ft. Suggested column grid every 10-12ft at wall junctions; keep columns continuous floor to roof, never floating.`);
add('info', 'seismic-note', 'Earthquake basics: symmetric plan, shear walls in both directions, tie beams at lintel level, no soft ground floor (open parking) without engineering, foundation on firm soil. This checker flags plan-shape risks; it does not replace a structural engineer or soil test.');
// Plumbing stacking + wet-area adjacency
const wet = rooms.filter(r => /bath|kitchen/i.test(r.name));
if (wet.length > 1) {
  const xs = wet.map(r => r.x + r.w / 2), spread = Math.max(...xs) - Math.min(...xs);
  if (spread > maxX0 * 0.6) add('warn', 'plumbing-spread', 'Kitchen/bathrooms are far apart; grouping wet areas shortens pipes, cuts cost and leak risk.');
}
// Egress: every bedroom needs a door path; main exit width
const exitDoors = (spec.doors || []).filter(d => /living|hall|entry/i.test(d.room));
if (exitDoors.length && Math.max(...exitDoors.map(d => d.width || 3)) < 3)
  add('warn', 'narrow-main-exit', 'Main exit door under 3ft; emergency egress wants 3ft+.');

const totalArea = rooms.reduce((s, r) => s + r.w * r.h, 0);
const fails = findings.filter(f => f.level === 'fail').length;
const verdict = fails ? 'fail' : findings.some(f => f.level === 'warn') ? 'warn' : 'pass';

// ---- SVG render ----
const S = 28, PAD = 58; // px per foot
const maxX = Math.max(...rooms.map(r => r.x + r.w), 1);
const maxY = Math.max(...rooms.map(r => r.y + r.h), 1);
const W = Math.ceil(maxX * S + PAD * 2), H = Math.ceil(maxY * S + PAD * 2 + 30);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="sans-serif">\n`;
svg += `<rect width="${W}" height="${H}" fill="#ffffff"/>\n`;
svg += `<text x="${PAD}" y="26" font-size="17" font-weight="bold" fill="#1a1a2e">${esc(spec.name || 'Floor plan')} — ${totalArea} sqft</text>\n`;
const FILLS = ['#eef2ff', '#fef3c7', '#dcfce7', '#fce7f3', '#e0f2fe', '#f3e8ff', '#ffedd5', '#ecfccb'];
rooms.forEach((r, i) => {
  const x = PAD + r.x * S, y = PAD + 10 + r.y * S, w = r.w * S, h = r.h * S;
  svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${FILLS[i % FILLS.length]}" stroke="#1a1a2e" stroke-width="3"/>\n`;
  svg += `<text x="${x + w / 2}" y="${y + h / 2 - 4}" font-size="13" font-weight="bold" text-anchor="middle" fill="#1a1a2e">${esc(r.name)}</text>\n`;
  svg += `<text x="${x + w / 2}" y="${y + h / 2 + 13}" font-size="11" text-anchor="middle" fill="#555">${r.w}' x ${r.h}' · ${r.w * r.h} sqft</text>\n`;
});
for (const o of openings) {
  const r = byName.get(o.room); if (!r) continue;
  const wid = (o.width || 3) * S;
  let x, y, w, h;
  if (o.wall === 'north') { x = PAD + (r.x + o.at) * S; y = PAD + 10 + r.y * S - 3; w = wid; h = 6; }
  else if (o.wall === 'south') { x = PAD + (r.x + o.at) * S; y = PAD + 10 + (r.y + r.h) * S - 3; w = wid; h = 6; }
  else if (o.wall === 'west') { x = PAD + r.x * S - 3; y = PAD + 10 + (r.y + o.at) * S; w = 6; h = wid; }
  else { x = PAD + (r.x + r.w) * S - 3; y = PAD + 10 + (r.y + o.at) * S; w = 6; h = wid; }
  svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${o.kind === 'door' ? '#ffffff' : '#7dd3fc'}" stroke="${o.kind === 'door' ? '#b45309' : '#0369a1'}" stroke-width="1.5"/>\n`;
}
// furniture: simple labelled blocks, auto-placed per room type
const FURN = [
  [/bed/i, [['Bed', 5, 6.5], ['Wardrobe', 4, 2]]],
  [/living/i, [['Sofa', 7, 3], ['TV', 4, 1]]],
  [/kitchen/i, [['Counter', 6, 2], ['Stove', 2.5, 2]]],
  [/bath/i, [['WC', 1.5, 2.5], ['Sink', 2, 1.5], ['Shower', 3, 3]]],
];
for (const r of rooms) {
  const hit = FURN.find(([re]) => re.test(r.name));
  if (!hit) continue;
  let fx = r.x + 0.4;
  for (const [label, fw, fh] of hit[1]) {
    if (fx + fw > r.x + r.w - 0.2 || fh > r.h - 1) continue;
    const x = PAD + fx * S, y = PAD + 10 + (r.y + 0.4) * S;
    svg += `<rect x="${x}" y="${y}" width="${fw * S}" height="${fh * S}" fill="#ffffff" fill-opacity="0.65" stroke="#94a3b8" stroke-dasharray="4 3"/>\n`;
    svg += `<text x="${x + fw * S / 2}" y="${y + fh * S / 2 + 3}" font-size="9" text-anchor="middle" fill="#64748b">${label}</text>\n`;
    fx += fw + 0.4;
  }
}
// column grid markers every ~11ft at wall junctions (engineer drawing)
const colXs = new Set([0, maxX]), colYs = new Set([0, maxY]);
for (const r of rooms) { colXs.add(r.x); colXs.add(r.x + r.w); colYs.add(r.y); colYs.add(r.y + r.h); }
let colCount = 0;
for (const cx of colXs) for (const cy of colYs) {
  const px = PAD + cx * S, py = PAD + 10 + cy * S;
  svg += `<rect x="${px - 5}" y="${py - 5}" width="10" height="10" fill="#dc2626" fill-opacity="0.85"/>`;
  colCount++;
}
svg += `<text x="${PAD}" y="${H - 30}" font-size="10" fill="#dc2626">■ column positions (${colCount}, verify with structural engineer)</text>`;
// dimension lines (overall width top, depth left), north arrow, scale bar
const dimY = PAD - 14;
svg += `<line x1="${PAD}" y1="${dimY}" x2="${PAD + maxX * S}" y2="${dimY}" stroke="#334155" stroke-width="1"/>`;
svg += `<text x="${PAD + maxX * S / 2}" y="${dimY - 4}" font-size="11" text-anchor="middle" fill="#334155">${maxX}'-0"</text>`;
svg += `<line x1="${PAD - 14}" y1="${PAD + 10}" x2="${PAD - 14}" y2="${PAD + 10 + maxY * S}" stroke="#334155" stroke-width="1"/>`;
svg += `<text x="${PAD - 18}" y="${PAD + 10 + maxY * S / 2}" font-size="11" text-anchor="middle" fill="#334155" transform="rotate(-90 ${PAD - 18} ${PAD + 10 + maxY * S / 2})">${maxY}'-0"</text>`;
const nx = W - 34, ny = 34;
svg += `<circle cx="${nx}" cy="${ny}" r="15" fill="none" stroke="#334155"/><path d="M ${nx} ${ny - 12} L ${nx + 5} ${ny + 6} L ${nx} ${ny + 2} L ${nx - 5} ${ny + 6} Z" fill="#1a1a2e"/><text x="${nx}" y="${ny - 19}" font-size="11" font-weight="bold" text-anchor="middle" fill="#1a1a2e">N</text>`;
const sbY = H - 16;
for (let i = 0; i < 4; i++)
  svg += `<rect x="${PAD + i * 5 * S}" y="${sbY}" width="${5 * S}" height="6" fill="${i % 2 ? '#ffffff' : '#1a1a2e'}" stroke="#1a1a2e"/>`;
svg += `<text x="${PAD}" y="${sbY - 4}" font-size="10" fill="#334155">0</text><text x="${PAD + 20 * S}" y="${sbY - 4}" font-size="10" fill="#334155">20 ft</text>`;
// door swings (quarter arc)
for (const o of openings.filter(o => o.kind === 'door')) {
  const r = byName.get(o.room); if (!r) continue;
  const rad = (o.width || 3) * S;
  let hx, hy;
  if (o.wall === 'north') { hx = PAD + (r.x + o.at) * S; hy = PAD + 10 + r.y * S; }
  else if (o.wall === 'south') { hx = PAD + (r.x + o.at) * S; hy = PAD + 10 + (r.y + r.h) * S; }
  else if (o.wall === 'west') { hx = PAD + r.x * S; hy = PAD + 10 + (r.y + o.at) * S; }
  else { hx = PAD + (r.x + r.w) * S; hy = PAD + 10 + (r.y + o.at) * S; }
  svg += `<path d="M ${hx + rad} ${hy} A ${rad} ${rad} 0 0 1 ${hx} ${hy + rad}" fill="none" stroke="#b45309" stroke-width="1" stroke-dasharray="3 3"/>`;
}
svg += '</svg>\n';
// DXF export (LINE entities, feet) next to the SVG
let dxf = '0\nSECTION\n2\nENTITIES\n';
const line = (x1, y1, x2, y2, layer) => { dxf += `0\nLINE\n8\n${layer}\n10\n${x1}\n20\n${-y1}\n30\n0\n11\n${x2}\n21\n${-y2}\n31\n0\n`; };
for (const r of rooms) {
  line(r.x, r.y, r.x + r.w, r.y, 'WALLS'); line(r.x + r.w, r.y, r.x + r.w, r.y + r.h, 'WALLS');
  line(r.x + r.w, r.y + r.h, r.x, r.y + r.h, 'WALLS'); line(r.x, r.y + r.h, r.x, r.y, 'WALLS');
}
dxf += '0\nENDSEC\n0\nEOF\n';
if (outSvg) writeFileSync(outSvg.replace(/\.svg$/, '.dxf'), dxf);
if (outSvg) writeFileSync(outSvg, svg);

// BOQ estimate (Bangladesh thumb rules, researched 2026-12-16,
// re-checked 2026-12-26: rod 3.5-5.5 kg/sqft, cement 0.35-0.55
// bag/sqft, bricks 8-12/sqft; Dec 2026 published ranges rod
// Tk91,000-93,500/tonne (tracker refresh 14-16 Dec), cement
// Tk540-580/bag (TCB via Financial Express; midpoint Tk560),
// brick Tk13,000-14,500 per thousand — all inside the bands below,
// so no number changed. Estimate only, excludes land/approvals/VAT.)
const boq = {
  note: 'Estimate only (Bangladesh 2026 thumb rules, checked 2026-12-26). Excludes land, approvals, VAT, design fees. Verify prices the week you buy.',
  rodKg: Math.round(totalArea * 4.5),
  cementBags: Math.round(totalArea * 0.4),
  bricks: Math.round(totalArea * 10),
  costPerSqftBDT: { greyStructure: '1750-2350', standardFinish: '2200-3600' },
  totalBDT: {
    greyStructure: [Math.round(totalArea * 1750), Math.round(totalArea * 2350)],
    standardFinish: [Math.round(totalArea * 2200), Math.round(totalArea * 3600)],
  },
};
// BNBC 2020 checks (researched 2026-12-16): habitable room >=9.5 sqm
// (102 sqft), width >=2.9m (9.5ft); seismic zones Dhaka 2 (Z=0.20),
// Chattogram 3 (0.28), Sylhet 4 (0.36), Khulna/Rajshahi 1.
for (const r of rooms) {
  if (/bed|living/i.test(r.name) && r.w * r.h < 102)
    add('warn', 'bnbc-habitable-area', `"${r.name}" is ${r.w * r.h} sqft; BNBC 2020 habitable rooms want >=9.5 sqm (102 sqft).`);
  if (/bed|living/i.test(r.name) && Math.min(r.w, r.h) < 9.5)
    add('warn', 'bnbc-habitable-width', `"${r.name}" narrow side ${Math.min(r.w, r.h)}ft; BNBC 2020 wants >=2.9m (9.5ft).`);
}
if (spec.floors > 1) {
  const risers = Math.ceil(120 / 7), treadIn = 10;
  add('info', 'stair-design', `Stair: 10ft floor height, ${risers} risers at ${(120 / risers).toFixed(1)}in, ${treadIn}in treads, dog-legged in 7x13ft room. Keep headroom 6.5ft+, handrail both sides, non-slip nosing.`);
  add('info', 'future-floor', 'Foundation and columns sized for the final floor count from day one; adding floors later on a 1-floor foundation is the classic earthquake failure.');
}
add('info', 'roof-drainage', 'Roof: slope 1:100 to outlets, waterproof + heat insulation, overflow spouts, rainwater downpipes separate from sewer.');
add('info', 'foundation', 'Foundation type follows soil test: firm soil shallow footing, weak soil pile. Plinth at least 450mm above road centre (BNBC). Never guess soil.');
add('info', 'setback', 'Leave setbacks per local authority rules (RAJUK/municipality); verify current rules before approval drawing.');
const services = {
  electricalPoints: rooms.reduce((n, r) => n + (/bed|living/i.test(r.name) ? 6 : /kitchen/i.test(r.name) ? 5 : /bath/i.test(r.name) ? 3 : 2), 0),
  plumbingFixtures: rooms.filter(r => /bath/i.test(r.name)).length * 4 + rooms.filter(r => /kitchen/i.test(r.name)).length * 2,
  note: 'Thumb-rule counts: bed/living 6 points, kitchen 5, bath 3, others 2; bath 4 fixtures, kitchen 2. Future-proof: spare conduit runs, EV/solar-ready roof conduit, fibre duct, rainwater downpipes separate from sewer.',
};
console.log(JSON.stringify({
  verdict: findings.some(f => f.level === 'fail') ? 'fail' : findings.some(f => f.level === 'warn') ? 'warn' : 'pass', rooms: rooms.length, totalAreaSqft: totalArea, boq, services,
  findings, svg: outSvg || null, svgBytes: Buffer.byteLength(svg),
}, null, 2));
process.exit(verdict === 'fail' ? 1 : 0);
