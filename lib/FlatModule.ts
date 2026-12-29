import Yosys from './YosysModel';
import Skin from './Skin';
import Cell from './Cell';
import _ = require('lodash');
import { NetBits, getNetBits, getNetName, getTopName } from './transform';

export interface FlatPort {
    key: string;
    value?: number[] | Yosys.Signals;
    parentNode?: Cell;
    wire?: Wire;
}

export interface Wire {
    netName: string;
    drivers: FlatPort[];
    riders: FlatPort[];
    laterals: FlatPort[];
}

export class FlatModule {
    public moduleName: string;
    public nodes: Cell[];
    public wires: Wire[];
    public netBits: NetBits;

    constructor(netlist: Yosys.Netlist, name?: string, withParameters: boolean = false) {
        this.moduleName = name === undefined ? getTopName(netlist) : name;
        const top = netlist.modules[this.moduleName];
        this.netBits = getNetBits(top);
        const ports = _.map(top.ports, Cell.fromPort);
        const cells = _.map(top.cells, (c, key) => Cell.fromYosysCell(c, key, withParameters));
        this.nodes = cells.concat(ports);
        // populated by createWires
        this.wires = [];
    }

    // replaces the wires of these nets by their names at every pin
    public addNetLabels(bits: Set<number>): void {
        if (bits.size === 0) {
            return;
        }
        let maxNum: number = this.nodes.reduce(((acc, v) => v.maxPortVal(acc)), -1);
        const labels: Cell[] = [];
        const drivers = _.flatMap(this.nodes, (n) => n.OutputPorts.map((port) => ({ node: n, port })));
        this.nodes.forEach((n) => n.InputPorts.forEach((port) => {
            port.cutSignals(bits, maxNum).forEach(({ from, to }) => {
                maxNum = _.last(to);
                labels.push(Cell.fromNetLabel(getNetName(this.netBits, from) || from.join(), to, false));
            });
        }));
        drivers.forEach(({ node, port }) => {
            const run = (port.signals() as number[]).filter((signal) => bits.has(signal));
            const name = run.length > 0 && getNetName(this.netBits, run);
            // the symbol of an input already has the name
            if (run.length > 0 && !(node.Type === '$_inputExt_' && name && name.split('[')[0] === node.Key)) {
                labels.push(Cell.fromNetLabel(name || run.join(), run, true));
            }
        });
        this.nodes = this.nodes.concat(labels);
    }

    // converts input ports with constant assignments to constant nodes
    public addConstants(): void {
        // find the maximum signal number
        let maxNum: number = this.nodes.reduce(((acc, v) => v.maxPortVal(acc)), -1);

        // add constants to nodes
        const cells: Cell[] = [];
        this.nodes.forEach((n) => {
            maxNum = n.findConstants(maxNum, cells);
        });
        this.nodes = this.nodes.concat(cells);
    }

    // solves for minimal bus splits and joins and adds them to module
    public addSplitsJoins(): void {
        const allInputs = _.flatMap(this.nodes, (n) => n.inputPortVals());
        const allOutputs = _.flatMap(this.nodes, (n) => n.outputPortVals());

        const allInputsCopy = allInputs.slice();
        const drivers = removeDups(allOutputs);
        const splits: SplitJoin = {};
        const joins: SplitJoin = {};
        allInputs.forEach((input) => {
            gather(
                allOutputs,
                allInputsCopy,
                input,
                0,
                input.length,
                splits,
                joins);
        });

        splitSharedDrivers(drivers, splits);
        // in the order of the bits
        _.forEach(splits, (labels) => {
            labels.sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.length - b.length);
        });

        this.nodes = this.nodes.concat(_.map(joins, (joinOutput, joinInputs) => {
            return Cell.fromJoinInfo(joinInputs, joinOutput);
        })).concat(_.map(splits, (splitOutputs, splitInput) => {
            return Cell.fromSplitInfo(splitInput, splitOutputs);
        }));
    }

    // search through all the ports to find all of the wires
    public createWires() {
        const layoutProps = Skin.getProperties();
        const ridersByNet: NameToPorts = {};
        const driversByNet: NameToPorts = {};
        const lateralsByNet: NameToPorts = {};
        this.nodes.forEach((n) => {
            n.collectPortsByDirection(
                ridersByNet,
                driversByNet,
                lateralsByNet,
                layoutProps.genericsLaterals as boolean);
        });
        // list of unique nets
        const nets = removeDups(_.keys(ridersByNet).concat(_.keys(driversByNet)).concat(_.keys(lateralsByNet)));
        const wires: Wire[] = nets.map((net) => {
            const drivers: FlatPort[] = driversByNet[net] || [];
            const riders: FlatPort[] = ridersByNet[net] || [];
            const laterals: FlatPort[] = lateralsByNet[net] || [];
            const wire: Wire = { netName: net, drivers, riders, laterals};
            drivers.concat(riders).concat(laterals).forEach((port) => {
                port.wire = wire;
            });
            return wire;
        });
        this.wires = wires;
    }
}

// returns a string that represents the values of the array of integers
// [1, 2, 3] -> ',1,2,3,'
export function arrayToBitstring(bitArray: number[]): string {
    let ret: string = '';
    bitArray.forEach((bit: number) => {
        const sbit = String(bit);
        if (ret === '') {
            ret = sbit;
        } else {
            ret += ',' + sbit;
        }
    });
    return ',' + ret + ',';
}

// returns whether needle is a substring of haystack
function arrayContains(needle: string, haystack: string | string[]): boolean {
    return (haystack.indexOf(needle) > -1);
}

// returns the index of the string that contains a substring
// given arrhaystack, an array of strings
function indexOfContains(needle: string, arrhaystack: string[]): number {
    return _.findIndex(arrhaystack, (haystack: string) => {
        return arrayContains(needle, haystack);
    });
}

interface SplitJoin {
    [portName: string]: string[];
}

export function addToDefaultDict(dict: any, key: string, value: any): void {
    if (dict[key] === undefined) {
        dict[key] = [value];
    } else {
        dict[key].push(value);
    }
}

// string (for labels), that represents an index
// or range of indices.
function getIndicesString(bitstring: string,
                          query: string,
                          start: number): string {
    const splitStart: number = _.max([bitstring.indexOf(query), start]);
    const startIndex: number = bitstring.substring(0, splitStart).split(',').length - 1;
    const endIndex: number = startIndex + query.split(',').length - 3;

    if (startIndex === endIndex) {
        return String(startIndex);
    } else {
        return String(startIndex) + ':' + String(endIndex);
    }
}

// gather splits and joins
function gather(inputs: string[],  // all inputs
                outputs: string[], // all outputs
                toSolve: string, // an input array we are trying to solve
                start: number,   // index of toSolve to start from
                end: number,     // index of toSolve to end at
                splits: SplitJoin,  // container collecting the splits
                joins: SplitJoin): void {  // container collecting the joins
    // remove myself from outputs list if present
    const outputIndex: number = outputs.indexOf(toSolve);
    if (outputIndex !== -1) {
        outputs.splice(outputIndex, 1);
    }

    // A loop, since a recursion runs out of stack with wide buses
    while (start < toSolve.length && end - start >= 2) {
        const query: string = toSolve.slice(start, end);
        const isPerfectMatch: boolean = arrayContains(query, inputs);
        const index: number = isPerfectMatch ? -1 : indexOfContains(query, inputs);
        const isOutputMatch: boolean = !isPerfectMatch && index === -1 && indexOfContains(query, outputs) !== -1;
        // a single signal that nothing drives gets an open pin
        const isSingle: boolean = query.lastIndexOf(',', query.length - 2) === 0;

        if (!isPerfectMatch && index === -1 && !isOutputMatch && !isSingle) {
            // try without the last signal
            end = start + query.slice(0, -1).lastIndexOf(',') + 1;
            continue;
        }
        if (query !== toSolve) {
            addToDefaultDict(joins, toSolve, getIndicesString(toSolve, query, start));
        }
        if (index !== -1) {
            // found a split, we can match to this now
            addToDefaultDict(splits, inputs[index], getIndicesString(inputs[index], query, 0));
            inputs.push(query);
        } else if (isOutputMatch) {
            // gather without outputs
            gather(inputs, [], query, 0, query.length, splits, joins);
            inputs.push(query);
        }
        // go on with the signals after the match
        start = end - 1;
        end = toSolve.length;
    }
}

// Buses that share a part of their signals (tristate buses, pads) are connected
// through a split at each of them
function splitSharedDrivers(drivers: string[], splits: SplitJoin): void {
    const driversBySignal: { [signal: string]: string[] } = {};
    drivers.forEach((driver) => {
        removeDups(driver.slice(1, -1).split(',')).forEach((signal) => {
            addToDefaultDict(driversBySignal, signal, driver);
        });
    });
    const done: StringToBool = {};
    _.forEach(driversBySignal, (sharing) => {
        sharing.slice(1).forEach((other) => {
            const first = sharing[0];
            if (done[first + other]) {
                return;
            }
            done[first + other] = true;
            const a = first.slice(1, -1).split(',');
            const b = other.slice(1, -1).split(',');
            for (let i = 0; i < a.length; i++) {
                const j = b.indexOf(a[i]);
                let length = 0;
                while (j >= 0 && i + length < a.length && j + length < b.length && a[i + length] === b[j + length]) {
                    length++;
                }
                if (length === 0) {
                    continue;
                }
                const shared = ',' + a.slice(i, i + length).join() + ',';
                [first, other].filter((driver) => driver !== shared).forEach((driver) => {
                    const label = getIndicesString(driver, shared, 0);
                    if (!_.includes(splits[driver], label)) {
                        addToDefaultDict(splits, driver, label);
                    }
                });
                i += length - 1;
            }
        });
    });
}

export interface NameToPorts {
    [netName: string]: FlatPort[];
}

interface StringToBool {
    [s: string]: boolean;
}

export function removeDups(inStrs: string[]): string[] {
    const map: StringToBool = {};
    inStrs.forEach((str) => {
        map[str] = true;
    });
    return _.keys(map);
}
