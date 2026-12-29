import Cell from './Cell';
import Yosys from './YosysModel';
import _ = require('lodash');
import { ElkModel } from './elkGraph';

export class Port {
    public parentNode?: Cell;
    private key: string;
    private value: number[] | Yosys.Signals;

    constructor(key: string, value: number[] | Yosys.Signals) {
        this.key = key;
        this.value = value;
    }

    public get Key() {
        return this.key;
    }

    public keyIn(pids: string[]): boolean {
        return _.includes(pids, this.key);
    }

    public maxVal() {
        return _.max(_.map(this.value, (v) => Number(v)));
    }

    public signals(): number[] | Yosys.Signals {
        return this.value;
    }

    public valString() {
        return ',' + this.value.join() + ',';
    }

    public findConstants(maxNum: number,
                         constantCollector: Cell[]): number {
        let constNameCollector = '';
        let constNumCollector: number[] = [];
        const portSigs: Yosys.Signals = this.value;
        portSigs.forEach((portSig, portSigIndex) => {
            // is constant?
            if (portSig === '0' || portSig === '1' || portSig === 'x' || portSig === 'z') {
            maxNum += 1;
            constNameCollector += portSig;
            // replace the constant with new signal num
            portSigs[portSigIndex] = maxNum;
            constNumCollector.push(maxNum);
            // string of constants ended before end of p.value
            } else if (constNumCollector.length > 0) {
                this.assignConstant(
                    constNameCollector,
                    constNumCollector,
                    constantCollector);
                // reset name and num collectors
                constNameCollector = '';
                constNumCollector = [];
            }
        });
        if (constNumCollector.length > 0) {
            this.assignConstant(
                constNameCollector,
                constNumCollector,
                constantCollector);
        }
        return maxNum;
    }

    // Replaces the bits in this set by new signals and returns the runs of them, each
    // as the old and the new signals
    public cutSignals(cut: Set<number>, maxNum: number): { from: number[], to: number[] }[] {
        const runs: { from: number[], to: number[] }[] = [];
        let isRun = false;
        const signals = this.value as any[];
        signals.forEach((signal, i) => {
            if (!cut.has(signal)) {
                isRun = false;
                return;
            }
            if (!isRun) {
                runs.push({ from: [], to: [] });
                isRun = true;
            }
            maxNum += 1;
            _.last(runs).from.push(signal);
            _.last(runs).to.push(maxNum);
            signals[i] = maxNum;
        });
        return runs;
    }

    public getGenericElkPort(
        index: number,
        templatePorts: any[],
        dir: string,
    ): ElkModel.Port {
        const nkey = this.parentNode.Key;
        const type = this.parentNode.getTemplate()[1]['s:type'];
        // ELK derives the side of a pin from its position, and takes the lower pins
        // of a narrow bar for pins at the bottom
        const size = type === 'generic' ? 1 : 0;
        const layoutOptions: ElkModel.LayoutOptions = type === 'generic' ? {} :
            { 'org.eclipse.elk.port.side': dir === 'in' ? 'WEST' : 'EAST' };
        if (index === 0) {
            const ret: ElkModel.Port = {
                id: nkey + '.' + this.key,
                width: size,
                height: size,
                layoutOptions,
                x: Number(templatePorts[0][1]['s:x']),
                y: Number(templatePorts[0][1]['s:y']),
            };

            if ((type === 'generic' || type === 'join') && dir === 'in') {
                ret.labels = [{
                    id: nkey + '.' + this.key + '.label',
                    text: this.key,
                    x: Number(templatePorts[0][2][1].x) - 10,
                    y: Number(templatePorts[0][2][1].y) - 6,
                    width: (6 * this.key.length),
                    height: 11,
                }];
            }

            if ((type === 'generic' || type === 'split') && dir === 'out') {
                ret.labels = [{
                    id: nkey + '.' + this.key + '.label',
                    text: this.key,
                    x: Number(templatePorts[0][2][1].x) - 10,
                    y: Number(templatePorts[0][2][1].y) - 6,
                    width: (6 * this.key.length),
                    height: 11,
                }];
            }
            return ret;
        } else {
            const gap: number = Number(templatePorts[1][1]['s:y']) - Number(templatePorts[0][1]['s:y']);
            const ret: ElkModel.Port = {
                id: nkey + '.' + this.key,
                width: size,
                height: size,
                layoutOptions,
                x: Number(templatePorts[0][1]['s:x']),
                y: (index) * gap + Number(templatePorts[0][1]['s:y']),
            };
            if (type === 'generic') {
                ret.labels = [{
                    id: nkey + '.' + this.key + '.label',
                    text: this.key,
                    x: Number(templatePorts[0][2][1].x) - 10,
                    y: Number(templatePorts[0][2][1].y) - 6,
                    width: (6 * this.key.length),
                    height: 11,
                }];
            }
            return ret;
        }
    }

    private assignConstant(nameCollector: string,
                           constants: number[],
                           constantCollector: Cell[]) {
        // we've been appending to nameCollector, so reverse to get const name
        const constName = nameCollector.split('').reverse().join('');
        // every use gets its own constant, one shared by all needs long wires
        constantCollector.push(Cell.fromConstantInfo(constName, constants));
    }
}
