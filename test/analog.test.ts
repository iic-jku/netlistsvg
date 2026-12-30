import { getDevices, isAnalogNetlist, renderNetlist } from '../lib/analog';
import { formatNumber, parseNumber } from '../lib/analog/circuit';
import { splitName } from '../lib/analog/draw';
import { readNetlist } from '../lib/analog/read';
const { checkAnalog } = require('./checkAnalog');

const inverter = `* title
.subckt inv in out vdd vss
M1 out in vss vss nmos w=1u l=0.13u
M2 out in vdd vdd pmos w=2u l=0.13u
.ends
`;

test('the checker finds a wrong connection', () => {
    const devices = getDevices(inverter, 'inv.sp');
    const svg = renderNetlist(inverter, 'inv.sp');
    expect(checkAnalog(svg, devices)).toEqual([]);
    devices[0].pins.D = 'other';
    expect(checkAnalog(svg, devices)).not.toEqual([]);
});

test('the same netlist gives the same drawing', () => {
    expect(renderNetlist(inverter, 'inv.sp')).toBe(renderNetlist(inverter, 'inv.sp'));
});

test('reads SPICE', () => {
    const { subckts, top } = readNetlist(`* title
R1 a 0 1.5MEG
C1 a b 10p $ comment
+ m=2
XM3 b a 0 0 sg13_lv_nmos w=5u l=0.45u ng=1 m=1
X2 a b sub
.subckt sub p q
L1 p q 1n
.ends
.end`, 'a.sp');
    expect(top.devices.map((d) => [d.name, d.kind])).toEqual([['R1', 'res'], ['C1', 'cap'], ['M3', 'nmos'], ['X2', 'block']]);
    expect(top.devices[0].value).toBe('1.5\u2009M');
    expect(top.devices[1].value).toBe('10\u2009p \u00d72');
    expect(top.devices[2].value).toBe('5/0.45');
    expect(top.devices[3].pins).toEqual({ p: 'a', q: 'b' });
    expect(subckts.get('sub').devices.length).toBe(1);
});

test('reads Spectre', () => {
    const { top } = readNetlist(`simulator lang=spectre
// comment
M1 (d g s 0) nch w=1u \\
    l=100n
R1 (d vdd!) resistor r=1M
R2 d g resistor r=10K
tran1 tran stop=1u
`, 'a.scs');
    expect(top.devices.map((d) => [d.name, d.kind, d.value])).toEqual([
        ['M1', 'nmos', '1/0.1'], ['R1', 'res', '1\u2009M'], ['R2', 'res', '10\u2009k']]);
});

test('numbers', () => {
    expect(parseNumber('1M', false)).toBeCloseTo(1e-3);
    expect(parseNumber('1M', true)).toBeCloseTo(1e6);
    expect(formatNumber(2.2e-12)).toBe('2.2\u2009p');
});

test('names with an index', () => {
    expect(splitName('vdd', true)).toEqual({ main: 'V', index: 'DD' });
    expect(splitName('M12', false)).toEqual({ main: 'M', index: '12' });
    expect(splitName('RRz', false)).toEqual({ main: 'R', index: 'z' });
    expect(splitName('CC', false)).toEqual({ main: 'C', index: 'C' });
});

test('merges parallel devices and leaves out dummies', () => {
    const text = inverter.replace('.ends', 'M3 out in vss vss nmos w=1u l=0.13u\nMD out vss vss vss nmos w=1u l=0.13u\n.ends');
    expect(getDevices(text, 'a.sp').map((d) => d.value)).toEqual(['1/0.13 \u00d72', '2/0.13', '1/0.13']);
    expect(getDevices(text, 'a.sp', { noMerge: true }).length).toBe(4);
    const messages = [];
    expect(getDevices(text, 'a.sp', { noDummies: true, warn: (m) => messages.push(m) }).map((d) => d.name)).toEqual(['M1', 'M2']);
    expect(messages[0]).toMatch(/MD/);
});

test('merges fingers with drain and source swapped', () => {
    const text = `* as extracted by Magic
.subckt inv vin vout vdd vss
X0 vss vin vout vss sg13_lv_nmos ad=1p as=2p pd=3u ps=4u w=1u l=1u
X1 vout vin vss vss sg13_lv_nmos ad=1p as=1p pd=3u ps=3u w=1u l=1u
X2 vout vin vdd vdd sg13_lv_pmos w=6u l=1u
X3 vdd vin vout vdd sg13_lv_pmos w=6u l=1u
.ends
`;
    const devices = getDevices(text, 'a.sp');
    expect(devices.map((d) => d.value)).toEqual(['1/1 \u00d72', '6/1 \u00d72']);
    expect(devices[0].pins).toEqual({ D: 'vout', G: 'vin', S: 'vss', B: 'vss' });
    expect(devices[1].pins).toEqual({ D: 'vout', G: 'vin', S: 'vdd', B: 'vdd' });
    expect(checkAnalog(renderNetlist(text, 'a.sp'), devices)).toEqual([]);
    // the source is at the rail without merging too
    const single = getDevices(text, 'a.sp', { noMerge: true });
    expect(single.map((d) => d.pins.S)).toEqual(['vss', 'vss', 'vdd', 'vdd']);
});

test('finds the source of a transistor', () => {
    const pins = (line: string) => {
        const { D, S } = getDevices(`* title\n${line}\n`, 'a.sp')[0].pins;
        return [D, S];
    };
    // the drain of a source follower is at the other rail
    expect(pins('M1 out in vdd vss nmos')).toEqual(['vdd', 'out']);
    expect(pins('M1 out in vss vdd pmos')).toEqual(['vss', 'out']);
    expect(pins('M1 vss in vdd vss nmos')).toEqual(['vdd', 'vss']);
    // no rail, as in the netlist
    expect(pins('M1 a in b vss nmos')).toEqual(['a', 'b']);
});

test('merges swapped fingers without a rail, but not other devices', () => {
    const merge = (lines: string) => getDevices('* title\n' + lines, 'a.sp').map((d) => [d.pins.D, d.pins.S, d.count]);
    expect(merge('M1 a g b vss nmos w=1u l=1u\nM2 b g a vss nmos w=1u l=1u\n')).toEqual([['a', 'b', 2]]);
    // other bulk, gate or size
    expect(merge('M1 a g b vss nmos w=1u l=1u\nM2 b g a c nmos w=1u l=1u\n').length).toBe(2);
    expect(merge('M1 a g b vss nmos w=1u l=1u\nM2 b h a vss nmos w=1u l=1u\n').length).toBe(2);
    expect(merge('M1 a g b vss nmos w=1u l=1u\nM2 b g a vss nmos w=2u l=1u\n').length).toBe(2);
    expect(getDevices('* title\nD1 a b dio\nD2 b a dio\n', 'a.sp').length).toBe(2);
});

test('flattens subcircuits', () => {
    const text = inverter + 'X1 a b vdd 0 inv\nX2 b c vdd 0 inv\n';
    const devices = getDevices(text, 'a.sp', { flatten: 1 });
    expect(devices.map((d) => d.name)).toEqual(['X1.M1', 'X1.M2', 'X2.M1', 'X2.M2']);
    expect(devices[2].pins).toMatchObject({ D: 'c', G: 'b' });
    expect(checkAnalog(renderNetlist(text, 'a.sp', { flatten: 1 }), devices)).toEqual([]);
});

test('unknown subcircuits are reported', () => {
    expect(() => renderNetlist(inverter, 'a.sp', { top: 'nand' })).toThrow('no subcircuit "nand", only inv');
    expect(() => renderNetlist('* nothing\n', 'a.sp')).toThrow('no devices');
});

test('tells JSON from SPICE', () => {
    expect(isAnalogNetlist('// comment\n{ modules: {} }')).toBe(false);
    expect(isAnalogNetlist(inverter)).toBe(true);
    expect(isAnalogNetlist('// comment\nsubckt a (b c)\n')).toBe(true);
});
