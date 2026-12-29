// The model of an analog circuit that the readers create and the drawing uses

export type Kind = 'nmos' | 'pmos' | 'npn' | 'pnp' | 'njf' | 'pjf' | 'res' | 'cap' | 'ind' | 'diode' | 'zener'
    | 'varactor' | 'vsource' | 'isource' | 'vcontrolled' | 'icontrolled' | 'switch' | 'opamp' | 'block';

export type Direction = 'input' | 'output' | 'inout';

export interface Device {
    name: string;
    kind: Kind;
    /** pin name to net name */
    pins: { [pin: string]: string };
    model: string;
    params: { [name: string]: string };
    /** text below the name, such as 10/0.13 or 1.5 p */
    value: string;
    /** identical devices in parallel that this one stands for */
    count?: number;
}

export interface Circuit {
    name: string;
    ports: string[];
    /** directions that the netlist states, as xschem does */
    directions: { [port: string]: Direction };
    devices: Device[];
}

export interface Library {
    /** content outside of any subcircuit */
    top: Circuit;
    subckts: Map<string, Circuit>;
    warnings: string[];
}

const groundNames = /^(0|[ad]?gnd[ad]?\d*|[adp]?vss[a-z]?\d*(_.*)?|vgnd|vnb|vsub|sub|vee[a-z]?|ground|avss|dvss|gnd[_a-z]*)$/i;
const supplyNames = /^([adp]?vdd[a-z]?\d*(_.*)?|vcc[a-z]?\d*(_.*)?|vpwr|vpb|vdd[_a-z0-9]*|avdd.*|dvdd.*|vbat|vsup(ply)?)$/i;

const strip = (net: string) => net.replace(/!$/, '').replace(/^.*[./]/, '');

export function isGround(net: string): boolean {
    return groundNames.test(strip(net));
}

export function isSupply(net: string): boolean {
    return supplyNames.test(strip(net)) && !isGround(net);
}

/** kind of the device behind a model or PDK cell name */
export function kindOfModel(model: string, pins: number): Kind | null {
    const m = model.toLowerCase();
    if (pins >= 3 && /(^|[^a-z])(n(mos|fet|ch|mosfet)|nmos.*|nfet.*|nch.*)/.test(m) || pins >= 3 && /nmos|nfet|_nch/.test(m)) {
        return 'nmos';
    }
    if (pins >= 3 && /pmos|pfet|(^|_)pch/.test(m)) {
        return 'pmos';
    }
    if (pins >= 3 && /npn/.test(m)) {
        return 'npn';
    }
    if (pins >= 3 && /pnp/.test(m)) {
        return 'pnp';
    }
    if (/varicap|varactor|sg13_[hl]v_svaricap|(^|_)var(_|$)/.test(m)) {
        return 'varactor';
    }
    if (/(^|_)(cap|cmim|mim|cmom|mom|rfcmim|cpar|moscap|cparasitic)|cap_|capacitor|(^|_)vpp/.test(m)) {
        return 'cap';
    }
    if (/(^|_)(res|rppd|rsil|rhigh|rpoly|rnw|npolyf|ppolyf|nplus_u|pplus_u|rm\d|tm\d*_res|rmetal)|res_|resistor|poly_res/.test(m)) {
        return 'res';
    }
    if (/(^|_)ind(uctor|\d|_|$)|inductor/.test(m)) {
        return 'ind';
    }
    if (/zener/.test(m)) {
        return 'zener';
    }
    if (/diode|(^|_)(dio|dantenna|dpantenna|d[np]w?|schottky)/.test(m)) {
        return 'diode';
    }
    return null;
}

const pinNames: { [kind: string]: string[] } = {
    nmos: ['D', 'G', 'S', 'B'], pmos: ['D', 'G', 'S', 'B'], njf: ['D', 'G', 'S'], pjf: ['D', 'G', 'S'],
    npn: ['C', 'B', 'E', 'S'], pnp: ['C', 'B', 'E', 'S'],
    vcontrolled: ['P', 'N', 'CP', 'CN'], icontrolled: ['P', 'N', 'CP', 'CN'], switch: ['P', 'N', 'CP', 'CN'],
    varactor: ['P', 'N', 'B', 'X'],
};

export function namePins(kind: Kind, nets: string[]): { [pin: string]: string } {
    const names = pinNames[kind] || ['P', 'N', 'B'];
    const pins = {};
    nets.forEach((net, i) => pins[names[i] || `X${i}`] = net);
    return pins;
}

const suffixes = { t: 1e12, g: 1e9, meg: 1e6, k: 1e3, m: 1e-3, u: 1e-6, n: 1e-9, p: 1e-12, f: 1e-15, a: 1e-18 };

export function parseNumber(text: string, isSpectre: boolean): number {
    const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([a-z\u00b5]*)$/i.exec(String(text || '').trim());
    if (!m) {
        return NaN;
    }
    const unit = m[2].replace('\u00b5', 'u');
    let factor = 1;
    if (isSpectre && /^[TGMKkmunpfa]/.test(unit)) {
        factor = { T: 1e12, G: 1e9, M: 1e6, K: 1e3 }[unit[0]] || suffixes[unit[0]];
    } else if (/^meg/i.test(unit)) {
        factor = 1e6;
    } else if (unit) {
        factor = suffixes[unit[0].toLowerCase()] || 1;
    }
    return Number(m[1]) * factor;
}

const round = (value: number) => String(Number(value.toPrecision(4)));

/** 1.5e-12 as "1.5 p" */
export function formatNumber(value: number): string {
    if (value === 0 || !isFinite(value)) {
        return String(value);
    }
    const units: [number, string][] = [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'],
        [1e-6, '\u00b5'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f'], [1e-18, 'a']];
    const [factor, unit] = units.find(([f]) => Math.abs(value) >= f * 0.99999) || units[units.length - 1];
    return round(value / factor) + (unit ? '\u2009' + unit : '');
}

function clean(text: string): string {
    const plain = text.replace(/^[{'"]|[}'"]$/g, '').trim();
    return plain.length > 14 ? plain.slice(0, 12) + '\u2026' : plain;
}

/** text for the value of a device */
export function describe(kind: Kind, params: { [name: string]: string }, value: string, isSpectre: boolean): string {
    const get = (...names: string[]) => {
        const key = Object.keys(params).find((p) => names.includes(p.toLowerCase()));
        return key === undefined ? undefined : params[key];
    };
    const number = (text: string) => {
        const parsed = parseNumber(text, isSpectre);
        return isNaN(parsed) ? clean(text) : formatNumber(parsed);
    };
    // lengths in micrometers, PDKs give them with or without the unit
    const length = (text: string) => {
        const parsed = parseNumber(text, isSpectre);
        return isNaN(parsed) ? clean(text) : round(parsed < 1e-3 ? parsed * 1e6 : parsed);
    };
    const times = () => {
        const m = get('m', 'mult', 'mf');
        return m !== undefined && parseNumber(m, isSpectre) !== 1 ? ` \u00d7${clean(m)}` : '';
    };
    const w = get('w', 'wr');
    const l = get('l', 'lr');
    switch (kind) {
        case 'nmos': case 'pmos': case 'njf': case 'pjf':
            return w !== undefined && l !== undefined ? length(w) + '/' + length(l) + times() : '';
        case 'npn': case 'pnp': {
            const n = get('nx', 'area', 'm');
            return n !== undefined && parseNumber(n, isSpectre) !== 1 ? `\u00d7${clean(n)}` : '';
        }
        case 'res': case 'cap': case 'ind': case 'varactor': {
            const main = value || get({ res: 'r', cap: 'c', ind: 'l', varactor: 'c' }[kind], 'value', 'val');
            if (main !== undefined && main !== '') {
                return number(main) + times();
            }
            return w !== undefined && l !== undefined ? length(w) + '\u00d7' + length(l) + times() : '';
        }
        case 'vsource': case 'isource': {
            const main = value || get('dc', 'mag', 'val0', 'ampl');
            return main === undefined ? '' : main.split(/\s+/).slice(0, 2).map(number).join(' ');
        }
        case 'vcontrolled': case 'icontrolled': {
            const main = value || get('gain', 'gm');
            return main === undefined ? '' : number(main);
        }
        default:
            return '';
    }
}

/** replaces the instances of subcircuits by their content */
export function flatten(library: Library, circuit: Circuit, depth: number = Infinity): Circuit {
    const devices: Device[] = [];
    circuit.devices.forEach((device) => {
        const inner = device.kind === 'block' || device.kind === 'opamp' ? library.subckts.get(device.model.toLowerCase()) : null;
        if (!inner || depth <= 0) {
            devices.push(device);
            return;
        }
        const nets = inner.ports.map((port) => device.pins[port]);
        const rename = (net: string) => {
            const i = inner.ports.indexOf(net);
            if (i >= 0) {
                return nets[i] || net;
            }
            return net === '0' || /!$/.test(net) ? net : `${device.name}.${net}`;
        };
        flatten(library, inner, depth - 1).devices.forEach((d) => {
            const pins = {};
            Object.keys(d.pins).forEach((pin) => pins[pin] = rename(d.pins[pin]));
            devices.push({ ...d, name: `${device.name}.${d.name}`, pins });
        });
    });
    return { ...circuit, devices };
}
