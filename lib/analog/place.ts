// Places the devices the way analog schematics are drawn by hand: the current flows
// from the supply at the top to ground at the bottom, matched devices are mirrored
// around a common axis, and signals run from left to right.
import { Circuit, Device, isGround, isSupply } from './circuit';
import { Orientation, Pin, Rect, Shape, getShape, getTexts, isBox, isMos, isPassive, isTransistor, labelledPins,
    mainPins, orient, orientRect, textWidth } from './shapes';

export const rowPitch = 10;

export interface Item {
    device: Device;
    x: number;
    y: number;
    o: Orientation;
}

export interface NetPin {
    item: number;
    pin: string;
}

export type NetStyle = 'wire' | 'label' | 'supply' | 'ground';

export interface Net {
    name: string;
    pins: NetPin[];
    style: NetStyle;
    isPort: boolean;
    /** only controls transistors, no device drives it */
    isBias: boolean;
    /** has a voltage source, which belongs to the left */
    isDriven: boolean;
    side: 'left' | 'right';
}

export interface Pair {
    a: number;
    b: number;
}

export interface Problem {
    devices: Device[];
    nets: Net[];
    pairs: Pair[];
    /** pairs whose gates are at the drain of the other device, drawn with crossed wires */
    crossed: Pair[];
    /** the corresponding net at the other side of the symmetry */
    partner: Map<string, string>;
    /** the longest path from a supply to ground, in rows */
    depth: number;
    /** pairs with a common axis have the same number, as well as the devices on it */
    pairGroup: number[];
    axisGroup: Map<number, number>;
    /** transistors of a current mirror, which belong in one row */
    mirrors: number[][];
    values: boolean;
}

/** deterministic random numbers, the same netlist always gives the same drawing */
export function randomSource(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function analyze(circuit: Circuit, options: { label: string[], values: boolean }): Problem {
    const devices = circuit.devices;
    const byName = new Map<string, NetPin[]>();
    devices.forEach((device, item) => {
        const labelled = labelledPins(device);
        const shape = getShape(device);
        Object.keys(shape.pins).forEach((pin) => {
            const net = device.pins[pin];
            if (net === undefined || labelled.includes(pin)) {
                return;
            }
            if (!byName.has(net)) {
                byName.set(net, []);
            }
            byName.get(net).push({ item, pin });
        });
    });
    // an unusual circuit may have no net with the name of a supply
    const nets: Net[] = [];
    byName.forEach((pins, name) => {
        const isPort = circuit.ports.includes(name) || circuit.directions[name] !== undefined;
        const isControl = ({ item, pin }: NetPin) => {
            const { kind } = devices[item];
            return isTransistor(kind) ? pin === mainPins(kind).control : pin === 'CP' || pin === 'CN';
        };
        const isBias = pins.every(isControl);
        let style: NetStyle = 'wire';
        if (isGround(name)) {
            style = 'ground';
        } else if (isSupply(name)) {
            style = 'supply';
        } else if (options.label.includes(name) || pins.length > 12) {
            style = 'label';
        } else if (isBias && pins.length > 1 && !isMatchedGate(devices, pins)) {
            style = 'label';
        }
        const direction = circuit.directions[name];
        const isDriven = pins.some(({ item, pin }) => devices[item].kind === 'vsource' && pin === 'P');
        const isOutput = direction === 'output' || direction !== 'input' && !isDriven
            && (/^(v?o(ut)?|.*out)[_a-z]*\d*$/i.test(name) || !pins.some(isControl) && !/^(v?_?in|rf|lo|clk|v?inp)/i.test(name));
        nets.push({ name, pins, style, isPort, isBias, isDriven, side: isOutput ? 'right' : 'left' });
    });
    const { pairs, pairGroup, axisGroup, crossed, partner } = findSymmetry(devices, nets);
    // the crossed wires of these pairs do not need the router
    crossed.forEach((pair) => [pair.a, pair.b].forEach((item) => {
        const { control } = mainPins(devices[item].kind);
        const net = nets.find((n) => n.name === devices[item].pins[control]);
        net.pins = net.pins.filter((p) => p.item !== item || p.pin !== control);
    }));
    return { devices, nets, pairs, crossed, partner, depth: 0, pairGroup, axisGroup,
        mirrors: findMirrors(devices, nets), values: options.values };
}

// for every device the others with the same gate and the same rail at the source
function findMirrors(devices: Device[], nets: Net[]): number[][] {
    const isWire = new Set(nets.filter((net) => net.style === 'wire').map((net) => net.name));
    const keys = devices.map((device) => {
        if (!isTransistor(device.kind)) {
            return null;
        }
        const gate = device.pins[mainPins(device.kind).control];
        const source = device.pins[isMos(device.kind) ? 'S' : 'E'];
        return isWire.has(gate) && (isSupply(source) || isGround(source)) ? [device.kind, gate, source].join(' ') : null;
    });
    return keys.map((key, i) => key === null ? [] : keys.map((k, j) => k === key && j !== i ? j : -1).filter((j) => j >= 0));
}

// two gates with the same net and the same source form one unit that is worth a wire
function isMatchedGate(devices: Device[], pins: NetPin[]): boolean {
    return pins.length === 2 && isMatched(devices[pins[0].item], devices[pins[1].item]);
}

function isMatched(a: Device, b: Device): boolean {
    return a.kind === b.kind && a.model === b.model && a.value === b.value;
}

function findSymmetry(devices: Device[], nets: Net[]) {
    const netOf = new Map(nets.map((net) => [net.name, net] as [string, Net]));
    const isRail = (net: string) => !netOf.has(net) || netOf.get(net).style === 'supply' || netOf.get(net).style === 'ground';
    const used = new Set<number>();
    const pairs: Pair[] = [];
    const addPair = (a: number, b: number) => {
        pairs.push({ a, b });
        used.add(a);
        used.add(b);
    };
    // the partner of a net: nets at the same pins of a pair
    const partner = new Map<string, string>();
    const relate = (a: number, b: number) => Object.keys(devices[a].pins).forEach((pin) => {
        const [na, nb] = [devices[a].pins[pin], devices[b].pins[pin]];
        if (na !== nb && nb !== undefined && !partner.has(na) && !partner.has(nb)) {
            partner.set(na, nb);
            partner.set(nb, na);
        }
    });
    const candidates: [number, number][] = [];
    devices.forEach((a, i) => devices.forEach((b, j) => {
        if (j > i && isTransistor(a.kind) && isMatched(a, b)) {
            candidates.push([i, j]);
        }
    }));
    const pinsOf = (i: number) => {
        const { control, upper, lower } = mainPins(devices[i].kind);
        const p = devices[i].pins;
        const source = isMos(devices[i].kind) ? 'S' : 'E';
        const drain = source === upper ? lower : upper;
        return { gate: p[control], source: p[source], drain: p[drain] };
    };
    const tryPairs = (test: (a: ReturnType<typeof pinsOf>, b: ReturnType<typeof pinsOf>) => boolean) => {
        candidates.forEach(([i, j]) => {
            if (!used.has(i) && !used.has(j) && test(pinsOf(i), pinsOf(j))) {
                addPair(i, j);
                relate(i, j);
            }
        });
    };
    // cross-coupled, then differential pairs with a common source that is not a rail
    tryPairs((a, b) => a.gate === b.drain && b.gate === a.drain && a.gate !== b.gate);
    const crossed = pairs.filter((p) => [p.a, p.b].every((i) => netOf.get(pinsOf(i).gate).style === 'wire'));
    tryPairs((a, b) => a.source === b.source && !isRail(a.source) && a.gate !== b.gate && a.drain !== b.drain);
    // devices at partner nets, repeated since every pair can relate more nets
    for (let changed = true; changed;) {
        const before = pairs.length;
        const related = (x: string, y: string) => partner.get(x) === y;
        const same = (x: string, y: string) => x === y || related(x, y);
        tryPairs((a, b) => (related(a.source, b.source) || related(a.drain, b.drain)) && same(a.gate, b.gate)
            && same(a.source, b.source));
        devices.forEach((a, i) => devices.forEach((b, j) => {
            if (j <= i || used.has(i) || used.has(j) || !isPassive(a.kind) || !isMatched(a, b)) {
                return;
            }
            const straight = same(a.pins.P, b.pins.P) && same(a.pins.N, b.pins.N) && (a.pins.P !== b.pins.P || a.pins.N !== b.pins.N);
            const crossed = same(a.pins.P, b.pins.N) && same(a.pins.N, b.pins.P)
                && (related(a.pins.P, b.pins.N) || related(a.pins.N, b.pins.P)) && a.pins.P !== a.pins.N;
            if ((straight || crossed) && !related(a.pins.P, a.pins.N)) {
                addPair(i, j);
                relate(i, j);
            }
        }));
        changed = pairs.length > before;
    }
    // current mirrors: one of the devices is connected as a diode
    if (pairs.length === 0) {
        tryPairs((a, b) => a.gate === b.gate && a.source === b.source && (a.gate === a.drain || b.gate === b.drain));
    }
    // pairs that share a net or partner nets have a common axis
    const pairGroup = pairs.map((p, i) => i);
    const signalNets = (i: number) => new Set(Object.keys(devices[i].pins).map((pin) => devices[i].pins[pin]).filter((n) => !isRail(n)));
    const join = (from: number, to: number) => pairGroup.forEach((g, i) => pairGroup[i] = g === from ? to : g);
    pairs.forEach((p, i) => pairs.forEach((q, j) => {
        if (j > i && pairGroup[i] !== pairGroup[j]) {
            const pNets = signalNets(p.a);
            signalNets(p.b).forEach((n) => pNets.add(n));
            const shared = [...signalNets(q.a), ...signalNets(q.b)].filter((n) => pNets.has(n));
            if (shared.length >= 1 && !isFolded(devices, nets, p, shared) && !isFolded(devices, nets, q, shared)) {
                join(pairGroup[j], pairGroup[i]);
            }
        }
    }));
    // devices between the halves of a pair are on the axis
    const axisGroup = new Map<number, number>();
    devices.forEach((device, i) => {
        if (used.has(i) || isBox(device.kind)) {
            return;
        }
        const { upper, lower } = mainPins(device.kind);
        const [u, l] = [device.pins[upper], device.pins[lower]];
        pairs.forEach((pair, k) => {
            const nets1 = signalNets(pair.a);
            const nets2 = signalNets(pair.b);
            const common = [u, l].some((n) => nets1.has(n) && nets2.has(n) && !isGateNet(devices, pair, n));
            if (common || partner.get(u) === l) {
                axisGroup.set(i, pairGroup[k]);
            }
        });
    });
    // only one device can hang at a common node on the axis
    const seen = new Set<string>();
    axisGroup.forEach((group, i) => {
        const { upper, lower } = mainPins(devices[i].kind);
        const key = [devices[i].pins[upper], devices[i].pins[lower]].filter((n) => !isRail(n)).sort().join() + group;
        if (seen.has(key)) {
            axisGroup.delete(i);
        }
        seen.add(key);
    });
    return { pairs, pairGroup, axisGroup, crossed, partner };
}

// The input pair of a folded cascode is beside the stack of the other polarity
function isFolded(devices: Device[], nets: Net[], pair: Pair, shared: string[]): boolean {
    const { kind, pins } = devices[pair.a];
    if (!isTransistor(kind)) {
        return false;
    }
    const { upper, lower } = mainPins(kind);
    const isDifferential = [upper, lower].some((pin) => pins[pin] === devices[pair.b].pins[pin] && !isGround(pins[pin]) && !isSupply(pins[pin]));
    return isDifferential && shared.some((name) => {
        const net = nets.find((n) => n.name === name);
        const others = net.pins.filter((p) => p.item !== pair.a && p.item !== pair.b && isTransistor(devices[p.item].kind)
            && p.pin !== mainPins(devices[p.item].kind).control);
        return others.length >= 2 && others.every((p) => devices[p.item].kind !== kind);
    });
}

function isGateNet(devices: Device[], pair: Pair, net: string): boolean {
    const device = devices[pair.a];
    return isTransistor(device.kind) && device.pins[mainPins(device.kind).control] === net;
}

interface Variant {
    o: Orientation;
    pins: { [pin: string]: Pin };
    body: Rect;
    texts: Rect[];
    /** body and texts, and the symbols of rails and labels at the pins */
    rects: Rect[];
    /** around all of them */
    outline: Rect;
    penalty: number;
    /** pins at a supply or at ground */
    rails: { pin: Pin, isSupply: boolean }[];
}

const overlap = (a: Rect, ax: number, ay: number, b: Rect, bx: number, by: number, gap: number) => {
    const w = Math.min(a.r + ax, b.r + bx) - Math.max(a.l + ax, b.l + bx) + gap;
    const h = Math.min(a.b + ay, b.b + by) - Math.max(a.t + ay, b.t + by) + gap;
    return w > 0 && h > 0 ? w * h : 0;
};

export class Placement {
    public items: Item[];
    private variants: Variant[][];
    private variantIndex: number[];
    private netsOf: number[][];
    private wires: Net[];
    private edges: number[][][];
    private pairsOf: number[][];
    private random: () => number;
    private center: number;

    constructor(private problem: Problem, seed: number) {
        this.random = randomSource(seed);
        const { devices, nets } = problem;
        this.wires = nets.filter((net) => (net.style === 'wire' || net.style === 'label') && net.pins.length > 1);
        const styleOf = new Map(nets.map((net) => [net.name, net] as [string, Net]));
        this.variants = devices.map((device) => getVariants(device, styleOf, problem));
        this.variantIndex = devices.map(() => 0);
        this.netsOf = devices.map((d, i) => this.wires.map((n, k) => n.pins.some((p) => p.item === i) ? k : -1).filter((k) => k >= 0));
        this.pairsOf = devices.map((d, i) => problem.pairs.map((p, k) => p.a === i || p.b === i ? k : -1).filter((k) => k >= 0));
        this.items = devices.map((device) => ({ device, x: 0, y: 0, o: null }));
        this.initialize();
        this.edges = this.wires.map((net) => this.connect(net));
    }

    public run(iterations: number): number {
        const n = this.items.length;
        let cost = this.total();
        let best = cost;
        let bestState = this.save();
        const start = 60;
        const end = 0.4;
        for (let i = 0; i < iterations; i++) {
            const temperature = start * Math.pow(end / start, i / iterations);
            const moved = this.propose();
            if (!moved || moved.changes.length === 0) {
                continue;
            }
            const set = Array.from(new Set(moved.changes.map((c) => c.item)));
            const before = this.partial(set);
            const old = set.map((k) => ({ k, x: this.items[k].x, y: this.items[k].y, v: this.variantIndex[k] }));
            moved.changes.forEach((c) => {
                this.items[c.item].x = c.x;
                this.items[c.item].y = c.y;
                this.variantIndex[c.item] = c.v;
            });
            const touched = this.touchedNets(set);
            const oldEdges = touched.map((k) => this.edges[k]);
            touched.forEach((k) => this.edges[k] = this.connect(this.wires[k]));
            const delta = this.partial(set) - before;
            if (delta <= 0 || this.random() < Math.exp(-delta / temperature)) {
                cost += delta;
                if (cost < best - 1e-6) {
                    best = cost;
                    bestState = this.save();
                }
            } else {
                old.forEach(({ k, x, y, v }) => {
                    this.items[k].x = x;
                    this.items[k].y = y;
                    this.variantIndex[k] = v;
                });
                touched.forEach((k, j) => this.edges[k] = oldEdges[j]);
            }
            if (n < 2) {
                break;
            }
        }
        this.restore(bestState);
        return this.total();
    }

    public result(): Item[] {
        this.items.forEach((item, i) => item.o = this.variants[i][this.variantIndex[i]].o);
        return this.items.map((item) => ({ ...item }));
    }

    private save() {
        return { places: this.items.map(({ x, y }) => ({ x, y })), variants: this.variantIndex.slice() };
    }

    private restore(state) {
        this.items.forEach((item, i) => Object.assign(item, state.places[i]));
        this.variantIndex = state.variants.slice();
        this.edges = this.wires.map((net) => this.connect(net));
    }

    private variant(i: number): Variant {
        return this.variants[i][this.variantIndex[i]];
    }

    // rows by the distance from the supply along the currents, columns by the order found
    private initialize(): void {
        const { devices, nets } = this.problem;
        const styles = new Map(nets.map((net) => [net.name, net.style] as [string, NetStyle]));
        const level = new Map<string, number>();
        nets.filter((net) => net.style === 'supply').forEach((net) => level.set(net.name, 0));
        const row = devices.map(() => -1);
        for (let pass = 0; pass < devices.length + 1; pass++) {
            devices.forEach((device, i) => {
                const { upper, lower } = mainPins(device.kind);
                const u = device.pins[upper];
                const l = device.pins[lower];
                if (row[i] < 0 && level.has(u) && !isBox(device.kind)) {
                    row[i] = level.get(u);
                    if (styles.get(l) !== 'ground' && !level.has(l)) {
                        level.set(l, row[i] + 1);
                    }
                }
            });
        }
        this.problem.depth = Math.max(0, ...row) * rowPitch;
        const count: number[] = [];
        devices.forEach((device, i) => {
            const r = row[i] < 0 ? 1 : row[i];
            count[r] = (count[r] || 0) + 1;
            this.items[i].y = r * rowPitch;
            this.items[i].x = count[r] * 10;
        });
        this.center = 5 * Math.max(...count.filter(Boolean));
    }

    private pinAt(p: NetPin): Pin {
        const item = this.items[p.item];
        const pin = this.variant(p.item).pins[p.pin];
        return { x: item.x + pin.x, y: item.y + pin.y, dx: pin.dx, dy: pin.dy };
    }

    // minimum spanning tree of the pins, as list of [x1, y1, x2, y2, length]
    private connect(net: Net): number[][] {
        const pins = net.pins.map((p) => this.pinAt(p));
        const edges: number[][] = [];
        const distance = pins.map(() => Infinity);
        const from = pins.map(() => -1);
        const done = pins.map(() => false);
        let current = 0;
        for (let k = 1; k < pins.length; k++) {
            done[current] = true;
            let next = -1;
            for (let i = 0; i < pins.length; i++) {
                if (done[i]) {
                    continue;
                }
                const d = wireLength(pins[current], pins[i]);
                if (d < distance[i]) {
                    distance[i] = d;
                    from[i] = current;
                }
                if (next < 0 || distance[i] < distance[next]) {
                    next = i;
                }
            }
            const [a, b] = [pins[from[next]], pins[next]];
            edges.push([a.x, a.y, b.x, b.y, distance[next]]);
            current = next;
        }
        return edges;
    }

    private touchedNets(set: number[]): number[] {
        const touched = new Set<number>();
        set.forEach((i) => this.netsOf[i].forEach((k) => touched.add(k)));
        return Array.from(touched);
    }

    private total(): number {
        return this.partial(this.items.map((item, i) => i));
    }

    // the part of the cost that depends on these devices
    private partial(set: number[]): number {
        const { items, problem } = this;
        const inSet = new Set(set);
        let cost = 0;
        set.forEach((i) => {
            const a = items[i];
            const va = this.variant(i);
            cost += va.penalty;
            for (let j = 0; j < items.length; j++) {
                const b = items[j];
                if (j === i || Math.abs(a.y - b.y) > 24 || Math.abs(a.x - b.x) > 40 || (j < i && inSet.has(j))) {
                    continue;
                }
                const vb = this.variant(j);
                if (overlap(va.outline, a.x, a.y, vb.outline, b.x, b.y, 1.2) === 0) {
                    continue;
                }
                for (const ra of va.rects) {
                    for (const rb of vb.rects) {
                        const area = overlap(ra, a.x, a.y, rb, b.x, b.y, 1.2);
                        if (area > 0) {
                            cost += 25 + 12 * area;
                        }
                    }
                }
            }
            cost += this.railCost(i);
            // everything stays close together
            cost += 0.06 * Math.abs(a.x - this.center) + 0.3 * Math.max(0, a.y - problem.depth);
            problem.mirrors[i].forEach((j) => {
                if (!inSet.has(j) || j > i) {
                    cost += 1.2 * Math.min(20, Math.abs(a.y - items[j].y));
                }
            });
        });
        const touched = this.touchedNets(set);
        const touchedSet = new Set(touched);
        touched.forEach((k) => {
            const net = this.wires[k];
            const weight = net.style === 'label' ? 0.12 : 1;
            for (const edge of this.edges[k]) {
                cost += weight * edge[4];
            }
            if (net.style === 'label') {
                return;
            }
            for (const edge of this.edges[k]) {
                for (let u = 0; u < this.wires.length; u++) {
                    if (u === k || (touchedSet.has(u) && u < k) || this.wires[u].style === 'label') {
                        continue;
                    }
                    for (const other of this.edges[u]) {
                        cost += crosses(edge, other) ? 14 : 0;
                    }
                }
                for (let i = 0; i < items.length; i++) {
                    cost += this.throughBody(edge, i);
                }
            }
            if (net.isPort || net.isBias || net.isDriven) {
                cost += this.flowCost(net);
            }
        });
        // wires that do not move, but may run through a moved device
        this.wires.forEach((net, k) => {
            if (!touchedSet.has(k) && net.style !== 'label') {
                for (const edge of this.edges[k]) {
                    set.forEach((i) => cost += this.throughBody(edge, i));
                }
            }
        });
        // symmetry
        const groups = new Set<number>();
        set.forEach((i) => {
            this.pairsOf[i].forEach((k) => groups.add(problem.pairGroup[k]));
            if (problem.axisGroup.has(i)) {
                groups.add(problem.axisGroup.get(i));
            }
        });
        groups.forEach((group) => cost += this.symmetryCost(group));
        return cost;
    }

    // inputs at the left, outputs at the right, except for the halves of a symmetric net
    private flowCost(net: Net): number {
        const partner = this.problem.partner.get(net.name);
        let x = net.side === 'left' ? Infinity : -Infinity;
        net.pins.forEach((p) => {
            const at = this.pinAt(p).x;
            x = net.side === 'left' ? Math.min(x, at) : Math.max(x, at);
        });
        const weight = partner !== undefined && partner !== net.name ? 0.02 : 0.7;
        return net.side === 'left' ? weight * x : -weight * x;
    }

    private throughBody(edge: number[], i: number): number {
        const { x, y } = this.items[i];
        const { outline, body, texts } = this.variant(i);
        const [x1, y1, x2, y2] = edge;
        if (Math.max(x1, x2) < x + outline.l || Math.min(x1, x2) > x + outline.r
            || Math.max(y1, y2) < y + outline.t || Math.min(y1, y2) > y + outline.b) {
            return 0;
        }
        let cost = this.throughRect(edge, x, y, body) ? 10 : 0;
        for (const text of texts) {
            cost += this.throughRect(edge, x, y, text) ? 6 : 0;
        }
        return cost;
    }

    private throughRect(edge: number[], x: number, y: number, body: Rect): boolean {
        const [x1, y1, x2, y2] = edge;
        const [l, r, t, b] = [x + body.l + 0.4, x + body.r - 0.4 + (body.r === 0 ? 0.8 : 0), y + body.t, y + body.b];
        if (Math.max(x1, x2) <= l || Math.min(x1, x2) >= r || Math.max(y1, y2) <= t || Math.min(y1, y2) >= b) {
            return false;
        }
        // clip the segment at the body
        let from = 0;
        let to = 1;
        for (const [p, q] of [[x1 - x2, x1 - l], [x2 - x1, r - x1], [y1 - y2, y1 - t], [y2 - y1, b - y1]]) {
            if (p === 0) {
                if (q <= 0) {
                    return false;
                }
            } else if (p < 0) {
                from = Math.max(from, q / p);
            } else {
                to = Math.min(to, q / p);
            }
        }
        return to - from > 0.02;
    }

    /** a small change, which the caller can take back */
    public tweak(): () => void {
        const state = this.save();
        const move = this.propose();
        if (move) {
            move.changes.forEach((c) => {
                this.items[c.item].x = c.x;
                this.items[c.item].y = c.y;
                this.variantIndex[c.item] = c.v;
            });
            this.edges = this.wires.map((net) => this.connect(net));
        }
        return () => this.restore(state);
    }

    public getCost(): number {
        return this.total();
    }

    // supplies are at the top, ground at the bottom
    private railCost(i: number): number {
        const { y } = this.items[i];
        let cost = 0;
        for (const rail of this.variant(i).rails) {
            const p = rail.pin;
            if (rail.isSupply) {
                cost += (isBox(this.items[i].device.kind) ? 0.1 : 2) * Math.abs(y + p.y + 3) + (p.dy < 0 ? 0 : p.dy > 0 ? 40 : 12);
            } else {
                cost += -0.5 * Math.min(y, this.problem.depth) + (p.dy > 0 ? 0 : p.dy < 0 ? 40 : 12);
            }
        }
        return cost;
    }

    private symmetryCost(group: number): number {
        const { problem } = this;
        const { pairs, pairGroup, axisGroup } = problem;
        let cost = 0;
        const axes: number[] = [];
        pairs.forEach((pair, k) => {
            if (pairGroup[k] !== group) {
                return;
            }
            const [a, b] = [this.items[pair.a], this.items[pair.b]];
            axes.push((a.x + b.x) / 2);
            cost += 4 * Math.abs(a.y - b.y);
            const [oa, ob] = [this.variant(pair.a).o, this.variant(pair.b).o];
            if (oa.rotate !== ob.rotate || oa.flip !== ob.flip) {
                cost += 25;
            }
            // passive devices also mirror their texts
            if (oa.mirror === ob.mirror) {
                cost += 20;
            }
            if (a.x === b.x) {
                cost += 30;
            }
            // the first device of the netlist is the left one
            cost += pair.a < pair.b === a.x > b.x ? 5 : 0;
            if (problem.crossed.includes(pair)) {
                // the gates are inside, with space for the crossed wires
                const left = a.x < b.x ? oa : ob;
                cost += (left.mirror ? 0 : 60) + 3 * Math.max(0, 12 - Math.abs(a.x - b.x)) + Math.max(0, Math.abs(a.x - b.x) - 14);
            }
        });
        axisGroup.forEach((g, i) => {
            if (g === group) {
                axes.push(this.items[i].x);
            }
        });
        const middle = median(axes);
        axes.forEach((x) => cost += 6 * Math.abs(x - middle));
        return cost;
    }

    private propose(): { changes: { item: number, x: number, y: number, v: number }[] } {
        const { items, random, problem } = this;
        const pick = (n: number) => Math.floor(random() * n);
        const i = pick(items.length);
        const at = (k: number, x: number, y: number, v: number = this.variantIndex[k]) =>
            ({ item: k, x: Math.round(x), y, v });
        const kind = random();
        const pairIndex = this.pairsOf[i].length > 0 ? this.pairsOf[i][0] : -1;
        if (kind < 0.30) {
            // align a pin with another pin of the net
            if (this.netsOf[i].length === 0) {
                return null;
            }
            const net = this.wires[this.netsOf[i][pick(this.netsOf[i].length)]];
            const own = net.pins.filter((p) => p.item === i);
            const others = net.pins.filter((p) => p.item !== i);
            if (others.length === 0) {
                return null;
            }
            const v = random() < 0.3 ? pick(this.variants[i].length) : this.variantIndex[i];
            const pin = this.variants[i][v].pins[own[pick(own.length)].pin];
            const target = this.pinAt(others[pick(others.length)]);
            if (random() < 0.6 || (pin.dy !== 0 && target.dy !== 0)) {
                // in one column
                const x = target.x - pin.x;
                const y = target.dy !== 0 ? target.y + target.dy * 4 - pin.y : items[i].y;
                return this.withPartner(i, x, this.snap(i, v, y), v, pairIndex);
            }
            const gap = 2 + 2 * pick(5);
            const side = target.dx !== 0 ? target.dx : random() < 0.5 ? -1 : 1;
            return this.withPartner(i, target.x + side * gap - pin.x, this.snap(i, v, target.y - pin.y), v, pairIndex);
        }
        if (kind < 0.52) {
            const dx = [0, 0, 1, -1, 2, -2, 4, -4, 10, -10][pick(10)];
            const isFree = this.variant(i).o.rotate || isBox(items[i].device.kind);
            const dy = [0, 0, 0, 1, -1][pick(5)] * (isFree ? [1, 2, 5, 10][pick(4)] : rowPitch);
            return this.withPartner(i, items[i].x + dx, this.snap(i, this.variantIndex[i], items[i].y + dy), this.variantIndex[i], pairIndex);
        }
        if (kind < 0.68) {
            const v = pick(this.variants[i].length);
            return this.withPartner(i, items[i].x, this.snap(i, v, items[i].y), v, pairIndex);
        }
        if (kind < 0.76) {
            const j = pick(items.length);
            return i === j ? null : { changes: [
                at(i, items[j].x, this.snap(i, this.variantIndex[i], items[j].y)),
                at(j, items[i].x, this.snap(j, this.variantIndex[j], items[i].y))] };
        }
        if (kind < 0.86) {
            // everything to the right or below moves, which makes or removes space
            const isX = random() < 0.75;
            const step = isX ? [1, -1, 2, -2, 4, -4][pick(6)] : rowPitch * [1, -1][pick(2)];
            const limit = isX ? items[i].x : items[i].y;
            const changes = items.map((item, k) => ({ item, k }))
                .filter(({ item }) => (isX ? item.x : item.y) >= limit)
                .map(({ item, k }) => at(k, item.x + (isX ? step : 0), item.y + (isX ? 0 : step)));
            return { changes };
        }
        if (kind < 0.93 && problem.pairs.length > 0) {
            // all pairs of a group get the median axis, or another distance
            const group = problem.pairGroup[pick(problem.pairs.length)];
            const members = problem.pairs.filter((p, k) => problem.pairGroup[k] === group);
            const middle = Math.round(median(members.map((p) => (items[p.a].x + items[p.b].x) / 2)));
            const widen = [0, 0, 1, -1, 2, -2][pick(6)];
            const changes = [];
            // often with the same distance, so that the wires between them are straight
            const model = members[pick(members.length)];
            const isEqual = random() < 0.5;
            members.forEach((p) => {
                const { a, b } = isEqual ? model : p;
                const half = Math.round(Math.abs(items[a].x - items[b].x) / 2) + widen;
                const sign = items[p.a].x <= items[p.b].x ? 1 : -1;
                changes.push(at(p.a, middle - sign * half, items[p.a].y), at(p.b, middle + sign * half, items[p.a].y));
            });
            problem.axisGroup.forEach((g, k) => {
                if (g === group) {
                    changes.push(at(k, middle, items[k].y));
                }
            });
            return { changes };
        }
        // a chain of devices along the current moves together
        const chain = this.chain(i);
        const step = [2, -2, 4, -4, 10, -10, 20, -20][pick(8)];
        return { changes: chain.map((k) => at(k, items[k].x + step, items[k].y)) };
    }

    private withPartner(i: number, x: number, y: number, v: number, pairIndex: number) {
        const changes = [{ item: i, x: Math.round(x), y, v }];
        if (pairIndex >= 0 && this.random() < 0.85) {
            // the other half of the pair is mirrored around the present axis
            const pair = this.problem.pairs[pairIndex];
            const j = pair.a === i ? pair.b : pair.a;
            const group = this.problem.pairGroup[pairIndex];
            const axes = this.problem.pairs.filter((p, k) => this.problem.pairGroup[k] === group)
                .map((p) => (this.items[p.a].x + this.items[p.b].x) / 2);
            const axis = median(axes);
            const o = this.variants[i][v].o;
            const w = this.variants[j].findIndex((u) => u.o.rotate === o.rotate && u.o.flip === o.flip && u.o.mirror !== o.mirror);
            changes.push({ item: j, x: Math.round(2 * axis - x), y, v: w < 0 ? this.variantIndex[j] : w });
        }
        return { changes };
    }

    // upright devices are in rows, horizontal ones also between them
    private snap(i: number, v: number, y: number): number {
        const kind = this.items[i].device.kind;
        const step = this.variants[i][v].o.rotate || isBox(kind) ? 1 : rowPitch;
        return Math.max(-rowPitch, Math.round(y / step) * step);
    }

    private chain(start: number): number[] {
        const chain = new Set([start]);
        const queue = [start];
        while (queue.length > 0) {
            const i = queue.pop();
            const { x } = this.items[i];
            this.netsOf[i].forEach((k) => this.wires[k].pins.forEach((p) => {
                if (!chain.has(p.item) && this.items[p.item].x === x) {
                    chain.add(p.item);
                    queue.push(p.item);
                }
            }));
        }
        return Array.from(chain);
    }
}

function median(values: number[]): number {
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) / 2)];
}

function wireLength(a: Pin, b: Pin): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let length = Math.abs(dx) + Math.abs(dy);
    if (dx !== 0 && dy !== 0) {
        length += 4;
    }
    // a wire that has to turn around at the pin
    const ahead = a.dx * dx + a.dy * dy;
    const behind = -(b.dx * dx + b.dy * dy);
    if (ahead < 0) {
        length += 7 - 0.3 * ahead;
    } else if (ahead === 0) {
        length += 3;
    }
    if (behind < 0) {
        length += 7 - 0.3 * behind;
    } else if (behind === 0) {
        length += 3;
    }
    return length;
}

function crosses(a: number[], b: number[]): boolean {
    const [ax, ay, bx, by] = a;
    const [cx, cy, dx, dy] = b;
    if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx)
        || Math.max(ay, by) < Math.min(cy, dy) || Math.max(cy, dy) < Math.min(ay, by)) {
        return false;
    }
    const side = (px, py, qx, qy, rx, ry) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
    return side(ax, ay, bx, by, cx, cy) * side(ax, ay, bx, by, dx, dy) <= 0
        && side(cx, cy, dx, dy, ax, ay) * side(cx, cy, dx, dy, bx, by) <= 0;
}

// Coupling, feedback and bias elements are horizontal, loads that carry a current are upright
function isUpright(device: Device, nets: Map<string, Net>, devices: Device[]): boolean {
    const { P, N } = device.pins;
    const isRail = (net: string) => isGround(net) || isSupply(net);
    if (isRail(P) || isRail(N)) {
        return true;
    }
    const hasCurrent = (net: string) => nets.get(net).pins.some((p) => isTransistor(devices[p.item].kind)
        && p.pin !== mainPins(devices[p.item].kind).control);
    return !['cap', 'varactor'].includes(device.kind) && hasCurrent(P) && hasCurrent(N);
}

function getVariants(device: Device, nets: Map<string, Net>, problem: Problem): Variant[] {
    const { values } = problem;
    const shape = getShape(device);
    const { kind } = device;
    const variants: Variant[] = [];
    const isPass = isTransistor(kind) && [mainPins(kind).upper, mainPins(kind).lower]
        .every((pin) => !isGround(device.pins[pin]) && !isSupply(device.pins[pin]));
    for (const rotate of [false, true]) {
        for (const mirror of [false, true]) {
            for (const flip of [false, true]) {
                const o = { rotate, mirror, flip };
                let penalty = 0;
                if (isTransistor(kind)) {
                    if ((rotate || flip) && !isPass) {
                        continue;
                    }
                    penalty = rotate ? 32 : flip ? 24 : 0;
                } else if (isBox(kind)) {
                    if (rotate || (flip && kind === 'block')) {
                        continue;
                    }
                    penalty = (mirror ? 14 : 0) + (flip ? 2 : 0);
                } else {
                    if (rotate && flip) {
                        continue;
                    }
                    const isPolar = !['res', 'cap', 'ind'].includes(kind);
                    const isSource = kind === 'vsource' || kind === 'isource' || shape.pins.CP;
                    const upright = isSource || isUpright(device, nets, problem.devices);
                    penalty = (rotate ? (isSource ? 20 : upright ? 8 : 0) : (upright ? 0 : 8)) + (flip && isPolar ? 8 : 0);
                }
                const pins: { [pin: string]: Pin } = {};
                Object.keys(shape.pins).filter((pin) => device.pins[pin] !== undefined)
                    .forEach((pin) => pins[pin] = orient(shape.pins[pin], o));
                const body = orientRect(shape.body, o);
                const texts = getTexts(device, device.name, values ? device.value : '', o);
                const rects = [body, texts.name.rect];
                if (texts.value) {
                    rects.push(texts.value.rect);
                }
                Object.keys(pins).forEach((pin) => rects.push(...pinRects(pins[pin], nets.get(device.pins[pin]))));
                const outline = {
                    l: Math.min(...rects.map((r) => r.l)), t: Math.min(...rects.map((r) => r.t)),
                    r: Math.max(...rects.map((r) => r.r)), b: Math.max(...rects.map((r) => r.b)),
                };
                variants.push({ o, pins, body, texts: [texts.name, texts.value].filter(Boolean).map((t) => t.rect), rects, outline, penalty,
                    rails: Object.keys(pins).filter((pin) => isSupply(device.pins[pin]) || isGround(device.pins[pin]))
                        .map((pin) => ({ pin: pins[pin], isSupply: isSupply(device.pins[pin]) })) });
            }
        }
    }
    return variants;
}

// space for the symbol or the name at the pin
function pinRects(p: Pin, net: Net): Rect[] {
    const lead: Rect = { l: Math.min(p.x, p.x + p.dx), r: Math.max(p.x, p.x + p.dx), t: Math.min(p.y, p.y + p.dy), b: Math.max(p.y, p.y + p.dy) };
    if (!net) {
        return [];
    }
    if (net.style === 'ground' && p.dy < 0) {
        return [{ l: p.x, r: p.x + 2.4, t: p.y - 0.5, b: p.y + 1.4 }];
    }
    if (net.style === 'supply' && p.dy > 0) {
        return [{ l: p.x - 1.5, r: p.x + 1.5, t: p.y, b: p.y + 2.5 }];
    }
    if ((net.style === 'ground' || net.style === 'supply') && p.dx !== 0) {
        const x = p.x + 2 * p.dx;
        const isSupplyNet = net.style === 'supply';
        return [{ l: Math.min(p.x, x - 1.4), r: Math.max(p.x, x + 1.4), t: p.y - (isSupplyNet ? 2.5 : 0.3), b: p.y + (isSupplyNet ? 0.3 : 2) }];
    }
    if (net.style === 'ground' || net.style === 'supply') {
        return [{ l: p.x + p.dx - 1, r: p.x + p.dx + 1, t: Math.min(p.y, p.y + 2 * p.dy), b: Math.max(p.y, p.y + 2 * p.dy) }];
    }
    if (net.style === 'label' || (net.isPort && net.pins.length === 1)) {
        const width = textWidth(net.name) + 2;
        return p.dx !== 0
            ? [{ l: Math.min(p.x, p.x + p.dx * width), r: Math.max(p.x, p.x + p.dx * width), t: p.y - 0.7, b: p.y + 0.7 }]
            : [{ l: p.x - width / 2, r: p.x + width / 2, t: Math.min(p.y, p.y + 3 * p.dy), b: Math.max(p.y, p.y + 3 * p.dy) }];
    }
    return [lead];
}
