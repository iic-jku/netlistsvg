import fs = require('fs');
import path = require('path');
import { render } from '../lib';
import { Options } from '../lib/options';
import { parseNetlist } from '../lib/validate';

const root = path.join(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf-8');
const schema = read('lib/yosys.schema.json5');
const draw = (text: string, options: Options = {}, skin: string = 'lib/default.svg') =>
    render(read(skin), parseNetlist(text, schema, 'test.json'), undefined, undefined, options);

const examples = {
    digital: ['generics', 'ports_splitjoin', 'up3down5', 'mux4', 'hyperedges', 'pc'],
    analog: ['and', 'common_emitter_full', 'mcu', 'resistor_divider', 'vcc_and_gnd'],
};
Object.keys(examples).forEach((kind) => test.each(examples[kind])(`draws ${kind}/%s`, async (name: string) => {
    const svg = await draw(read(`test/${kind}/${name}.json`), {}, kind === 'digital' ? 'lib/default.svg' : 'lib/analog.svg');
    expect(svg).toMatch(/^<svg/);
    expect(svg).not.toMatch(/NaN|undefined/);
}));

const cell = (type: string, a: any[], b: any[], y: any[]) => ({
    type, port_directions: { A: 'input', B: 'input', Y: 'output' }, connections: { A: a, B: b, Y: y },
});
const small = JSON.stringify({
    modules: {
        m: {
            ports: { clk: { direction: 'input', bits: [2] }, d: { direction: 'input', bits: [3] }, q: { direction: 'output', bits: [5] } },
            cells: { x: cell('$and', [2], [3], [4]), y: cell('$or', [4], [2], [5]) },
            netnames: { inner: { bits: [4] } },
        },
        other: { ports: { i: { direction: 'input', bits: [2] } }, cells: {} },
    },
});

test('writes the names of the nets', async () => {
    expect(await draw(small, { top: 'm', netNames: true })).toMatch(/>inner</);
    expect(await draw(small, { top: 'm' })).not.toMatch(/>inner</);
});

test('leaves out hidden nets', async () => {
    expect(await draw(small, { top: 'm' })).toMatch(/>clk</);
    expect(await draw(small, { top: 'm', hide: ['clk'] })).not.toMatch(/>clk</);
});

test('draws nets as names', async () => {
    const svg = await draw(small, { top: 'm', label: ['clk'] });
    expect(svg.match(/>clk</g).length).toBeGreaterThan(1);
});

test('reports an unknown module', async () => {
    await expect((async () => draw(small, { top: 'none' }))()).rejects.toThrow(/none/);
});

test('errors have the line of the netlist', () => {
    expect(() => parseNetlist('{"modules": {\n"m": }', schema, 'bad.json')).toThrow(/bad\.json.* at 2:/);
});

test('renders several netlists at the same time', async () => {
    const both = await Promise.all([draw(small, { top: 'm' }), draw(read('test/digital/mux4.json'))]);
    expect(both[0]).toEqual(await draw(small, { top: 'm' }));
    expect(both[1]).toEqual(await draw(read('test/digital/mux4.json')));
});

test('draws constants at inout pins', async () => {
    const constants = async (a: any[], b: any[]) => {
        const svg = await draw(JSON.stringify({
            modules: {
                m: {
                    ports: { p: { direction: 'inout', bits: [2] } },
                    cells: {
                        u: { type: 'blk', port_directions: { a: 'inout', b: 'inout' }, connections: { a, b } },
                        v: { type: 'drv', port_directions: { q: 'output' }, connections: { q: [2] } },
                    },
                },
            },
        }));
        return (svg.match(/class="constant [^>]*>[^<]*/g) || []).map((text) => text.replace(/.*>/, '')).sort();
    };
    expect(await constants(['0'], ['1'])).toEqual(['0', '1']);
    // each pin has its own constant, they are not wired to each other
    expect(await constants(['0'], ['0'])).toEqual(['0', '0']);
    expect(await constants([2, '0', '1'], [2])).toEqual(['2\'h2']);
    expect(await constants([2], [2])).toEqual([]);
});
