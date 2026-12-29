// Routes the wires on a grid: few bends and crossings, no wires on top of each other
import { Item, Net, NetPin, Problem } from './place';
import { Pin, Rect, getShape, getTexts, isMos, mainPins, orient, orientRect, textWidth } from './shapes';

export interface Point {
    x: number;
    y: number;
}

export interface Wire {
    net: string;
    from: Point;
    to: Point;
}

/** end of a net with its name: a port, a net label or a rail symbol */
export interface Terminal {
    kind: 'port' | 'label' | 'supply' | 'ground';
    net: string;
    /** where it is connected, and the direction away from there */
    at: Point;
    dx: number;
    dy: number;
}

export interface Rail {
    net: string;
    y: number;
    /** the first and the last pin, and how far the line goes on */
    from: number;
    to: number;
    left: number;
    right: number;
}

export interface Routing {
    /** wires that are not on the grid, for cross-coupled pairs */
    diagonals: Wire[];
    items: Item[];
    wires: Wire[];
    junctions: Point[];
    terminals: Terminal[];
    rails: Rail[];
    /** lower is better */
    cost: number;
    failed: string[];
}

// directions 0..3 are left, right, up and down
const stepX = [-1, 1, 0, 0];
const stepY = [0, 0, -1, 1];
const opposite = [1, 0, 3, 2];
const margin = 14;

const directionOf = (dx: number, dy: number) => dx < 0 ? 0 : dx > 0 ? 1 : dy < 0 ? 2 : 3;

// the searches share their memory, a cell counts only with the number of the present search
let searches = 0;
let buffers: { distance: Int32Array, parent: Int32Array, stamp: Int32Array, done: Int32Array } = null;

function getBuffers(size: number) {
    if (!buffers || buffers.stamp.length < size) {
        buffers = { distance: new Int32Array(size), parent: new Int32Array(size), stamp: new Int32Array(size), done: new Int32Array(size) };
    }
    return buffers;
}

export function route(problem: Problem, items: Item[]): Routing {
    return new Router(problem, items).run();
}

class Router {
    private left: number;
    private top: number;
    private width: number;
    private height: number;
    private blocked: Uint8Array;
    private extra: Uint8Array;
    /** net of the pin in a cell, plus one */
    private pinNet: Int32Array;
    /** per net: cell to the mask of its wires */
    private masks: Map<number, number>[];
    private terminals: Terminal[] = [];
    private rails: Rail[] = [];
    private failed: string[] = [];
    /** wires of the other nets, 15 where two of them cross */
    private foreign: Uint8Array;
    private wireCount: Uint8Array;
    private wireSum: Uint8Array;
    private diagonals: Wire[] = [];
    /** more pins of the nets, which are not at a device */
    private taps = new Map<number, Pin[]>();
    /** ends of the crossed lines, one step away from the pin of the device */
    private tapPins: { k: number, pin: Pin, tap: Pin }[] = [];

    constructor(private problem: Problem, private items: Item[]) {
        const xs = items.map((item) => item.x);
        const ys = items.map((item) => item.y);
        this.left = Math.floor(Math.min(...xs)) - margin;
        this.top = Math.floor(Math.min(...ys)) - margin;
        this.width = Math.ceil(Math.max(...xs)) + margin - this.left + 1;
        this.height = Math.ceil(Math.max(...ys)) + margin - this.top + 1;
        const size = this.width * this.height;
        this.blocked = new Uint8Array(size);
        this.extra = new Uint8Array(size);
        this.pinNet = new Int32Array(size);
        this.foreign = new Uint8Array(size);
        this.wireCount = new Uint8Array(size);
        this.wireSum = new Uint8Array(size);
        this.masks = problem.nets.map(() => new Map());
    }

    public run(): Routing {
        const { nets } = this.problem;
        this.items.forEach((item) => this.block(item));
        nets.forEach((net, k) => net.pins.forEach((p) => {
            const { x, y } = this.pinAt(p);
            const cell = this.cell(x, y);
            this.pinNet[cell] = k + 1;
            this.blocked[cell] = 0;
        }));
        this.crossPairs();
        this.placeRails();
        nets.forEach((net) => {
            if (net.style === 'label') {
                this.labelPins(net, net.pins);
            }
        });
        const routed = nets.map((net, k) => k).filter((k) => nets[k].style === 'wire' && this.pinsOf(k).length > 1);
        const span = (k: number) => {
            const pins = this.pinsOf(k);
            return Math.max(...pins.map((p) => p.x)) - Math.min(...pins.map((p) => p.x))
                + Math.max(...pins.map((p) => p.y)) - Math.min(...pins.map((p) => p.y));
        };
        const order = routed.map((k) => ({ k, s: span(k) })).sort((a, b) => a.s - b.s).map(({ k }) => k);
        order.forEach((k) => {
            this.routeNet(k);
            this.lay(k);
        });
        for (let round = 0; round < 3; round++) {
            order.forEach((k) => {
                this.lift(k);
                const old = this.masks[k];
                const before = this.netCost(k);
                this.masks[k] = new Map();
                this.routeNet(k);
                if (this.netCost(k) > before) {
                    this.masks[k] = old;
                }
                this.lay(k);
            });
        }
        // names at the separate parts in place of a wire that has no way
        const failed = order.filter((k) => !this.isComplete(k));
        failed.forEach((k) => {
            this.failed.push(nets[k].name);
            this.nameParts(k);
        });
        const { length, bends, crossings } = this.collect();
        const { cost: terminalCost } = this.addPorts();
        const all = this.collect();
        // wires through texts, and rails that are not in one line
        let extra = 0;
        this.masks.forEach((mask) => mask.forEach((bits, cell) => extra += this.extra[cell]));
        const cost = length + 5 * bends + 16 * crossings + 80 * this.failed.length + terminalCost + 1.5 * extra
            + 12 * this.rails.length;
        return {
            diagonals: this.diagonals, items: this.items, wires: all.wires, junctions: all.junctions, terminals: this.terminals,
            rails: this.rails, cost, failed: this.failed,
        };
    }

    private cell(x: number, y: number): number {
        return (y - this.top) * this.width + (x - this.left);
    }

    private point(cell: number): Point {
        return { x: cell % this.width + this.left, y: Math.floor(cell / this.width) + this.top };
    }

    private pinAt(p: NetPin): Pin {
        const item = this.items[p.item];
        const pin = orient(getShape(item.device).pins[p.pin], item.o);
        return { ...pin, x: item.x + pin.x, y: item.y + pin.y };
    }

    private pinsOf(k: number): Pin[] {
        return this.problem.nets[k].pins.map((p) => this.pinAt(p)).concat(this.taps.get(k) || []);
    }

    // The gates of a cross-coupled pair are connected with crossed lines
    private crossPairs(): void {
        const { nets, crossed } = this.problem;
        crossed.forEach((pair) => {
            const [a, b] = [this.items[pair.a], this.items[pair.b]].sort((p, q) => p.x - q.x);
            const { control, upper, lower } = mainPins(a.device.kind);
            const source = isMos(a.device.kind) ? 'S' : 'E';
            const drain = source === upper ? lower : upper;
            const at = (item: Item, pin: string): Pin => {
                const p = orient(getShape(item.device).pins[pin], item.o);
                return { ...p, x: p.x + item.x, y: p.y + item.y };
            };
            const [ga, gb, da, db] = [at(a, control), at(b, control), at(a, drain), at(b, drain)];
            const isCross = a.y === b.y && ga.dx > 0 && gb.dx < 0 && gb.x - ga.x >= 4 && da.dy === db.dy && da.dy !== 0;
            const add = (net: string, pin: Pin) => {
                const k = nets.findIndex((n) => n.name === net);
                this.taps.set(k, (this.taps.get(k) || []).concat(pin));
                const cell = this.cell(pin.x, pin.y);
                this.pinNet[cell] = k + 1;
                this.blocked[cell] = 0;
            };
            if (!isCross) {
                add(a.device.pins[control], ga);
                add(b.device.pins[control], gb);
                return;
            }
            const [ta, tb] = [{ ...da, y: da.y + da.dy }, { ...db, y: db.y + db.dy }];
            this.diagonals.push({ net: a.device.pins[control], from: tb, to: ga }, { net: b.device.pins[control], from: ta, to: gb });
            this.fill({ l: ta.x + 1, r: tb.x - 1, t: Math.min(ta.y, ga.y), b: Math.max(ta.y, ga.y) }, 0, 0, this.blocked, 1);
            add(a.device.pins[drain], ta);
            add(b.device.pins[drain], tb);
            const netIndex = (name: string) => nets.findIndex((n) => n.name === name);
            this.tapPins.push({ k: netIndex(a.device.pins[drain]), pin: da, tap: ta }, { k: netIndex(b.device.pins[drain]), pin: db, tap: tb });
        });
    }

    private fill(rect: Rect, x: number, y: number, target: Uint8Array, value: number): void {
        for (let cy = Math.ceil(rect.t + y - 0.01); cy <= rect.b + y + 0.01; cy++) {
            for (let cx = Math.ceil(rect.l + x - 0.01); cx <= rect.r + x + 0.01; cx++) {
                if (cx >= this.left && cy >= this.top && cx < this.left + this.width && cy < this.top + this.height) {
                    target[this.cell(cx, cy)] = value;
                }
            }
        }
    }

    private block(item: Item): void {
        const shape = getShape(item.device);
        const body = orientRect(shape.body, item.o);
        const texts = getTexts(item.device, item.device.name, this.problem.values ? item.device.value : '', item.o);
        // no wire touches the text
        [texts.name, texts.value].filter(Boolean).forEach((text) => {
            const { l, r, t, b } = text.rect;
            this.fill({ l: l - 0.3, r: r + 0.3, t: t - 0.1, b: b + 0.2 }, item.x, item.y, this.extra, 9);
        });
        this.fill({ l: body.l - 1, r: body.r + 1, t: body.t, b: body.b }, item.x, item.y, this.extra, 3);
        this.fill(body, item.x, item.y, this.blocked, 1);
        // the leads between the body and the pins
        Object.keys(shape.pins).forEach((name) => {
            const pin = orient(shape.pins[name], item.o);
            for (let k = 0; k <= 4; k++) {
                const x = pin.x - pin.dx * k;
                const y = pin.y - pin.dy * k;
                if (x >= body.l && x <= body.r && y >= body.t && y <= body.b) {
                    break;
                }
                this.blocked[this.cell(item.x + x, item.y + y)] = 1;
            }
        });
    }

    // ground symbols at every pin, one line for the supply pins in a row
    private placeRails(): void {
        const rows = new Map<number, { x: number, net: string }[]>();
        this.problem.nets.forEach((net) => {
            if (net.style === 'ground') {
                net.pins.forEach((p) => {
                    const pin = this.pinAt(p);
                    this.terminals.push({ kind: 'ground', net: net.name, at: { x: pin.x, y: pin.y }, dx: pin.dx, dy: pin.dy });
                    const x = pin.x + pin.dx * 2;
                    if (pin.dy < 0) {
                        this.fill({ l: pin.x, r: pin.x + 2, t: pin.y - 1, b: pin.y + 1 }, 0, 0, this.blocked, 1);
                    } else {
                        this.fill({ l: Math.min(pin.x, x) - 1, r: Math.max(pin.x, x) + 1, t: pin.y + 1, b: pin.y + 2 }, 0, 0, this.blocked, 1);
                    }
                    if (pin.dx !== 0) {
                        this.fill({ l: Math.min(pin.x, x), r: Math.max(pin.x, x), t: pin.y, b: pin.y }, 0, 0, this.blocked, 1);
                    }
                });
            } else if (net.style === 'supply') {
                net.pins.forEach((p) => {
                    const pin = this.pinAt(p);
                    if (pin.dy < 0) {
                        rows.set(pin.y - 1, (rows.get(pin.y - 1) || []).concat({ x: pin.x, net: net.name }));
                    } else {
                        this.terminals.push({ kind: 'supply', net: net.name, at: { x: pin.x, y: pin.y }, dx: pin.dx, dy: pin.dy });
                        const x = pin.x + pin.dx * 2;
                        const [t, b] = pin.dy > 0 ? [pin.y + 1, pin.y + 2] : [pin.y - 2, pin.y];
                        this.fill({ l: Math.min(pin.x, x) - 1, r: Math.max(pin.x, x) + 1, t, b }, 0, 0, this.blocked, 1);
                    }
                });
            }
        });
        rows.forEach((pins, y) => {
            pins.sort((a, b) => a.x - b.x);
            const lines: Rail[] = [];
            pins.forEach(({ x, net }) => {
                const last = lines[lines.length - 1];
                if (last && last.net === net && this.isFree(last.to + 1, x - 1, y)) {
                    last.to = x;
                } else {
                    // different supplies in a row keep a distance
                    const space = last ? Math.max(0, Math.min(2, Math.floor((x - last.to - 1) / 2))) : 2;
                    if (last) {
                        last.right = space;
                    }
                    lines.push({ net, y, from: x, to: x, left: space, right: 2 });
                }
            });
            lines.forEach((line) => {
                this.rails.push(line);
                this.fill({ l: line.from - line.left, r: line.to + line.right, t: y - 1, b: y }, 0, 0, this.blocked, 1);
            });
        });
    }

    private isFree(from: number, to: number, y: number): boolean {
        for (let x = from; x <= to; x++) {
            const cell = this.cell(x, y);
            if (this.blocked[cell] || this.extra[cell] || this.pinNet[cell]) {
                return false;
            }
        }
        return true;
    }

    private labelPins(net: Net, pins: NetPin[]): void {
        pins.forEach((p) => {
            const pin = this.pinAt(p);
            this.addTerminal('label', net, pin, pin.dx, pin.dy);
        });
    }

    private terminalRect(net: string, at: Point, dx: number, dy: number): Rect {
        const width = textWidth(net) + 1.2;
        return dx !== 0
            ? { l: Math.min(at.x, at.x + dx * width), r: Math.max(at.x, at.x + dx * width), t: at.y - 0.6, b: at.y + 0.6 }
            : { l: at.x - width / 2, r: at.x + width / 2, t: Math.min(at.y, at.y + dy * 1.9), b: Math.max(at.y, at.y + dy * 1.9) };
    }

    private addTerminal(kind: 'port' | 'label', net: Net, at: Point, dx: number, dy: number): void {
        this.terminals.push({ kind, net: net.name, at: { x: at.x, y: at.y }, dx, dy });
        const rect = this.terminalRect(net.name, at, dx, dy);
        // the connected end stays open
        if (dx !== 0) {
            rect[dx < 0 ? 'r' : 'l'] += dx * 0.5;
        } else {
            rect[dy < 0 ? 'b' : 't'] += dy * 0.5;
        }
        this.fill(rect, 0, 0, this.blocked, 1);
    }

    // enters the wires of a net in the grid that the other nets see, or removes them
    private lay(k: number, sign: number = 1): void {
        this.masks[k].forEach((bits, cell) => {
            this.wireCount[cell] += sign;
            this.wireSum[cell] += sign * (bits || 15);
            this.foreign[cell] = this.wireCount[cell] === 0 ? 0 : this.wireCount[cell] === 1 ? this.wireSum[cell] : 15;
        });
    }

    private lift(k: number): void {
        this.lay(k, -1);
    }

    private routeNet(k: number): void {
        const pins = this.pinsOf(k);
        const targets = new Set(pins.map((p) => this.cell(p.x, p.y)));
        const tree = this.masks[k];
        // begin with the pin that is closest to another one
        let start = pins[0];
        let shortest = Infinity;
        pins.forEach((a, i) => pins.forEach((b, j) => {
            const d = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
            if (i !== j && d < shortest) {
                shortest = d;
                start = a;
            }
        }));
        const first = this.cell(start.x, start.y);
        tree.set(first, 0);
        targets.delete(first);
        while (targets.size > 0) {
            const path = this.search(k, (cell) => targets.has(cell) ? 0 : -1);
            if (!path) {
                return;
            }
            this.addPath(tree, path);
            tree.forEach((bits, cell) => targets.delete(cell));
        }
    }

    private isComplete(k: number): boolean {
        return this.pinsOf(k).every((pin) => {
            return this.masks[k].has(this.cell(pin.x, pin.y));
        });
    }

    private addPath(tree: Map<number, number>, path: number[]): void {
        for (let i = 1; i < path.length; i++) {
            const a = this.point(path[i - 1]);
            const b = this.point(path[i]);
            const d = directionOf(b.x - a.x, b.y - a.y);
            tree.set(path[i - 1], (tree.get(path[i - 1]) || 0) | 1 << d);
            tree.set(path[i], (tree.get(path[i]) || 0) | 1 << opposite[d]);
        }
    }

    // Shortest path from the wires of the net to a cell for which accept returns a cost
    private search(k: number, accept: (cell: number, direction: number) => number): number[] | null {
        const { width, height } = this;
        const { distance, parent, stamp, done } = getBuffers(width * height * 4);
        const mark = ++searches;
        const buckets: number[][] = [];
        const push = (state: number, cost: number, from: number) => {
            if (stamp[state] !== mark || cost < distance[state]) {
                stamp[state] = mark;
                distance[state] = cost;
                parent[state] = from;
                (buckets[cost] = buckets[cost] || []).push(state);
            }
        };
        const tree = this.masks[k];
        const foreign = this.foreign;
        const tryStep = (cell: number, d: number, cost: number, from: number) => {
            const x = cell % width + stepX[d];
            const y = Math.floor(cell / width) + stepY[d];
            if (x < 0 || y < 0 || x >= width || y >= height) {
                return;
            }
            const next = y * width + x;
            const pin = this.pinNet[next];
            if (this.blocked[next] || (pin && pin !== k + 1)) {
                return;
            }
            let c = cost + 1 + this.extra[next];
            const other = foreign[next];
            if (other) {
                // only straight across
                if (other !== (d < 2 ? 12 : 3)) {
                    return;
                }
                c += 14;
            } else {
                // not directly beside a parallel wire
                const side = d < 2 ? width : 1;
                const parallel = d < 2 ? 3 : 12;
                if ((foreign[next + side] & parallel) || (foreign[next - side] & parallel)) {
                    c += 2;
                }
            }
            push(next * 4 + d, c, from);
        };
        tree.forEach((bits, cell) => {
            if (foreign[cell]) {
                return;
            }
            const ways = (bits & 1) + (bits >> 1 & 1) + (bits >> 2 & 1) + (bits >> 3 & 1);
            // a branch directly at a pin is hard to see
            const atPin = ways > 0 && this.pinNet[cell] ? 3 : 0;
            for (let d = 0; d < 4; d++) {
                if (!(bits >> d & 1)) {
                    // continue straight, make a corner, a junction, or a crossing with a dot
                    const isStraight = ways === 1 && !atPin && (bits >> opposite[d] & 1);
                    tryStep(cell, d, ways === 0 || isStraight ? 0 : ways === 1 ? 4 + atPin : ways === 2 ? 3 + atPin : 30, -2 - cell);
                }
            }
        });
        for (let cost = 0; cost < buckets.length; cost++) {
            const bucket = buckets[cost];
            if (!bucket) {
                continue;
            }
            for (const state of bucket) {
                if (done[state] === mark || distance[state] !== cost) {
                    continue;
                }
                done[state] = mark;
                const cell = state >> 2;
                const d = state & 3;
                const isCrossing = foreign[cell] !== 0;
                const end = isCrossing ? -1 : accept(cell, d);
                if (end === 0) {
                    const path = [cell];
                    let s = parent[state];
                    while (s >= 0) {
                        path.push(s >> 2);
                        s = parent[s];
                    }
                    path.push(-2 - s);
                    return path.reverse();
                }
                for (let e = 0; e < 4; e++) {
                    if (e === opposite[d] || (isCrossing && e !== d)) {
                        continue;
                    }
                    tryStep(cell, e, cost + (e === d ? 0 : 5), state);
                }
            }
        }
        return null;
    }

    private netCost(k: number): number {
        const { foreign } = this;
        let cost = this.isComplete(k) ? 0 : 1000;
        this.masks[k].forEach((bits, cell) => {
            const ways = (bits & 1) + (bits >> 1 & 1) + (bits >> 2 & 1) + (bits >> 3 & 1);
            cost += ways / 2 + this.extra[cell];
            if (ways === 2 && bits !== 3 && bits !== 12) {
                cost += 5;
            } else if (ways > 2) {
                cost += 3 + (ways === 4 ? 20 : 0);
            }
            cost += foreign[cell] ? 14 : 0;
        });
        return cost;
    }

    // a circle with the name at every port
    private addPorts(): { cost: number } {
        let cost = 0;
        const { nets } = this.problem;
        const ports = nets.map((net, k) => k)
            .filter((k) => nets[k].style === 'wire' && (nets[k].isPort || nets[k].pins.length === 1 || nets[k].isBias)
                && !this.failed.includes(nets[k].name));
        ports.forEach((k) => {
            this.lift(k);
            if (this.masks[k].size === 0) {
                const pin = this.pinAt(nets[k].pins[0]);
                this.masks[k].set(this.cell(pin.x, pin.y), 0);
            }
            cost += this.addName(k, 'port', this.pinAt(nets[k].pins[0]));
            this.lay(k);
        });
        return { cost };
    }

    // every part of a net that is not in one piece gets the name
    private nameParts(k: number): void {
        const net = this.problem.nets[k];
        this.lift(k);
        const parts = [this.masks[k]];
        this.tapPins.filter((t) => t.k === k).forEach(({ pin, tap }) => {
            const cells = [pin, tap].map((p) => this.cell(p.x, p.y));
            const part = parts.find((mask) => cells.some((cell) => mask.has(cell)));
            if (!part) {
                parts.push(new Map());
            }
            this.addPath(part || parts[parts.length - 1], cells);
        });
        this.pinsOf(k).forEach((pin) => {
            const cell = this.cell(pin.x, pin.y);
            if (!parts.some((mask) => mask.has(cell))) {
                parts.push(new Map([[cell, 0]]));
            }
        });
        const all = new Map<number, number>();
        parts.forEach((mask) => {
            this.masks[k] = mask;
            const pin = this.pinsOf(k).find((p) => mask.has(this.cell(p.x, p.y)));
            this.addName(k, net.isPort ? 'port' : 'label', pin);
            mask.forEach((bits, cell) => all.set(cell, (all.get(cell) || 0) | bits));
        });
        this.masks[k] = all;
        this.lay(k);
    }

    // looks for the best place for the name of the net at its present wires
    private addName(k: number, kind: 'port' | 'label', pin: Pin): number {
        const { nets } = this.problem;
        const net = nets[k];
        const xs = Array.from(this.masks[k].keys()).map((cell) => this.point(cell).x);
        let wanted = net.side === 'left' ? 0 : 1;
        const partner = nets.findIndex((n) => n.name === this.problem.partner.get(net.name));
        if (partner >= 0 && partner !== k && nets[partner].pins.length > 0) {
            // both halves of a symmetric circuit point to the outside
            const mean = (list: number[]) => list.reduce((sum, x) => sum + x, 0) / list.length;
            const [own, other] = [k, partner].map((n) => mean(this.pinsOf(n).map((p) => p.x)));
            wanted = own < other ? 0 : own > other ? 1 : wanted;
        }
        const border = wanted === 0 ? Math.min(...xs) : Math.max(...xs);
        // the search has no costs at its end, so collect and compare
        let best: { path: number[], d: number, cost: number } = null;
        for (const d of [0, 1, 2, 3]) {
            const path = this.search(k, (cell, direction) => {
                if (direction !== d) {
                    return -1;
                }
                const at = this.point(cell);
                return this.isTerminalFree(k, at, stepX[d], stepY[d]) ? 0 : -1;
            });
            if (!path) {
                continue;
            }
            const end = this.point(path[path.length - 1]);
            const away = wanted === 0 ? Math.max(0, end.x - border) : Math.max(0, border - end.x);
            const isVertical = d > 1;
            const total = this.pathCost(path) + (d === wanted ? 0 : isVertical ? (net.isBias && net.pins.length > 1 ? 1 : 7) : 9) + 0.7 * away;
            if (!best || total < best.cost) {
                best = { path, d, cost: total };
            }
        }
        if (!best) {
            this.addTerminal(kind, net, pin, pin.dx, pin.dy);
            return 40;
        }
        this.addPath(this.masks[k], best.path);
        this.addTerminal(kind, net, this.point(best.path[best.path.length - 1]), stepX[best.d], stepY[best.d]);
        return best.cost;
    }

    private pathCost(path: number[]): number {
        let cost = path.length;
        for (let i = 2; i < path.length; i++) {
            cost += path[i] - path[i - 1] === path[i - 1] - path[i - 2] ? 0 : 5;
        }
        path.forEach((cell) => cost += this.foreign[cell] ? 14 : 0);
        return cost;
    }

    private isTerminalFree(k: number, at: Point, dx: number, dy: number): boolean {
        const rect = this.terminalRect(this.problem.nets[k].name, at, dx, dy);
        for (let y = Math.floor(rect.t); y <= Math.ceil(rect.b); y++) {
            for (let x = Math.floor(rect.l); x <= Math.ceil(rect.r); x++) {
                if (x < this.left || y < this.top || x >= this.left + this.width || y >= this.top + this.height) {
                    continue;
                }
                const isBehind = dx !== 0 ? (x - at.x) * dx <= 0 : (y - at.y) * dy <= 0;
                const cell = this.cell(x, y);
                if (!isBehind && (this.blocked[cell] || this.extra[cell] > 3 || this.pinNet[cell]
                    || this.foreign[cell] || this.masks[k].has(cell))) {
                    return false;
                }
            }
        }
        return true;
    }

    private collect() {
        const wires: Wire[] = [];
        const junctions: Point[] = [];
        let length = 0;
        let bends = 0;
        const cells = new Map<number, number>();
        this.masks.forEach((mask, k) => {
            const net = this.problem.nets[k].name;
            const pinCount = new Map<number, number>();
            this.problem.nets[k].pins.map((p) => this.pinAt(p)).forEach((pin) => {
                const cell = this.cell(pin.x, pin.y);
                pinCount.set(cell, (pinCount.get(cell) || 0) + 1);
            });
            mask.forEach((bits, cell) => {
                cells.set(cell, (cells.get(cell) || 0) + 1);
                const at = this.point(cell);
                const isTap = this.diagonals.some((wire) => wire.net === net && wire.from.x === at.x && wire.from.y === at.y);
                const ways = (bits & 1) + (bits >> 1 & 1) + (bits >> 2 & 1) + (bits >> 3 & 1);
                const leads = this.pinNet[cell] && !isTap ? pinCount.get(cell) || 0 : 0;
                if (ways + (isTap ? 1 : 0) + leads > 2) {
                    junctions.push(at);
                } else if (ways === 2 && bits !== 3 && bits !== 12) {
                    bends++;
                }
                // a straight run begins where the wire does not come from the left or above
                for (const d of [1, 3]) {
                    if (!(bits >> d & 1) || (bits >> opposite[d] & 1)) {
                        continue;
                    }
                    let end = cell;
                    const step = d === 1 ? 1 : this.width;
                    while (mask.has(end) && (mask.get(end) >> d & 1)) {
                        end += step;
                        length++;
                    }
                    wires.push({ net, from: at, to: this.point(end) });
                }
            });
        });
        const crossings = Array.from(cells.values()).filter((n) => n > 1).length;
        return { wires, junctions, length, bends, crossings };
    }
}

/** removes rows and columns of the grid that only have wires passing through */
export function compact(problem: Problem, routing: Routing): Routing {
    const used = { x: new Set<number>(), y: new Set<number>() };
    const add = (rect: Rect, x: number, y: number) => {
        for (let i = Math.floor(rect.l + x); i <= Math.ceil(rect.r + x); i++) {
            used.x.add(i);
        }
        for (let i = Math.floor(rect.t + y); i <= Math.ceil(rect.b + y); i++) {
            used.y.add(i);
        }
    };
    routing.items.forEach((item) => {
        const shape = getShape(item.device);
        const texts = getTexts(item.device, item.device.name, problem.values ? item.device.value : '', item.o);
        add(orientRect(shape.body, item.o), item.x, item.y);
        [texts.name, texts.value].filter(Boolean).forEach((text) => add(text.rect, item.x, item.y));
        Object.keys(shape.pins).forEach((name) => {
            const pin = orient(shape.pins[name], item.o);
            add({ l: Math.min(0, pin.x), r: Math.max(0, pin.x), t: Math.min(0, pin.y), b: Math.max(0, pin.y) }, item.x, item.y);
        });
    });
    routing.terminals.forEach(({ kind, net, at, dx, dy }) => {
        const width = kind === 'port' || kind === 'label' ? textWidth(net) + 1.5 : 2;
        add(dx !== 0 ? { l: Math.min(0, dx * width), r: Math.max(0, dx * width), t: -1, b: 1 }
            : { l: -width / 2, r: width / 2, t: Math.min(0, 2 * dy), b: Math.max(0, 2 * dy) }, at.x, at.y);
    });
    routing.rails.forEach((rail) => used.y.add(rail.y).add(rail.y - 1));
    routing.diagonals.forEach(({ from, to }) => add({ l: Math.min(from.x, to.x), r: Math.max(from.x, to.x),
        t: Math.min(from.y, to.y), b: Math.max(from.y, to.y) }, 0, 0));
    routing.wires.forEach(({ from, to }) => {
        if (from.x === to.x) {
            used.x.add(from.x);
        } else {
            used.y.add(from.y);
        }
    });
    const makeMap = (set: Set<number>) => {
        const lines = Array.from(set).sort((a, b) => a - b);
        const map = new Map<number, number>();
        lines.forEach((line, i) => map.set(line, i === 0 ? 0 : map.get(lines[i - 1]) + Math.min(2, line - lines[i - 1])));
        return (value: number) => {
            if (map.has(value)) {
                return map.get(value);
            }
            const below = lines.filter((line) => line < value).pop();
            return below === undefined ? value - lines[0] : map.get(below) + Math.min(1, value - below);
        };
    };
    const mapX = makeMap(used.x);
    const mapY = makeMap(used.y);
    const move = (p: Point): Point => ({ x: mapX(p.x), y: mapY(p.y) });
    return {
        ...routing,
        items: routing.items.map((item) => ({ ...item, ...move(item) })),
        wires: routing.wires.map((wire) => ({ ...wire, from: move(wire.from), to: move(wire.to) })),
        diagonals: routing.diagonals.map((wire) => ({ ...wire, from: move(wire.from), to: move(wire.to) })),
        junctions: routing.junctions.map(move),
        terminals: routing.terminals.map((terminal) => ({ ...terminal, at: move(terminal.at) })),
        rails: routing.rails.map((rail) => ({ ...rail, y: mapY(rail.y), from: mapX(rail.from), to: mapX(rail.to) })),
    };
}
