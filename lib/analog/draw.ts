// Draws a routed circuit with the symbols of analog textbooks
import { Device, isGround } from './circuit';
import { Item, Problem } from './place';
import { Orientation, getShape, getTexts, isTransistor, labelledPins, orient, textWidth } from './shapes';
import { Routing, Terminal } from './route';
import { opampPins } from './read';

const unit = 10;

const escape = (text: string) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const lightColors = { line: '#000', text: '#000', back: '#fff', box: 'none' };
const darkColors = { line: '#dfe1e5', text: '#dfe1e5', back: '#1b1d21', box: 'none' };

function getStyle(theme: string): string {
    const rules = (c: typeof lightColors) => `
svg { background: ${c.back}; }
.background { fill: ${c.back}; }
.wire, .symbol { stroke: ${c.line}; }
.plate { stroke: ${c.line}; }
.solid, .junction { fill: ${c.line}; }
.port { stroke: ${c.line}; fill: ${c.back}; }
text { fill: ${c.text}; }
`;
    const base = `
.wire, .symbol, .plate, .port { fill: none; stroke-width: 1.2; stroke-linecap: round; stroke-linejoin: round; }
.symbol { stroke-linejoin: miter; }
.plate { stroke-width: 2; stroke-linecap: butt; }
text { font-family: "STIX Two Text", "Times New Roman", "Liberation Serif", Times, serif; font-size: 13.5px; font-style: italic; }
.index { font-size: 9.5px; font-style: normal; }
.value { font-size: 9.5px; font-style: normal; }
.pinName { font-size: 9px; font-style: normal; }
.sign { font-size: 12px; font-style: normal; text-anchor: middle; }
`;
    if (theme === 'dark') {
        return base + rules(darkColors);
    }
    return base + rules(lightColors) + (theme === 'auto' ? `@media (prefers-color-scheme: dark) {${rules(darkColors)}}\n` : '');
}

/** "vdd" as V with the index DD, "M12" as M with the index 12 */
export function splitName(name: string, isNet: boolean): { main: string, index: string } {
    const plain = name.replace(/!$/, '').replace(/^.*[./](?=[^./]+$)/, '');
    if (isNet) {
        const rail = /^v_?(dd|cc|ss|ee)(.*)$/i.exec(plain);
        if (rail) {
            return { main: 'V', index: rail[1].toUpperCase() + rail[2].replace(/^_/, ',') };
        }
        const voltage = /^(v)_?([a-z0-9+-].*)$/i.exec(plain);
        if (voltage) {
            return { main: 'V', index: voltage[2] };
        }
        const current = /^(i)_?(bias.*|ref.*|tail.*|out.*|in[pn_\d].*|ss|b\d*)$/i.exec(plain);
        if (current) {
            return { main: 'I', index: current[2] };
        }
        return { main: plain, index: '' };
    }
    // PDK devices are subcircuits, so that their names often have the letter twice
    const device = /^([a-z])_?([a-z0-9].*)$/i.exec(plain.replace(/^([a-z])(?=\1[a-z0-9_])/i, ''));
    return device ? { main: device[1].toUpperCase(), index: device[2] } : { main: plain, index: '' };
}

/** name of a subcircuit, with a number as its index */
function splitBlockName(name: string): { main: string, index: string } {
    const parts = /^(.*?[a-z])_?(\d+)$/i.exec(name.replace(/^.*[./](?=[^./]+$)/, ''));
    return parts ? { main: parts[1], index: parts[2] } : { main: name, index: '' };
}

function nameText(name: string, isNet: boolean, x: number, y: number, anchor: string, cls: string = 'name', isBlock: boolean = false): string {
    const { main, index } = isBlock ? splitBlockName(name) : splitName(name, isNet);
    const sub = index ? `<tspan class="index" dy="3">${escape(index)}</tspan>` : '';
    return `<text class="${cls}" x="${fixed(x)}" y="${fixed(y)}" text-anchor="${anchor}">${escape(main)}${sub}</text>`;
}

const fixed = (value: number) => String(Number(value.toFixed(2)));

class Pen {
    public parts: string[] = [];

    constructor(private x: number, private y: number, private o: Orientation) {}

    /** point of the symbol in pixels */
    public at(x: number, y: number): [number, number] {
        const p = orient({ x, y }, this.o);
        return [(this.x + p.x) * unit, (this.y + p.y) * unit];
    }

    public line(points: number[][], cls: string = 'symbol', isClosed: boolean = false): void {
        const text = points.map(([x, y], i) => (i === 0 ? 'M' : 'L') + this.at(x, y).map(fixed).join(',')).join(' ');
        this.parts.push(`<path class="${cls}" d="${text}${isClosed ? ' Z' : ''}"/>`);
    }

    public circle(x: number, y: number, r: number, cls: string = 'symbol'): void {
        const [cx, cy] = this.at(x, y);
        this.parts.push(`<circle class="${cls}" cx="${fixed(cx)}" cy="${fixed(cy)}" r="${fixed(r * unit)}"/>`);
    }

    /** half circles from point to point */
    public arcs(points: number[][], r: number): void {
        const isSwept = (this.o.mirror ? 1 : 0) + (this.o.flip ? 1 : 0) === 1 ? 0 : 1;
        const text = points.map(([x, y], i) => {
            const p = this.at(x, y).map(fixed).join(',');
            return i === 0 ? 'M' + p : `A${r * unit},${r * unit} 0 0 ${isSwept} ${p}`;
        }).join(' ');
        this.parts.push(`<path class="symbol" d="${text}"/>`);
    }

    /** filled arrow head with its tip at the first point */
    public arrow(x: number, y: number, dx: number, dy: number, size: number = 0.75): void {
        const length = Math.hypot(dx, dy);
        const [ux, uy] = [dx / length * size, dy / length * size];
        this.line([[x, y], [x - ux + uy * 0.42, y - uy - ux * 0.42], [x - ux - uy * 0.42, y - uy + ux * 0.42]], 'solid', true);
    }

    public sign(text: string, x: number, y: number): void {
        const [px, py] = this.at(x, y);
        this.parts.push(`<text class="sign" x="${fixed(px)}" y="${fixed(py + 4)}">${text}</text>`);
    }
}

function drawSymbol(pen: Pen, device: Device): void {
    const { kind } = device;
    switch (kind) {
        case 'nmos': case 'pmos': {
            pen.line([[0, -3], [0, -1.1], [-1.15, -1.1]]);
            pen.line([[0, 3], [0, 1.1], [-1.15, 1.1]]);
            pen.line([[-1.15, -1.5], [-1.15, 1.5]], 'plate');
            pen.line([[-1.75, -1.2], [-1.75, 1.2]], 'plate');
            pen.line([[-1.75, 0], [-3, 0]]);
            if (kind === 'nmos') {
                pen.arrow(0, 1.1, 1, 0);
            } else {
                pen.arrow(-1.0, -1.1, -1, 0);
            }
            break;
        }
        case 'njf': case 'pjf': {
            pen.line([[0, -3], [0, -0.9], [-1.4, -0.9]]);
            pen.line([[0, 3], [0, 0.9], [-1.4, 0.9]]);
            pen.line([[-1.4, -1.5], [-1.4, 1.5]], 'plate');
            pen.line([[-1.4, 0], [-3, 0]]);
            pen.arrow(kind === 'njf' ? -1.45 : -2.3, 0, kind === 'njf' ? 1 : -1, 0);
            break;
        }
        case 'npn': case 'pnp': {
            pen.line([[-1.5, -1.4], [-1.5, 1.4]], 'plate');
            pen.line([[-1.5, 0], [-3, 0]]);
            pen.line([[0, -3], [0, -1.7], [-1.5, -0.55]]);
            pen.line([[0, 3], [0, 1.7], [-1.5, 0.55]]);
            if (kind === 'npn') {
                pen.arrow(-0.12, 1.61, 1.5, 1.15);
            } else {
                pen.arrow(-1.38, -0.64, -1.5, 1.15);
            }
            break;
        }
        case 'res': {
            const points = [[0, -3], [0, -1.8]];
            for (let i = 0; i < 6; i++) {
                points.push([i % 2 === 0 ? 0.65 : -0.65, -1.5 + 0.6 * i]);
            }
            pen.line(points.concat([[0, 1.8], [0, 3]]));
            break;
        }
        case 'cap': case 'varactor': {
            pen.line([[0, -3], [0, -0.35]]);
            pen.line([[0, 3], [0, 0.35]]);
            pen.line([[-1.2, -0.35], [1.2, -0.35]], 'plate');
            pen.line([[-1.2, 0.35], [1.2, 0.35]], 'plate');
            if (kind === 'varactor') {
                pen.line([[-1.3, 1.3], [1.3, -1.3]]);
                pen.arrow(1.3, -1.3, 1, -1);
            }
            break;
        }
        case 'ind': {
            pen.line([[0, -3], [0, -2]]);
            pen.arcs([[0, -2], [0, -1], [0, 0], [0, 1], [0, 2]], 0.5);
            pen.line([[0, 2], [0, 3]]);
            break;
        }
        case 'diode': case 'zener': {
            pen.line([[0, -3], [0, 3]]);
            pen.line([[-1, -0.85], [1, -0.85], [0, 0.85]], 'solid', true);
            pen.line([[-1, 0.85], [1, 0.85]], 'plate');
            if (kind === 'zener') {
                pen.line([[-1, 0.85], [-1.35, 1.25]]);
                pen.line([[1, 0.85], [1.35, 0.45]]);
            }
            break;
        }
        case 'vsource': case 'isource': case 'vcontrolled': case 'icontrolled': {
            pen.line([[0, -3], [0, -1.4]]);
            pen.line([[0, 3], [0, 1.4]]);
            if (kind === 'vsource' || kind === 'isource') {
                pen.circle(0, 0, 1.4);
            } else {
                pen.line([[0, -1.4], [1.4, 0], [0, 1.4], [-1.4, 0]], 'symbol', true);
            }
            if (kind[0] === 'v') {
                pen.sign('+', 0, -0.6);
                pen.sign('\u2212', 0, 0.6);
            } else {
                pen.line([[0, -0.85], [0, 0.4]]);
                pen.arrow(0, 0.95, 0, 1);
            }
            if (device.pins.CP !== undefined) {
                pen.line([[-3, -1], [-2.2, -1]]);
                pen.line([[-3, 1], [-2.2, 1]]);
                pen.sign('+', -1.9, -1.2);
                pen.sign('\u2212', -1.9, 1.2);
            }
            break;
        }
        case 'switch': {
            pen.line([[0, -3], [0, -1.2]]);
            pen.line([[0, 3], [0, 1.2]]);
            pen.line([[0, 1.2], [-0.9, -1.2]]);
            if (device.pins.CP !== undefined) {
                pen.line([[-3, -1], [-2.2, -1]]);
                pen.line([[-3, 1], [-2.2, 1]]);
            }
            break;
        }
        case 'opamp': {
            pen.line([[-3, -3], [3, 0], [-3, 3]], 'symbol', true);
            const shape = getShape(device);
            Object.keys(shape.pins).forEach((name) => {
                const { x, y, dx } = shape.pins[name];
                if (dx !== 0) {
                    pen.line([[x, y], [x < 0 ? -3 : 3, y]]);
                } else {
                    const edge = Math.sign(y) * (3 - (x + 3) / 2);
                    pen.line([[x, y], [x, edge]]);
                }
                if (x < 0 && dx !== 0) {
                    pen.sign(opampPins.plus.test(name) ? '+' : '\u2212', x + 1.8, y * 0.9);
                }
            });
            break;
        }
        default: {
            const shape = getShape(device);
            const { l, t, r, b } = shape.body;
            pen.line([[l, t], [r, t], [r, b], [l, b]], 'symbol', true);
            Object.keys(shape.pins).forEach((name) => {
                const { x, y, dx, dy } = shape.pins[name];
                pen.line([[x, y], [x - dx, y - dy]]);
                const p = orient(shape.pins[name], (pen as any).o);
                const [px, py] = pen.at(x - 1.35 * dx, y - (dy < 0 ? -1.9 : dy > 0 ? 1.4 : 0));
                pen.parts.push(`<text class="pinName" x="${fixed(px)}" y="${fixed(py + (dy === 0 ? 3 : 0))}" text-anchor="${
                    dx === 0 ? 'middle' : p.dx < 0 ? 'start' : 'end'}">${escape(name)}</text>`);
            });
        }
    }
}

function drawDevice(item: Item, values: boolean): string {
    const { device, x, y, o } = item;
    const pen = new Pen(x, y, o);
    drawSymbol(pen, device);
    const texts = getTexts(device, device.name, values ? device.value : '', o);
    const { name, value } = texts;
    pen.parts.push(nameText(device.name, false, (x + name.x) * unit, (y + name.y) * unit, name.anchor, 'name', device.kind === 'block'));
    if (value) {
        pen.parts.push(`<text class="value" x="${fixed((x + value.x) * unit)}" y="${fixed((y + value.y) * unit - 1)}" text-anchor="${
            value.anchor}">${escape(device.value)}</text>`);
    }
    if (device.kind === 'block') {
        const [cx, cy] = pen.at(0, 0);
        pen.parts.push(`<text class="value" x="${fixed(cx)}" y="${fixed(cy + 3)}" text-anchor="middle">${escape(device.model)}</text>`);
    }
    const shape = getShape(device);
    const pins = {};
    Object.keys(shape.pins).filter((pin) => device.pins[pin] !== undefined).forEach((pin) => pins[pin] = pen.at(shape.pins[pin].x, shape.pins[pin].y));
    labelledPins(device).forEach((pin) => {
        // the bulk has the name of its net
        pen.line([[-1.15, 0], [0.4, 0]]);
        const [bx, by] = pen.at(0.7, 0);
        pen.parts.push(nameText(device.pins[pin], true, bx, by + 3.5, o.mirror ? 'end' : 'start', 'name bulk'));
    });
    return `<g class="device" data-name="${escape(device.name)}" data-kind="${device.kind}" data-pins="${
        escape(JSON.stringify(pins))}"><title>${escape(`${device.name} ${device.model} ${device.value}`.trim())}</title>${pen.parts.join('')}</g>`;
}

function drawTerminal(terminal: Terminal): string {
    const { kind, net, at, dx, dy } = terminal;
    const pen = new Pen(0, 0, { rotate: false, mirror: false, flip: false });
    const { x, y } = at;
    if (kind === 'ground') {
        // from a pin at the top the line turns around
        const gx = dy < 0 ? x + 1.4 : x + 2 * dx * (dy === 0 ? 1 : 0);
        const gy = dy < 0 ? y + 0.5 : y + 1;
        pen.line([[x, y], [gx, y], [gx, gy]]);
        pen.line([[gx - 0.9, gy], [gx + 0.9, gy]]);
        pen.line([[gx - 0.55, gy + 0.35], [gx + 0.55, gy + 0.35]]);
        pen.line([[gx - 0.2, gy + 0.7], [gx + 0.2, gy + 0.7]]);
        if (!/^(0|gnd!?|vss!?|ground)$/i.test(net) || !isGround(net)) {
            pen.parts.push(nameText(net, true, (gx + 0.9) * unit, (gy + 1) * unit, 'start'));
        }
    } else if (kind === 'supply') {
        const gx = x + 2 * dx * (dy === 0 ? 1 : 0);
        const gy = dy > 0 ? y + 1 : y - 1;
        pen.line([[x, y], [gx, y], [gx, gy]]);
        pen.line([[gx - 1, gy], [gx + 1, gy]]);
        pen.parts.push(nameText(net, true, gx * unit, (dy > 0 ? gy + 1.3 : gy - 0.5) * unit, 'middle'));
    } else {
        const isPort = kind === 'port';
        const distance = isPort ? 0.75 : 0.35;
        if (isPort) {
            pen.circle(x + dx * 0.28, y + dy * 0.28, 0.28, 'port');
        }
        const anchor = dx < 0 ? 'end' : dx > 0 ? 'start' : 'middle';
        const ty = dy < 0 ? y - (isPort ? 1 : 0.6) : dy > 0 ? y + (isPort ? 1.7 : 1.4) : y + 0.4;
        pen.parts.push(nameText(net, true, (x + dx * distance) * unit, ty * unit, anchor));
    }
    return `<g class="terminal" data-net="${escape(net)}" data-at="${fixed(x * unit)},${fixed(y * unit)}">${pen.parts.join('')}</g>`;
}

export function draw(problem: Problem, routing: Routing, theme: string): string {
    const parts: string[] = [];
    routing.wires.concat(routing.diagonals).forEach(({ net, from, to }) => {
        parts.push(`<line class="wire" data-net="${escape(net)}" x1="${from.x * unit}" y1="${from.y * unit}" x2="${to.x * unit}" y2="${to.y * unit}"/>`);
    });
    routing.junctions.forEach(({ x, y }) => parts.push(`<circle class="junction" cx="${x * unit}" cy="${y * unit}" r="2.6"/>`));
    routing.rails.forEach((rail) => {
        const xs = [];
        routing.items.forEach((item) => {
            const shape = getShape(item.device);
            Object.keys(shape.pins).filter((pin) => item.device.pins[pin] === rail.net).forEach((pin) => {
                const p = orient(shape.pins[pin], item.o);
                if (p.dy < 0 && item.y + p.y - 1 === rail.y && item.x + p.x >= rail.from && item.x + p.x <= rail.to) {
                    xs.push(item.x + p.x);
                }
            });
        });
        const stubs = xs.map((x) => `<line class="wire" data-net="${escape(rail.net)}" x1="${x * unit}" y1="${(rail.y + 1) * unit}" x2="${x * unit}" y2="${rail.y * unit}"/>`);
        // one device has the name above, a long line at its end
        const isLong = xs.length > 1;
        const label = isLong ? nameText(rail.net, true, (rail.to + rail.right) * unit + 4, rail.y * unit + 4, 'start')
            : nameText(rail.net, true, xs[0] * unit, rail.y * unit - 5, 'middle');
        const [from, to] = isLong ? [rail.from - rail.left, rail.to + rail.right] : [xs[0] - Math.min(1, rail.left), xs[0] + Math.min(1, rail.right)];
        parts.push(`<g class="rail">${stubs.join('')}<line class="wire" data-net="${escape(rail.net)}" x1="${from * unit}" y1="${rail.y * unit}" x2="${to * unit}" y2="${rail.y * unit}"/>${label}</g>`);
    });
    routing.terminals.forEach((terminal) => parts.push(drawTerminal(terminal)));
    routing.items.forEach((item) => parts.push(drawDevice(item, problem.values)));
    const { l, t, r, b } = getBounds(problem, routing);
    const [w, h] = [(r - l) * unit, (b - t) * unit];
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${fixed(w)}" height="${fixed(h)}" viewBox="${fixed(l * unit)} ${fixed(t * unit)} ${fixed(w)} ${fixed(h)}">
<style>${getStyle(theme)}</style>
<rect class="background" x="${fixed(l * unit)}" y="${fixed(t * unit)}" width="${fixed(w)}" height="${fixed(h)}"/>
${parts.join('\n')}
</svg>
`;
}

function getBounds(problem: Problem, routing: Routing) {
    const box = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    const add = (l: number, t: number, r: number, b: number) => {
        box.l = Math.min(box.l, l);
        box.t = Math.min(box.t, t);
        box.r = Math.max(box.r, r);
        box.b = Math.max(box.b, b);
    };
    routing.items.forEach(({ device, x, y, o }) => {
        const shape = getShape(device);
        Object.keys(shape.pins).forEach((pin) => {
            const p = orient(shape.pins[pin], o);
            add(x + p.x, y + p.y, x + p.x, y + p.y);
        });
        const texts = getTexts(device, device.name, problem.values ? device.value : '', o);
        [texts.name, texts.value].filter(Boolean).forEach(({ rect }) => add(x + rect.l, y + rect.t, x + rect.r, y + rect.b));
        labelledPins(device).forEach((pin) => add(x, y, x + (o.mirror ? -1 : 1) * (1 + textWidth(device.pins[pin])), y));
    });
    routing.wires.forEach(({ from, to }) => add(Math.min(from.x, to.x), Math.min(from.y, to.y), Math.max(from.x, to.x), Math.max(from.y, to.y)));
    routing.terminals.forEach(({ net, at, dx, dy, kind }) => {
        const width = textWidth(net) + 1;
        if (kind === 'ground' || kind === 'supply') {
            add(at.x + 2 * dx - 1, at.y - (kind === 'supply' ? 2.5 : 0), at.x + 2 * dx + (dy < 0 ? 1.4 : 0) + (kind === 'supply' ? 1 : /^(0|gnd!?|vss!?)$/i.test(net) ? 1 : 1 + width), at.y + (kind === 'supply' && dy > 0 ? 2.6 : 2));
        } else if (dx !== 0) {
            add(Math.min(at.x, at.x + dx * width), at.y - 1, Math.max(at.x, at.x + dx * width), at.y + 1);
        } else {
            add(at.x - width / 2, Math.min(at.y, at.y + 2 * dy), at.x + width / 2, Math.max(at.y, at.y + 2 * dy));
        }
    });
    routing.rails.forEach((rail) => add(rail.from - rail.left, rail.y - 1.6, rail.to + rail.right + 0.6 + textWidth(rail.net), rail.y));
    return { l: box.l - 1.5, t: box.t - 1.5, r: box.r + 1.5, b: box.b + 1.5 };
}
