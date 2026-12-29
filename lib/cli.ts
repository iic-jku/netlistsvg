import fs = require('fs');
import path = require('path');
import JSON5 = require('json5');
import yargs = require('yargs');

import { dumpLayout, render } from './index';
import { isAnalogNetlist, renderNetlist } from './analog';
import { Options } from './options';
import { parseNetlist } from './validate';

const lib = path.join(__dirname, '../lib');
const list = (value: string) => value.split(',').map((s) => s.trim()).filter(Boolean);

function read(file: string): string {
    return fs.readFileSync(file, 'utf-8');
}

function parseElk(values: string[]): { [option: string]: string } {
    const options = {};
    (values || []).forEach((value) => {
        const at = value.indexOf('=');
        if (at < 1) {
            throw new Error(`--elk needs <option>=<value>, not "${value}".`);
        }
        const name = value.slice(0, at);
        options[name.startsWith('org.eclipse.') ? name : 'org.eclipse.elk.' + name] = value.slice(at + 1);
    });
    return options;
}

/** called by programs that use the command line program as a module */
export function main(netlistPath: string, outputPath?: string, skinPath?: string, elkJsonPath?: string,
                     options: Options = {}): Promise<void> {
    const text = read(netlistPath);
    const skin = read(skinPath || path.join(lib, 'default.svg'));
    const netlist = parseNetlist(text, read(path.join(lib, 'yosys.schema.json5')), netlistPath);
    const elkData = elkJsonPath ? JSON5.parse(read(elkJsonPath)) : undefined;
    return render(skin, netlist, undefined, elkData, options)
        .then((svg) => fs.writeFileSync(outputPath || 'out.svg', svg));
}

export function run(args: string[]): void {
    const argv: any = yargs(args)
        .scriptName('netlistsvg')
        .usage('$0 <netlist> [options]\n\nDraws the schematic of a Yosys JSON, SPICE or Spectre netlist as SVG.')
        .demandCommand(1, 1)
        .option('o', { alias: 'output', type: 'string', describe: 'output file (default: out.svg)' })
        .option('top', { type: 'string', describe: 'module or subcircuit to draw' })
        .option('skin', { type: 'string', describe: 'SVG file with the symbols' })
        .option('theme', { choices: ['light', 'dark', 'auto'], default: 'light',
            describe: 'colors, auto follows the browser' })
        .option('hide', { type: 'string', coerce: list, describe: 'nets to leave out, such as clk,rst_n' })
        .option('label', { type: 'string', coerce: list, describe: 'nets to draw as names instead of wires' })
        .option('label-fanout', { type: 'number', describe: 'draw nets with more loads than this as names' })
        .option('net-names', { type: 'boolean', describe: 'write the net names at the wires' })
        .option('parameters', { type: 'boolean', describe: 'write the cell parameters below the boxes' })
        .option('fuse', { type: 'boolean', default: true,
            describe: 'draw an operator with a constant as one symbol' })
        .option('expand', { type: 'string',
            describe: 'draw submodules inside of their boxes: a number of levels, all, or module and instance names' })
        .option('elk', { type: 'string', array: true, nargs: 1, describe: 'layout option, such as aspectRatio=1.5' })
        .option('layout', { type: 'string', describe: 'file with a layout, from --dump-layout' })
        .option('dump-layout', { choices: ['before', 'after'], describe: 'write the graph as JSON instead of the SVG' })
        .option('flatten', { type: 'string', describe: 'levels of subcircuits to draw as their devices, or all' })
        .option('values', { type: 'boolean', default: true, describe: 'write the sizes and values of the devices' })
        .option('merge', { type: 'boolean', default: true, describe: 'draw identical devices in parallel as one' })
        .option('dummies', { type: 'boolean', default: true, describe: 'draw transistors that never conduct' })
        .option('effort', { type: 'number', default: 1, describe: 'more than 1 looks longer for a good placement' })
        .group(['skin', 'hide', 'label-fanout', 'net-names', 'parameters', 'fuse', 'expand', 'elk', 'layout', 'dump-layout'],
            'Yosys netlists:')
        .group(['flatten', 'values', 'merge', 'dummies', 'effort'], 'SPICE and Spectre netlists:')
        .strict()
        .parseSync();
    const expand = argv.expand === undefined ? 0 : argv.expand === 'all' ? Infinity
        : /^\d+$/.test(argv.expand) ? Number(argv.expand) : list(argv.expand);
    const options: Options = {
        top: argv.top, hide: argv.hide, label: argv.label, labelFanout: argv.labelFanout, netNames: argv.netNames,
        fuseConstants: argv.fuse, parameters: argv.parameters, expand, theme: argv.theme, elk: parseElk(argv.elk),
    };
    const file = String(argv._[0]);
    const text = read(file);
    if (isAnalogNetlist(text, file)) {
        if (argv.flatten !== undefined && !/^(\d+|all)$/.test(argv.flatten)) {
            throw new Error(`--flatten needs a number or all, not "${argv.flatten}".`);
        }
        if (!(argv.effort > 0)) {
            throw new Error('--effort needs a number above 0.');
        }
        const svg = renderNetlist(text, file, {
            top: argv.top, theme: argv.theme, label: argv.label, values: argv.values, noMerge: !argv.merge,
            noDummies: !argv.dummies, effort: argv.effort,
            flatten: argv.flatten === 'all' ? Infinity : Number(argv.flatten || 0),
            // tslint:disable-next-line:no-console
            warn: (message) => console.error(`netlistsvg: ${message}`),
        });
        fs.writeFileSync(argv.o || 'out.svg', svg);
        return;
    }
    if (argv.dumpLayout) {
        const netlist = parseNetlist(text, read(path.join(lib, 'yosys.schema.json5')), file);
        dumpLayout(read(argv.skin || path.join(lib, 'default.svg')), netlist, argv.dumpLayout === 'before',
            (error, json) => {
                if (error) {
                    fail(error);
                } else {
                    fs.writeFileSync(argv.o || 'out.json', json);
                }
            }, options);
        return;
    }
    main(file, argv.o, argv.skin, argv.layout, options).catch(fail);
}

export function fail(error: Error): void {
    // tslint:disable-next-line:no-console
    console.error(process.env.DEBUG ? error : `netlistsvg: ${error.message}`);
    process.exitCode = 1;
}
