// Pins and outlines of the symbols. The unit is one step of the routing grid.
import { Device, Kind, isGround, isSupply } from './circuit';
import { opampPins } from './read';

export interface Pin {
    x: number;
    y: number;
    /** direction in which the wire leaves the symbol */
    dx: number;
    dy: number;
}

export interface Rect {
    l: number;
    t: number;
    r: number;
    b: number;
}

export interface Orientation {
    /** quarter turn, then mirror at the vertical axis, then at the horizontal one */
    rotate: boolean;
    mirror: boolean;
    flip: boolean;
}

export interface Text {
    x: number;
    y: number;
    anchor: 'start' | 'middle' | 'end';
    rect: Rect;
}

export interface Shape {
    pins: { [pin: string]: Pin };
    body: Rect;
}

export const isMos = (kind: Kind) => kind === 'nmos' || kind === 'pmos' || kind === 'njf' || kind === 'pjf';
export const isBjt = (kind: Kind) => kind === 'npn' || kind === 'pnp';
export const isTransistor = (kind: Kind) => isMos(kind) || isBjt(kind);
export const isBox = (kind: Kind) => kind === 'block' || kind === 'opamp';
export const isPassive = (kind: Kind) => !isTransistor(kind) && !isBox(kind);

/** control pin and the pins of the main current, the upper one first */
export function mainPins(kind: Kind): { control: string, upper: string, lower: string } {
    switch (kind) {
        case 'nmos': case 'njf': return { control: 'G', upper: 'D', lower: 'S' };
        case 'pmos': case 'pjf': return { control: 'G', upper: 'S', lower: 'D' };
        case 'npn': return { control: 'B', upper: 'C', lower: 'E' };
        case 'pnp': return { control: 'B', upper: 'E', lower: 'C' };
        default: return { control: null, upper: 'P', lower: 'N' };
    }
}

/** supply pins of an operational amplifier and a bulk at its usual net are not drawn */
export function isHidden(device: Device, pin: string): boolean {
    const net = device.pins[pin];
    return device.kind === 'opamp' && !opampPins.plus.test(pin) && !opampPins.minus.test(pin) && !opampPins.out.test(pin)
        && (isGround(net) || isSupply(net));
}

/** pins that get the name of their net instead of a wire */
export function labelledPins(device: Device): string[] {
    const { pins, kind } = device;
    if (isMos(kind) && pins.B !== undefined) {
        const isUsual = pins.B === pins.S || (kind[0] === 'n' ? isGround(pins.B) : isSupply(pins.B));
        return isUsual ? [] : ['B'];
    }
    return [];
}

const outputNames = /^(v?o(ut)?[_a-z]*\d*|q[nb]?\d*|y\d*|z\d*|.*_?out.*|.*_o|co|sum)$/i;

export function getShape(device: Device): Shape {
    const { kind, pins } = device;
    if (isTransistor(kind)) {
        const { control, upper, lower } = mainPins(kind);
        return {
            pins: {
                [upper]: { x: 0, y: -3, dx: 0, dy: -1 },
                [lower]: { x: 0, y: 3, dx: 0, dy: 1 },
                [control]: { x: -3, y: 0, dx: -1, dy: 0 },
            },
            body: { l: -2, t: -2, r: 0, b: 2 },
        };
    }
    if (kind === 'opamp') {
        const shape: Shape = { pins: {}, body: { l: -3, t: -3, r: 3, b: 3 } };
        Object.keys(pins).forEach((pin) => {
            if (opampPins.plus.test(pin)) {
                shape.pins[pin] = { x: -4, y: 2, dx: -1, dy: 0 };
            } else if (opampPins.minus.test(pin)) {
                shape.pins[pin] = { x: -4, y: -2, dx: -1, dy: 0 };
            } else if (opampPins.out.test(pin)) {
                shape.pins[pin] = { x: 4, y: 0, dx: 1, dy: 0 };
            }
        });
        // supplies and bias pins are at the upper and lower edge
        const others = Object.keys(pins).filter((pin) => !shape.pins[pin] && !isHidden(device, pin));
        const lower = others.filter((pin) => isGround(pins[pin]) || isGround(pin) || !(isSupply(pins[pin]) || isSupply(pin)));
        others.filter((pin) => !lower.includes(pin)).forEach((pin, i) => shape.pins[pin] = { x: -1 + 2 * i, y: -3, dx: 0, dy: -1 });
        lower.forEach((pin, i) => shape.pins[pin] = { x: -1 + 2 * i, y: 3, dx: 0, dy: 1 });
        return shape;
    }
    if (kind === 'block') {
        const names = Object.keys(pins);
        const top = names.filter((pin) => isSupply(pins[pin]) || isSupply(pin));
        const bottom = names.filter((pin) => isGround(pins[pin]) || isGround(pin));
        const rest = names.filter((pin) => !top.includes(pin) && !bottom.includes(pin));
        let right = rest.filter((pin) => outputNames.test(pin));
        let left = rest.filter((pin) => !right.includes(pin));
        if (right.length === 0 && left.length > 1) {
            right = left.slice(Math.ceil(left.length / 2));
            left = left.slice(0, Math.ceil(left.length / 2));
        }
        const text = (list: string[]) => Math.max(0, ...list.map((pin) => pin.length)) * 0.62;
        const w = Math.max(3, Math.ceil((text(left) + text(right) + 2) / 2), top.length + 1, bottom.length + 1,
            Math.ceil(device.model.length * 0.34));
        const h = Math.max(2, left.length, right.length) + (top.length || bottom.length ? 1 : 0);
        const shape: Shape = { pins: {}, body: { l: -w, t: -h, r: w, b: h } };
        const side = (list: string[], x: number, dx: number) => list.forEach((pin, i) => {
            shape.pins[pin] = { x, y: 2 * i - list.length + 1, dx, dy: 0 };
        });
        side(left, -w - 1, -1);
        side(right, w + 1, 1);
        top.forEach((pin, i) => shape.pins[pin] = { x: 2 * i - top.length + 1, y: -h - 1, dx: 0, dy: -1 });
        bottom.forEach((pin, i) => shape.pins[pin] = { x: 2 * i - bottom.length + 1, y: h + 1, dx: 0, dy: 1 });
        return shape;
    }
    const shape: Shape = {
        pins: { P: { x: 0, y: -3, dx: 0, dy: -1 }, N: { x: 0, y: 3, dx: 0, dy: 1 } },
        body: { l: -1, t: -2, r: 1, b: 2 },
    };
    if (/source$|controlled$/.test(kind)) {
        shape.body.l = -1.4;
        shape.body.r = 1.4;
    }
    if (pins.CP !== undefined) {
        shape.pins.CP = { x: -3, y: -1, dx: -1, dy: 0 };
        shape.pins.CN = { x: -3, y: 1, dx: -1, dy: 0 };
        shape.body.l = -2;
    }
    return shape;
}

export function orient<T extends { x: number, y: number }>(p: T, o: Orientation): T {
    let { x, y } = p;
    let { dx, dy } = p as any;
    if (o.rotate) {
        [x, y] = [-y, x];
        [dx, dy] = [-dy, dx];
    }
    if (o.mirror) {
        x = -x;
        dx = -dx;
    }
    if (o.flip) {
        y = -y;
        dy = -dy;
    }
    return { ...p, x: x + 0, y: y + 0, ...(dx === undefined ? {} : { dx: dx + 0, dy: dy + 0 }) };
}

export function orientRect(rect: Rect, o: Orientation): Rect {
    const a = orient({ x: rect.l, y: rect.t }, o);
    const b = orient({ x: rect.r, y: rect.b }, o);
    return { l: Math.min(a.x, b.x), t: Math.min(a.y, b.y), r: Math.max(a.x, b.x), b: Math.max(a.y, b.y) };
}

/** width of a name with an index, in grid steps */
export function textWidth(text: string, isSmall: boolean = false): number {
    return isSmall ? 0.56 * text.length : 0.35 + 0.58 * text.length;
}

/** places of the name and the value of a device relative to its center */
export function getTexts(device: Device, name: string, value: string, o: Orientation): { name: Text, value: Text | null } {
    const body = orientRect(getShape(device).body, o);
    const nameWidth = textWidth(name);
    const valueWidth = value ? textWidth(value, true) : 0;
    const at = (x: number, y: number, anchor: Text['anchor'], width: number): Text => {
        const l = anchor === 'start' ? x : anchor === 'end' ? x - width : x - width / 2;
        return { x, y, anchor, rect: { l, t: y - 1, r: l + width, b: y + 0.25 } };
    };
    if (isBox(device.kind)) {
        const isOpamp = device.kind === 'opamp';
        const x = isOpamp ? 1.2 : body.r - 0.2;
        return { name: isOpamp ? at(x * (o.mirror ? -1 : 1), body.t + 0.4, o.mirror ? 'end' : 'start', nameWidth)
            : at(body.l, body.t - 0.5, 'start', nameWidth), value: null };
    }
    if (o.rotate) {
        const isMosfet = isTransistor(device.kind);
        // the control pin leaves at the upper or lower side
        const controlTop = isMosfet && !o.flip;
        const nameY = controlTop ? body.b + 1.4 : body.t - 0.5;
        const valueY = isMosfet ? (controlTop ? nameY + 1.2 : nameY - 1.2) : body.b + 1.3;
        return { name: at(0, nameY, 'middle', nameWidth), value: value ? at(0, valueY, 'middle', valueWidth) : null };
    }
    const isLeft = o.mirror;
    const x = isTransistor(device.kind) ? 0.6 : /source$|controlled$/.test(device.kind) ? 1.8 : device.kind === 'cap' || device.kind === 'varactor' ? 1.6 : 1.2;
    // a labelled bulk needs the middle
    const shift = labelledPins(device).length > 0 ? 1.6 : 0;
    const y0 = (value ? 0 : 0.45) + shift;
    return {
        name: at(isLeft ? -x : x, y0, isLeft ? 'end' : 'start', nameWidth),
        value: value ? at(isLeft ? -x : x, y0 + 1.25, isLeft ? 'end' : 'start', valueWidth) : null,
    };
}
