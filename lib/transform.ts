// Changes of the netlist that the options ask for, done before the drawing
import Yosys from './YosysModel';
import { Options } from './options';
import _ = require('lodash');

export interface NetBit {
    name: string;
    index: number;
    width: number;
}

export type NetBits = Map<number, NetBit>;

export function getTopName(netlist: Yosys.Netlist, top?: string): string {
    const names = Object.keys(netlist.modules);
    if (top !== undefined) {
        if (!names.includes(top)) {
            throw new Error(`The netlist has no module "${top}", only ${names.map((n) => `"${n}"`).join(', ')}.`);
        }
        return top;
    }
    const marked = names.find((name) => {
        const attributes = netlist.modules[name].attributes;
        return attributes && Number(attributes.top) === 1;
    });
    return marked === undefined ? names[0] : marked;
}

/** the name of every bit, preferably that of a port */
export function getNetBits(mod: Yosys.Module): NetBits {
    const names: NetBits = new Map();
    const add = (name: string, bits: Yosys.Signals) => {
        (bits || []).forEach((bit, index) => {
            if (typeof bit === 'number' && !names.has(bit)) {
                names.set(bit, { name, index, width: bits.length });
            }
        });
    };
    _.forEach(mod.ports, (port, name) => add(name, port.bits));
    const nets = _.toPairs(mod.netnames).filter(([name, net]) => !Number(net.hide_name) && name[0] !== '$');
    // names of submodule nets have a dot, the net of this module has the clearer name
    _.sortBy(nets, ([name]) => name.split('.').length, ([name]) => name.length)
        .forEach(([name, net]) => add(name, net.bits));
    return names;
}

/** name of the bits, such as "data[3:0]", or null if they are not a part of one net */
export function getNetName(names: NetBits, bits: any[]): string | null {
    const first = names.get(Number(bits[0]));
    if (!first) {
        return null;
    }
    const isRun = bits.every((bit, i) => {
        const info = names.get(Number(bit));
        return info && info.name === first.name && info.index === first.index + i;
    });
    if (!isRun) {
        return null;
    }
    if (bits.length === first.width) {
        return first.name;
    }
    const last = first.index + bits.length - 1;
    return first.name + (bits.length === 1 ? `[${first.index}]` : `[${last}:${first.index}]`);
}

/** all bits of the nets with these names, a name can be that of a port, a net or a bus bit */
function findBits(mod: Yosys.Module, names: string[]): Set<number> {
    const found = new Set<number>();
    names.forEach((wanted) => {
        const [, base, index] = /^(.*?)(?:\[(\d+)\])?$/.exec(wanted);
        const pick = (name: string) => {
            const port = mod.ports && mod.ports[name];
            const net = mod.netnames && mod.netnames[name];
            return (port || net) && (port || net).bits;
        };
        const bits = pick(wanted) || (index !== undefined && pick(base) && [pick(base)[Number(index)]]);
        if (!bits) {
            throw new Error(`The netlist has no net "${wanted}".`);
        }
        bits.forEach((bit) => typeof bit === 'number' && found.add(bit));
    });
    return found;
}

export function hideNets(mod: Yosys.Module, names: string[]): void {
    const hidden = findBits(mod, names);
    const isHidden = (bits: Yosys.Signals) => bits.length > 0 && bits.every((bit) => hidden.has(bit as number));
    mod.ports = _.omitBy(mod.ports, (port) => isHidden(port.bits)) as any;
    _.forEach(mod.cells, (cell) => {
        cell.connections = _.omitBy(cell.connections, isHidden) as any;
        cell.port_directions = _.pickBy(cell.port_directions, (d, pin) => pin in cell.connections) as any;
    });
    // a cell that only drives a hidden net, such as a clock buffer
    mod.cells = _.omitBy(mod.cells, (cell) => _.isEmpty(cell.connections)) as any;
}

/** bits of the nets that are drawn as names */
export function getLabelledBits(mod: Yosys.Module, options: Options): Set<number> {
    const bits = findBits(mod, options.label || []);
    if (options.labelFanout > 0) {
        const loads = new Map<number, number>();
        const count = (signals: Yosys.Signals) => signals.forEach((bit) => {
            if (typeof bit === 'number') {
                loads.set(bit, (loads.get(bit) || 0) + 1);
            }
        });
        const names = getNetBits(mod);
        _.forEach(mod.cells, (cell) => Yosys.getInputPortPids(cell).forEach((pin) => count(cell.connections[pin])));
        loads.forEach((n, bit) => {
            if (n > options.labelFanout && names.has(bit)) {
                bits.add(bit);
            }
        });
    }
    return bits;
}

const operators = {
    $add: '+', $sub: '\u2212', $mul: '\u00d7', $div: '/', $divfloor: '/', $mod: '%', $modfloor: '%', $pow: '**',
    $eq: '=', $eqx: '=', $ne: '\u2260', $nex: '\u2260', $lt: '<', $le: '\u2264', $gt: '>', $ge: '\u2265',
    $shl: '<<', $shr: '>>', $sshl: '<<<', $sshr: '>>>', $shift: '>>', $shiftx: '>>',
};

function isTrue(parameter: any): boolean {
    return parameter !== undefined && /[^0]/.test(String(parameter));
}

/** An operator with one constant operand becomes one symbol. */
export function fuseConstants(mod: Yosys.Module): void {
    _.forEach(mod.cells, (cell) => {
        const { A, B } = cell.connections;
        if (!operators[cell.type] || !A || !B || Object.keys(cell.connections).length !== 3) {
            return;
        }
        const isNumber = (bits: Yosys.Signals) => bits.length > 0 && bits.every((bit) => bit === '0' || bit === '1');
        const pin = isNumber(B) ? 'B' : 'A';
        if (!isNumber(cell.connections[pin]) || isNumber(A) && isNumber(B)) {
            return;
        }
        const bits = cell.connections[pin].slice().reverse().join('');
        let value = BigInt('0b' + bits);
        const parameters = cell.parameters || {};
        if (bits[0] === '1' && isTrue(parameters.A_SIGNED) && isTrue(parameters.B_SIGNED)) {
            value -= BigInt(1) << BigInt(bits.length);
        }
        let operator = operators[cell.type];
        let text = value.toString().replace('-', '\u2212');
        if (cell.type === '$add' && value < BigInt(0)) {
            operator = operators.$sub;
            text = (-value).toString();
        } else if (text.length > 5) {
            text = '0x' + (value < BigInt(0) ? BigInt('0b' + bits) : value).toString(16);
        }
        cell.connections = _.omit(cell.connections, pin);
        cell.port_directions = _.omit(cell.port_directions, pin);
        cell.fused = pin === 'B' ? `${operator} ${text}` : `${text} ${operator}`;
    });
}
