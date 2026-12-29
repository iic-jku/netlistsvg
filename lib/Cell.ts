import { NameToPorts, addToDefaultDict } from './FlatModule';
import Yosys from './YosysModel';
import Skin from './Skin';
import {Port} from './Port';
import _ = require('lodash');
import { ElkModel } from './elkGraph';
import clone = require('clone');
import onml = require('onml');

interface BoxInfo {
    title: string;
    name: string;
    clocks: { [pin: string]: boolean };
    inverted: { [pin: string]: boolean };
    /** more texts below the name, such as parameters */
    lines: string[];
}

/** the drawing of a submodule inside of the box of its instance */
export interface Inner {
    width: number;
    height: number;
    content: onml.Element[];
    /** height of the pins, which are at the ports of the submodule */
    pins: { [pin: string]: number };
}

// height of the text above and below a box, and distance of its pins
const boxTop = 14;
const pinPitch = 16;
const lineHeight = 11;

// The letters in the names of the Yosys gates, such as $_DFFE_PN0P_, are the
// polarities of these pins. Digits are reset values.
const gatePins = {
    ALDFF: 'CL', ALDFFE: 'CLE', DFF: 'CR', DFFE: 'CRE', DFFSR: 'CSR', DFFSRE: 'CSRE',
    DLATCH: 'ER', DLATCHSR: 'ESR', SDFF: 'CR', SDFFCE: 'CRE', SDFFE: 'CRE', SR: 'SR',
};

function getBoxInfo(yCell: Yosys.Cell, type: string, name: string, withParameters: boolean): BoxInfo {
    const parameters = yCell.parameters || {};
    // $paramod\\name\\WIDTH=8 and $paramod$hash\\name are the module "name"
    const paramod = /^\$paramod[^\\]*\\([^\\]+)/.exec(type);
    const gate = /^\$_([A-Z]+)_([NP01]+)_$/.exec(type);
    const box: BoxInfo = { title: type.replace(/^\$/, ''), name: '', clocks: {}, inverted: {}, lines: [] };
    const isFlipFlop = /^\$_?(s|a|al)?dff/i.test(type);
    if (paramod) {
        box.title = paramod[1];
    } else if (isFlipFlop) {
        box.title = 'DFF';
    } else if (/^\$_?(ad|d)latch/i.test(type)) {
        box.title = 'LATCH';
    } else if (/^\$mem(_v2)?$/.test(type)) {
        box.title = 'MEM';
    }
    if (!yCell.hide_name && name[0] !== '$') {
        box.name = name;
    }
    // symbols of analog netlists have a value
    if (yCell.attributes && yCell.attributes.value) {
        box.lines.push(String(yCell.attributes.value));
    }
    if (withParameters) {
        _.forEach(yCell.parameters, (value, key) => box.lines.push(`${key} = ${formatParameter(value)}`));
    }
    // only the cells of Yosys have known pins
    if (type[0] !== '$' || paramod) {
        return box;
    }
    _.keys(yCell.connections).forEach((pin) => {
        const isUsed = !isZero(parameters[pin + '_ENABLE']);
        box.clocks[pin] = isUsed && (/CLK$/.test(pin) || (isFlipFlop && pin === 'C'));
        box.inverted[pin] = isUsed && isZero(parameters[pin + '_POLARITY']);
    });
    if (gate && gatePins[gate[1]]) {
        const levels = gate[2].replace(/[01]/g, '');
        let pins: string = gatePins[gate[1]];
        if (gate[1] === 'DFFE' && levels.length === 2) {
            pins = 'CE';
        }
        levels.split('').forEach((level, i) => {
            box.inverted[pins[i]] = level === 'N';
        });
    }
    return box;
}

// Yosys writes parameters as a string of bits, old versions as a number
function isZero(value: any): boolean {
    return value !== undefined && /^0+$/.test(String(value));
}

function formatParameter(value: any): string {
    let text = String(value).trim();
    if (/^[01]{8,}$/.test(text)) {
        text = BigInt('0b' + text).toString();
    }
    return text.length > 24 ? text.slice(0, 21) + '...' : text;
}

// bits, the most significant one first, as Verilog constant
function formatConstant(bits: string): string {
    if (bits.length === 1) {
        return bits;
    }
    if (/^x+$/.test(bits) || /^z+$/.test(bits)) {
        return bits.length + '\'h' + bits[0];
    }
    if (/[xz]/.test(bits)) {
        return bits.length + '\'b' + bits;
    }
    let hex = '';
    for (let end = bits.length; end > 0; end -= 4) {
        hex = parseInt(bits.slice(Math.max(0, end - 4), end), 2).toString(16) + hex;
    }
    return bits.length + '\'h' + (hex.replace(/^0+/, '') || '0');
}

export default class Cell {
    /**
     * creates a Cell from a Yosys Port
     * @param yPort the Yosys Port with our port data
     * @param name the name of the port
     */
    public static fromPort(yPort: Yosys.ExtPort, name: string): Cell {
        const isInput: boolean = yPort.direction === Yosys.Direction.Input;
        if (isInput) {
            return new Cell(name, '$_inputExt_', [], [new Port('Y', yPort.bits)], {});
        }
        return new Cell(name, '$_outputExt_', [new Port('A', yPort.bits)], [], {});
    }

    public static fromYosysCell(yCell: Yosys.Cell, name: string, withParameters: boolean = false) {
        const originalType = yCell.type;
        this.setAlternateCellType(yCell);
        const template = Skin.findSkinType(yCell.type);
        const aliases = Skin.getPinAliases(template);
        if (_.some(yCell.connections, (c, pin) => pin in aliases)) {
            yCell.connections = _.mapKeys(yCell.connections, (c, pin) => aliases[pin] || pin);
            yCell.port_directions = _.mapKeys(yCell.port_directions, (c, pin) => aliases[pin] || pin);
        }
        const templateInputPids = Skin.getInputPids(template);
        const templateOutputPids = Skin.getOutputPids(template);
        const ports: Port[] = _.map(yCell.connections, (conn, portName) => {
            return new Port(portName, conn);
        });
        let inputPorts = ports.filter((port) => port.keyIn(templateInputPids));
        let outputPorts = ports.filter((port) => port.keyIn(templateOutputPids));
        if (inputPorts.length + outputPorts.length !== ports.length) {
            const inputPids: string[] = Yosys.getInputPortPids(yCell);
            const outputPids: string[] = Yosys.getOutputPortPids(yCell);
            inputPorts = ports.filter((port) => port.keyIn(inputPids));
            outputPorts = ports.filter((port) => port.keyIn(outputPids));
        }
        const cell = new Cell(name, yCell.type, inputPorts, outputPorts, yCell.attributes);
        cell.fused = yCell.fused;
        cell.box = getBoxInfo(yCell, originalType, name, withParameters);
        return cell;
    }

    public static fromConstantInfo(name: string, constants: number[]): Cell {
        // the signal numbers are unique, the value is not
        const cell = new Cell('$const$' + constants[0], '$_constant_', [], [new Port('Y', constants)], {});
        cell.constant = formatConstant(name);
        return cell;
    }

    /** the name of a net in place of a wire to its other pins */
    public static fromNetLabel(text: string, signals: number[], isDriver: boolean): Cell {
        const port = new Port(isDriver ? 'A' : 'Y', signals);
        const cell = new Cell('$label$' + signals[0], isDriver ? '$_netLabel_' : '$_constant_',
            isDriver ? [port] : [], isDriver ? [] : [port], {});
        cell.constant = text;
        cell.isLabel = true;
        return cell;
    }

    /**
     * creates a join cell
     * @param target string name of net (starts and ends with and delimited by commas)
     * @param sources list of index strings (one number, or two numbers separated by a colon)
     */
    public static fromJoinInfo(target: string, sources: string[]): Cell {
        const signalStrs: string[] = target.slice(1, -1).split(',');
        const signals: number[] = signalStrs.map((ss) =>  Number(ss));
        const joinOutPorts: Port[] = [new Port('Y', signals)];
        const inPorts: Port[] = sources.map((name) => {
            return new Port(name, getBits(signals, name));
        });
        return new Cell('$join$' + target, '$_join_', inPorts, joinOutPorts, {});
    }

    /**
     * creates a split cell
     * @param source string name of net (starts and ends with and delimited by commas)
     * @param targets list of index strings (one number, or two numbers separated by a colon)
     */
    public static fromSplitInfo(source: string, targets: string[]): Cell {
        // turn string into array of signal names
        const sigStrs: string[] = source.slice(1, -1).split(',');
        // convert the signals into actual numbers
        // after running constant pass, all signals should be numbers
        const signals: Yosys.Signals = sigStrs.map((s) => Number(s));
        const inPorts: Port[] = [new Port('A', signals)];
        const splitOutPorts: Port[] = targets.map((name) => {
            const sigs: Yosys.Signals = getBits(signals, name);
            return new Port(name, sigs);
        });
        return new Cell('$split$' + source, '$_split_', inPorts, splitOutPorts, {});
    }

    // Set cells to alternate types/tags based on their parameters
    private static setAlternateCellType(yCell: Yosys.Cell) {
        if ('parameters' in yCell) {
            // if it has a WIDTH parameter greater than one
            // and doesn't have an address parameter (not a memory cell)
            if ('WIDTH' in yCell.parameters &&
                yCell.parameters.WIDTH > 1 &&
                !('ADDR' in yCell.parameters)) {
                // turn into a bus version
                yCell.type = yCell.type + '-bus';
            }
        }
    }

    public inner: Inner;
    /** pins that have to be at the border of the drawing, for an inner drawing */
    public layerConstraint: string;
    protected fused: string;
    protected isLabel: boolean = false;
    protected box: BoxInfo;
    protected constant: string;
    protected key: string;
    protected type: string;
    protected inputPorts: Port[];
    protected outputPorts: Port[];
    protected attributes: Yosys.CellAttributes;

    constructor(key: string,
                type: string,
                inputPorts: Port[],
                outputPorts: Port[],
                attributes: Yosys.CellAttributes) {
        this.key = key;
        this.type = type;
        this.inputPorts = inputPorts;
        this.outputPorts = outputPorts;
        this.attributes = attributes || {};
        inputPorts.forEach((ip) => {
            ip.parentNode = this;
        });
        outputPorts.forEach((op) => {
            op.parentNode = this;
        });
    }

    public get Type(): string {
        return this.type;
    }

    public get Key(): string {
        return this.key;
    }

    public get InputPorts(): Port[] {
        return this.inputPorts;
    }

    public get OutputPorts(): Port[] {
        return this.outputPorts;
    }

    public maxPortVal(atLeast: number): number {
        // nets without a driver appear only at the inputs
        const maxVal: number = _.max(this.inputPorts.concat(this.outputPorts).map((p) => p.maxVal()));
        return _.max([maxVal, atLeast]);
    }

    public findConstants(maxNum: number,
                         constantCollector: Cell[]): number {
        this.inputPorts.forEach((ip) => {
            maxNum = ip.findConstants(maxNum, constantCollector);
        });
        return maxNum;
    }

    public inputPortVals(): string[] {
        return this.inputPorts.map((port) => port.valString());
    }

    public outputPortVals(): string[] {
        return this.outputPorts.map((port) => port.valString());
    }

    public collectPortsByDirection(ridersByNet: NameToPorts,
                                   driversByNet: NameToPorts,
                                   lateralsByNet: NameToPorts,
                                   genericsLaterals: boolean): void {
        const template = Skin.findSkinType(this.type);
        const lateralPids = Skin.getLateralPortPids(template);
        // find all ports connected to the same net
        this.inputPorts.forEach((port) => {
            const isLateral = port.keyIn(lateralPids);
            if (isLateral || (template[1]['s:type'] === 'generic' && genericsLaterals)) {
                addToDefaultDict(lateralsByNet, port.valString(), port);
            } else {
                addToDefaultDict(ridersByNet, port.valString(), port);
            }
        });
        this.outputPorts.forEach((port) => {
            const isLateral = port.keyIn(lateralPids);
            if (isLateral || (template[1]['s:type'] === 'generic' && genericsLaterals)) {
                addToDefaultDict(lateralsByNet, port.valString(), port);
            } else {
                addToDefaultDict(driversByNet, port.valString(), port);
            }
        });
    }

    public getValueAttribute(): string {
        if (this.attributes && this.attributes.value) {
            return this.attributes.value;
        }
        return null;
    }

    public getTemplate(): any {
        return Skin.findSkinType(this.type);
    }

    public buildElkChild(): ElkModel.Cell {
        const template = this.getTemplate();
        const type: string = template[1]['s:type'];
        const layoutAttrs = { 'org.eclipse.elk.portConstraints': 'FIXED_POS' };
        if (this.layerConstraint) {
            layoutAttrs['org.eclipse.elk.layered.layering.layerConstraint'] = this.layerConstraint;
        }
        let fixedPosX = null;
        let fixedPosY = null;
        for (const attr in this.attributes) {
            if (attr.startsWith('org.eclipse.elk')) {
                if (attr === 'org.eclipse.elk.x') {
                    fixedPosX = this.attributes[attr];
                    continue;
                }
                if (attr === 'org.eclipse.elk.y') {
                    fixedPosY = this.attributes[attr];
                    continue;
                }
                layoutAttrs[attr] = this.attributes[attr];
            }
        }
        if (this.fused || this.type === '$_netLabel_') {
            return this.buildFused(layoutAttrs);
        }
        if (type === 'generic' && template[1]['s:autosize']) {
            return this.buildBox(layoutAttrs, fixedPosX, fixedPosY);
        }
        if (type === 'join' ||
            type === 'split' ||
            type === 'generic') {
            const inTemplates: any[] = Skin.getPortsWithPrefix(template, 'in');
            const outTemplates: any[] = Skin.getPortsWithPrefix(template, 'out');
            const inPorts = this.inputPorts.map((ip, i) =>
                ip.getGenericElkPort(i, inTemplates, 'in'));
            const outPorts = this.outputPorts.map((op, i) =>
                op.getGenericElkPort(i, outTemplates, 'out'));
            const cell: ElkModel.Cell = {
                id: this.key,
                width: Number(template[1]['s:width']),
                height: Number(this.getGenericHeight()),
                ports: inPorts.concat(outPorts),
                layoutOptions: layoutAttrs,
                labels: [],
            };
            if (fixedPosX) {
                cell.x = fixedPosX;
            }
            if (fixedPosY) {
                cell.y = fixedPosY;
            }
            this.addLabels(template, cell);
            return cell;
        }
        const ports: ElkModel.Port[] = Skin.getPortsWithPrefix(template, '').map((tp) => {
            return {
                id: this.key + '.' + tp[1]['s:pid'],
                width: 0,
                height: 0,
                x: Number(tp[1]['s:x']),
                y: Number(tp[1]['s:y']),
            };
        });
        let nodeWidth: number = Number(template[1]['s:width']);
        if (this.type === '$_constant_' && template[1]['s:autosize']) {
            nodeWidth = 6 * this.constant.length + 4;
            ports[0].x = nodeWidth;
        }
        const ret: ElkModel.Cell = {
            id: this.key,
            width: nodeWidth,
            height: Number(template[1]['s:height']),
            ports,
            layoutOptions: layoutAttrs,
            labels: [],
        };
        if (fixedPosX) {
            ret.x = fixedPosX;
        }
        if (fixedPosY) {
            ret.y = fixedPosY;
        }
        this.addLabels(template, ret);
        return ret;
    }

    public render(cell: ElkModel.Cell): onml.Element {
        const template = this.getTemplate();
        if (this.fused || this.type === '$_netLabel_') {
            return this.renderFused(cell);
        }
        if (template[1]['s:type'] === 'generic' && template[1]['s:autosize']) {
            return this.renderBox(cell);
        }
        const tempclone = clone(template);
        for (const label of cell.labels) {
            const labelIDSplit = label.id.split('.');
            const attrName = labelIDSplit[labelIDSplit.length - 1];
            setTextAttribute(tempclone, attrName, label.text);
        }
        for (let i = 2; i < tempclone.length; i++) {
            const node = tempclone[i];
            if (node[0] === 'text' && node[1]['s:attribute']) {
                const attrib = node[1]['s:attribute'];
                if (!(attrib in this.attributes)) {
                    node[2] = '';
                }
            }
        }
        tempclone[1].id = 'cell_' + this.key;
        let originX = cell.x;
        if (this.type === '$_constant_' && template[1]['s:autosize']) {
            // the template ends at the wire, a long value grows to the left
            originX += cell.width - Number(template[1]['s:width']);
        }
        tempclone[1].transform = 'translate(' + originX + ',' + cell.y + ')';
        if (this.type === '$_split_') {
            setGenericSize(tempclone, Number(this.getGenericHeight()));
            const outPorts = Skin.getPortsWithPrefix(template, 'out');
            const gap: number = Number(outPorts[1][1]['s:y']) - Number(outPorts[0][1]['s:y']);
            const startY: number = Number(outPorts[0][1]['s:y']);
            tempclone.pop();
            tempclone.pop();
            this.outputPorts.forEach((op, i) => {
                const portClone = clone(outPorts[0]);
                portClone[portClone.length - 1][2] = op.Key;
                portClone[1].transform = 'translate(' + outPorts[1][1]['s:x'] + ','
                    + (startY + i * gap) + ')';
                tempclone.push(portClone);
            });
        } else if (this.type === '$_join_') {
            setGenericSize(tempclone, Number(this.getGenericHeight()));
            const inPorts = Skin.getPortsWithPrefix(template, 'in');
            const gap: number = Number(inPorts[1][1]['s:y']) - Number(inPorts[0][1]['s:y']);
            const startY: number = Number(inPorts[0][1]['s:y']);
            tempclone.pop();
            tempclone.pop();
            this.inputPorts.forEach((port, i) => {
                const portClone = clone(inPorts[0]);
                portClone[portClone.length - 1][2] = port.Key;
                portClone[1].transform = 'translate(' + inPorts[1][1]['s:x'] + ','
                    + (startY + i * gap) + ')';
                tempclone.push(portClone);
            });
        } else if (template[1]['s:type'] === 'generic') {
            setGenericSize(tempclone, Number(this.getGenericHeight()));
            const inPorts = Skin.getPortsWithPrefix(template, 'in');
            const ingap = Number(inPorts[1][1]['s:y']) - Number(inPorts[0][1]['s:y']);
            const instartY = Number(inPorts[0][1]['s:y']);
            const outPorts = Skin.getPortsWithPrefix(template, 'out');
            const outgap = Number(outPorts[1][1]['s:y']) - Number(outPorts[0][1]['s:y']);
            const outstartY = Number(outPorts[0][1]['s:y']);
            tempclone.pop();
            tempclone.pop();
            tempclone.pop();
            tempclone.pop();
            this.inputPorts.forEach((port, i) => {
                const portClone = clone(inPorts[0]);
                portClone[portClone.length - 1][2] = port.Key;
                portClone[1].transform = 'translate(' + inPorts[1][1]['s:x'] + ','
                    + (instartY + i * ingap) + ')';
                portClone[1].id = 'port_' + port.parentNode.Key + '~' + port.Key;
                tempclone.push(portClone);
            });
            this.outputPorts.forEach((port, i) => {
                const portClone = clone(outPorts[0]);
                portClone[portClone.length - 1][2] = port.Key;
                portClone[1].transform = 'translate(' + outPorts[1][1]['s:x'] + ','
                    + (outstartY + i * outgap) + ')';
                portClone[1].id = 'port_' + port.parentNode.Key + '~' + port.Key;
                tempclone.push(portClone);
            });
            // first child of generic must be a text node.
            tempclone[2][2] = this.type;
        }
        setClass(tempclone, '$cell_id', 'cell_' + this.key + (this.isLabel ? ' netLabel' : ''));
        return tempclone;
    }

    // A generic cell that is as wide as its texts: the type above the box, the
    // instance name below, the pin names inside. The texts above and below belong
    // to the node, so that no wire runs through them.
    private buildBox(layoutOptions, x: number, y: number): ElkModel.Cell {
        const pinWidth = (ports: Port[]) => _.max(ports.map((p) => 6 * p.Key.length).concat(0));
        const inner = this.inner;
        const lines = this.box.lines;
        const width = Math.max(
            inner ? inner.width : 0,
            ...lines.map((line) => 5.5 * line.length),
            pinWidth(this.inputPorts) + pinWidth(this.outputPorts) + 28,
            7 * Math.max(this.box.title.length, this.box.name.length));
        const toElk = (ports: Port[], side: number) => ports.map((p, i) => ({
            id: this.key + '.' + p.Key,
            width: 0,
            height: 0,
            // an inversion bubble is outside of the box
            x: side + (this.box.inverted[p.Key] ? (side === 0 ? -5 : 5) : 0),
            y: boxTop + (inner && p.Key in inner.pins ? inner.pins[p.Key] : pinPitch * (i + 0.75)),
        }));
        const cell: ElkModel.Cell = {
            id: this.key,
            width,
            height: boxTop + this.getBoxHeight(),
            ports: toElk(this.inputPorts, 0).concat(toElk(this.outputPorts, width)),
            layoutOptions,
            labels: [],
        };
        if (x) {
            cell.x = x;
        }
        if (y) {
            cell.y = y;
        }
        return cell;
    }

    private renderBox(cell: ElkModel.Cell): onml.Element {
        const cls = ' cell_' + this.key;
        const below = (this.box.name ? boxTop : 0) + lineHeight * this.box.lines.length;
        const height = cell.height - boxTop - below;
        const svg: any[] = ['g', {
            'id': 'cell_' + this.key,
            's:type': 'generic',
            'transform': 'translate(' + cell.x + ',' + cell.y + ')',
        },
            ['text', { x: cell.width / 2, y: boxTop - 4, class: 'boxTitle' + cls }, this.box.title],
            ['rect', { y: boxTop, width: cell.width, height, class: 'box' + cls }],
        ];
        if (this.box.name) {
            svg.push(['text', { x: cell.width / 2, y: boxTop + height + 11, class: 'boxName' + cls }, this.box.name]);
        }
        this.box.lines.forEach((line, i) => {
            const y = cell.height - 3 - lineHeight * (this.box.lines.length - 1 - i);
            svg.push(['text', { x: cell.width / 2, y, class: 'boxLine' + cls }, line]);
        });
        if (this.inner) {
            const x = (cell.width - this.inner.width) / 2;
            svg.push(['g', { transform: `translate(${x},${boxTop})` }, ...this.inner.content]);
        }
        this.inputPorts.concat(this.outputPorts).forEach((port, i) => {
            const isInput = i < this.inputPorts.length;
            const elkPort = _.find(cell.ports, (p) => p.id === this.key + '.' + port.Key);
            const pin: any[] = ['g', {
                'id': 'port_' + this.key + '~' + port.Key,
                's:pid': port.Key,
                's:x': elkPort.x,
                's:y': elkPort.y,
                'transform': 'translate(' + (isInput ? 0 : cell.width) + ',' + elkPort.y + ')',
            }];
            if (this.box.inverted[port.Key]) {
                pin.push(['circle', { cx: isInput ? -2.5 : 2.5, cy: 0, r: 2.5, class: cls.trim() }]);
            }
            const isClock = isInput && this.box.clocks[port.Key];
            if (isClock) {
                pin.push(['path', { d: 'M0,-4 L7,0 L0,4', class: cls.trim() }]);
            }
            if (this.inner && port.Key in this.inner.pins) {
                // the port inside of the box has the name
                const gap = (cell.width - this.inner.width) / 2;
                if (gap > 0) {
                    pin.push(['line', { x1: 0, y1: 0, x2: isInput ? gap : -gap, y2: 0, class: cls.trim() }]);
                }
                svg.push(pin);
                return;
            }
            pin.push(['text', {
                x: isInput ? (isClock ? 10 : 4) : -4,
                y: 3,
                class: (isInput ? 'pinIn' : 'pinOut') + cls,
            }, port.Key]);
            svg.push(pin);
        });
        return svg as onml.Element;
    }

    private getBoxHeight(): number {
        const pins = Math.max(this.inputPorts.length, this.outputPorts.length, 1);
        const body = this.inner ? Math.max(this.inner.height, pinPitch * (pins + 0.5)) : pinPitch * (pins + 0.5);
        return body + (this.box.name ? boxTop : 0) + lineHeight * this.box.lines.length;
    }

    // An operator with its constant, or the name of a net at its driver
    private buildFused(layoutOptions): ElkModel.Cell {
        const isLabel = this.type === '$_netLabel_';
        const text = isLabel ? this.constant : this.fused;
        const width = isLabel ? 6 * text.length + 4 : Math.max(25, 6 * text.length + 14);
        const height = isLabel ? 12 : 25;
        const toElk = (port: Port, x: number) =>
            ({ id: this.key + '.' + port.Key, width: 0, height: 0, x, y: height / 2 });
        return {
            id: this.key, width, height, layoutOptions, labels: [],
            ports: this.inputPorts.map((p) => toElk(p, 0)).concat(this.outputPorts.map((p) => toElk(p, width))),
        };
    }

    private renderFused(cell: ElkModel.Cell): onml.Element {
        const cls = 'cell_' + this.key;
        const isLabel = this.type === '$_netLabel_';
        const attributes = {
            'id': cls, 's:type': isLabel ? 'netLabel' : 'fused', 'transform': `translate(${cell.x},${cell.y})`,
        };
        const pins: any[] = cell.ports.map((port) =>
            ['g', { 's:pid': port.id.slice(this.key.length + 1), 's:x': port.x, 's:y': port.y }]);
        if (isLabel) {
            return ['g', attributes as any,
                ['text', { x: 3, y: 9, class: 'netLabel ' + cls }, this.constant], ...pins] as any;
        }
        return ['g', attributes as any,
            ['rect', { width: cell.width, height: cell.height, rx: 12.5, class: cls }],
            ['text', { x: cell.width / 2, y: 16, class: 'boxText ' + cls }, this.fused], ...pins] as any;
    }

    private addLabels(template, cell: ElkModel.Cell) {
        onml.traverse(template, {
            enter: (node) => {
                if (node.name === 'text' && node.attr['s:attribute']) {
                    const attrName = node.attr['s:attribute'];
                    let newString;
                    if (attrName === 'ref' || attrName === 'id') {
                        if (this.type === '$_constant_') {
                            newString = this.constant;
                        } else {
                            newString = this.key;
                        }
                        this.attributes[attrName] = newString;
                    } else if (attrName in this.attributes) {
                        newString = this.attributes[attrName];
                    } else {
                        return;
                    }
                    newString = String(newString);
                    const labelWidth = 6 * newString.length;
                    let labelX = Number(node.attr.x);
                    if (/\bnodelabel\b/.test(node.attr.class)) {
                        // centered, ELK needs the left end or the text is cut off at the border
                        labelX -= labelWidth / 2;
                    } else if (this.type === '$_constant_' && template[1]['s:autosize']) {
                        labelX = 2;
                    }
                    cell.labels.push({
                        id: this.key + '.label.' + attrName,
                        text: newString,
                        x: labelX,
                        y: node.attr.y - 6,
                        height: 11,
                        width: labelWidth,
                    });
                }
            },
        });
    }

    private getGenericHeight() {
        const template = this.getTemplate();
        const inPorts = Skin.getPortsWithPrefix(template, 'in');
        const outPorts = Skin.getPortsWithPrefix(template, 'out');
        if (this.inputPorts.length > this.outputPorts.length) {
            const gap = Number(inPorts[1][1]['s:y']) - Number(inPorts[0][1]['s:y']);
            return Number(template[1]['s:height']) + gap * (this.inputPorts.length - 2);
        }
        if (outPorts.length > 1) {
            const gap = Number(outPorts[1][1]['s:y']) - Number(outPorts[0][1]['s:y']);
            return Number(template[1]['s:height']) + gap * (this.outputPorts.length - 2);
        }
        return Number(template[1]['s:height']);
    }

}

function setGenericSize(tempclone, height) {
    onml.traverse(tempclone, {
        enter: (node) => {
            if (node.name === 'rect' && node.attr['s:generic'] === 'body') {
                node.attr.height = height;
            }
        },
    });
}

function setTextAttribute(tempclone, attribute, value) {
    onml.traverse(tempclone, {
        enter: (node) => {
            if (node.name === 'text' && node.attr['s:attribute'] === attribute) {
                node.full[2] = value;
            }
        },
    });
}

function setClass(tempclone, searchKey, className) {
    onml.traverse(tempclone, {
        enter: (node) => {
            const currentClass: string = node.attr.class;
            if (currentClass && currentClass.includes(searchKey)) {
                node.attr.class = currentClass.replace(searchKey, className);
            }
        },
    });
}

function getBits(signals: Yosys.Signals, indicesString: string): Yosys.Signals {
    const index = indicesString.indexOf(':');
    // is it the whole thing?
    if (index === -1) {
        return [signals[Number(indicesString)]];
    } else {
        const start = indicesString.slice(0, index);
        const end = indicesString.slice(index + 1);
        const slice = signals.slice(Number(start), Number(end) + 1);
        return slice;
    }
}
