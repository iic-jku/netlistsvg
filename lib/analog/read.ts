// Reads SPICE (ngspice, HSPICE, CDL, xschem) and Spectre netlists
import { Circuit, Device, Direction, Kind, Library, describe, kindOfModel, namePins, parseNumber } from './circuit';

type Models = Map<string, Kind>;

interface Raw {
    name: string;
    nets: string[];
    model: string;
    /** kind that the first letter or the master states */
    kind: Kind | null;
    params: { [name: string]: string };
    value: string;
    isSpectre: boolean;
}

interface Scope {
    circuit: Circuit;
    raw: Raw[];
}

const analyses = /^(tran|dc|ac|noise|pss|pac|pnoise|psp|pxf|pstb|hb|hbac|hbnoise|sp|stb|xf|sens|options|montecarlo|sweep|info|altergroup|alter|set|shell|check|envlp|qpss|qpnoise|dcmatch|fourier|assert)$/;

const spectreMasters: { [master: string]: Kind } = {
    resistor: 'res', capacitor: 'cap', inductor: 'ind', vsource: 'vsource', isource: 'isource', port: 'vsource',
    diode: 'diode', vcvs: 'vcontrolled', ccvs: 'vcontrolled', vccs: 'icontrolled', cccs: 'icontrolled',
    relay: 'switch', switch: 'switch', bsource: 'vsource',
};

export function isSpectreText(text: string, file: string = ''): boolean {
    if (/\.scs$/i.test(file) || /^\s*simulator\s+lang\s*=\s*spectre/mi.test(text)) {
        return true;
    }
    return !/^\s*\.(subckt|end|model|include|lib|param)/mi.test(text)
        && (/^\s*(inline\s+)?subckt\s+\S+/m.test(text) || /^\s*[\w\\]+\s*\([^)]*\)\s*\w+/m.test(text));
}

// splits at spaces, but keeps quotes, braces and parentheses together
function tokenize(line: string): string[] {
    const tokens: string[] = [];
    let token = '';
    let depth = 0;
    let quote = '';
    for (const c of line.replace(/\s*=\s*/g, '=')) {
        if (quote) {
            token += c;
            quote = c === quote ? '' : quote;
        } else if (c === '\'' || c === '"') {
            quote = c;
            token += c;
        } else if (/[({[]/.test(c)) {
            depth++;
            token += c;
        } else if (/[)}\]]/.test(c)) {
            depth = Math.max(0, depth - 1);
            token += c;
        } else if (/[\s,]/.test(c) && depth === 0) {
            if (token) {
                tokens.push(token);
            }
            token = '';
        } else {
            token += c;
        }
    }
    return token ? tokens.concat(token) : tokens;
}

function splitParams(tokens: string[]): { words: string[], params: { [name: string]: string } } {
    const params = {};
    const words = tokens.filter((token) => {
        const at = token.indexOf('=');
        if (at > 0 && !/^['"{]/.test(token)) {
            params[token.slice(0, at)] = token.slice(at + 1);
            return false;
        }
        return !/^params:$/i.test(token);
    });
    return { words, params };
}

export function readNetlist(text: string, file: string = ''): Library {
    const newCircuit = (name: string): Circuit => ({ name, ports: [], directions: {}, devices: [] });
    let isSpectre = isSpectreText(text, file);
    const top: Scope = { circuit: newCircuit(''), raw: [] };
    const subckts = new Map<string, Scope>();
    const models: Models = new Map();
    const warnings: string[] = [];
    const stack: Scope[] = [top];
    // SPICE names do not depend on the case, the first spelling is used
    const spelling = new Map<string, string>();
    const spell = (net: string, spectre: boolean) => {
        if (spectre) {
            return net.replace(/\\/g, '');
        }
        const key = net.toLowerCase();
        if (!spelling.has(key)) {
            spelling.set(key, net);
        }
        return spelling.get(key);
    };

    const physical = text.replace(/\r/g, '').split('\n');
    const logical: { line: string, isSpectre: boolean }[] = [];
    let isContinued = false;
    let isControl = false;
    physical.forEach((full, i) => {
        let line = full;
        const lang = /^\s*simulator\s+lang\s*=\s*(\w+)/i.exec(line);
        if (lang) {
            isSpectre = lang[1].toLowerCase() === 'spectre';
            return;
        }
        // xschem writes the pins of the top level as comments
        const pin = /^\*\.(ipin|opin|iopin)\s+(\S+)/i.exec(line);
        const commented = /^\*\*\.subckt\s+(.*)/i.exec(line);
        if (pin || commented) {
            const circuit = stack[0].circuit;
            if (commented) {
                const words = commented[1].trim().split(/\s+/);
                circuit.name = words[0];
                circuit.ports = splitParams(words.slice(1)).words.map((w) => spell(w, false));
            } else {
                logical.push({ line: `*pin ${pin[1].toLowerCase()} ${pin[2]}`, isSpectre: false });
            }
            return;
        }
        // CDL states the directions as "*.PININFO in:I out:O"
        const info = /^\*\.pininfo\s+(.*)/i.exec(line);
        if (info) {
            info[1].trim().split(/\s+/).forEach((entry) => {
                const [net, direction] = entry.split(':');
                const word = { I: 'ipin', O: 'opin' }[(direction || '').toUpperCase()] || 'iopin';
                logical.push({ line: `*pin ${word} ${net}`, isSpectre: false });
            });
            return;
        }
        if (/^\s*\*/.test(line)) {
            return;
        }
        line = isSpectre ? line.replace(/\/\/.*$/, '') : line.replace(/\s+\$.*$|;.*$/, '').replace(/\s\/\/.*$/, '');
        if (/^\s*\.control/i.test(line)) {
            isControl = true;
        }
        if (isControl) {
            isControl = !/^\s*\.endc/i.test(line);
            return;
        }
        if (!line.trim()) {
            return;
        }
        // the first line of a SPICE file is a title
        if (i === 0 && !isSpectre && !/^\s*\./.test(line) && !looksLikeElement(line)) {
            return;
        }
        if (isContinued) {
            logical[logical.length - 1].line += ' ' + line.trim().replace(/\\$/, '');
        } else if (/^\s*\+/.test(line) && logical.length > 0) {
            logical[logical.length - 1].line += ' ' + line.trim().slice(1).replace(/\\$/, '');
        } else {
            logical.push({ line: line.trim().replace(/\\$/, ''), isSpectre });
        }
        isContinued = /\\\s*$/.test(line);
    });

    const setDirection = (word: string, net: string) => {
        const direction: Direction = word === 'ipin' ? 'input' : word === 'opin' ? 'output' : 'inout';
        const circuit = stack[stack.length - 1].circuit;
        const name = spell(net, false);
        circuit.directions[name] = direction;
    };

    logical.forEach((entry) => {
        const { line } = entry;
        const scope = stack[stack.length - 1];
        const tokens = tokenize(line);
        const first = tokens[0].toLowerCase();
        if (first === '*pin') {
            setDirection(tokens[1], tokens[2]);
            return;
        }
        const spectre = entry.isSpectre;
        const isInline = spectre && first === 'inline';
        const keyword = isInline ? tokens[1].toLowerCase() : first;
        if (keyword === '.subckt' || keyword === '.macro' || (spectre && keyword === 'subckt')) {
            const rest = line.replace(/[()]/g, spectre ? ' ' : '$&').trim().split(/\s+/).slice(isInline ? 2 : 1);
            const { words } = splitParams(rest);
            const circuit = newCircuit(words[0]);
            circuit.ports = words.slice(1).map((w) => spell(w, spectre));
            const inner = { circuit, raw: [] };
            subckts.set(words[0].toLowerCase(), inner);
            stack.push(inner);
            return;
        }
        if (keyword === '.ends' || keyword === '.eom' || (spectre && keyword === 'ends')) {
            if (stack.length > 1) {
                stack.pop();
            }
            return;
        }
        if (keyword === '.model' || (spectre && keyword === 'model')) {
            const type = (tokens[2] || '').replace(/\(.*$/, '').toLowerCase();
            const polarity = /\btype\s*=\s*([np])/i.exec(line);
            const kind = ({ nmos: 'nmos', pmos: 'pmos', npn: 'npn', pnp: 'pnp', d: 'diode', diode: 'diode', r: 'res',
                res: 'res', c: 'cap', cap: 'cap', l: 'ind', njf: 'njf', pjf: 'pjf', sw: 'switch',
                csw: 'switch' } as { [t: string]: Kind })[type];
            if (kind) {
                models.set(tokens[1].toLowerCase(), kind);
            } else if (polarity) {
                const isBjt = /bjt|vbic|hicum|mextram/.test(type);
                const isN = polarity[1].toLowerCase() === 'n';
                models.set(tokens[1].toLowerCase(), isBjt ? (isN ? 'npn' : 'pnp') : (isN ? 'nmos' : 'pmos'));
            }
            return;
        }
        if (first[0] === '.' || /^(include|ahdl_include|library|section|endsection|endlibrary|global|parameters|save|real|if|else|statistics|ic|nodeset|\}|\{)$/.test(first)) {
            return;
        }
        const raw = spectre ? readSpectreInstance(line, spell) : readSpiceElement(tokens, spell);
        if (raw) {
            scope.raw.push(raw);
        } else if (!spectre || !analyses.test((tokens[1] || '').toLowerCase())) {
            warnings.push(`Skipped "${line.length > 60 ? line.slice(0, 57) + '...' : line}"`);
        }
    });

    const finish = (scope: Scope): Circuit => {
        scope.circuit.devices = scope.raw.map((raw) => toDevice(raw, models, subckts));
        return scope.circuit;
    };
    const library: Library = { top: finish(top), subckts: new Map(), warnings };
    subckts.forEach((scope, name) => library.subckts.set(name, finish(scope)));
    return library;
}

// a title such as "Resistor divider" is not an element
function looksLikeElement(line: string): boolean {
    const { words, params } = splitParams(tokenize(line));
    if (/^[rcl]/i.test(words[0])) {
        return words.length >= 3 && (!isNaN(parseNumber(words[3], false)) || Object.keys(params).length > 0 || /^\{/.test(words[3]));
    }
    if (/^[vi]/i.test(words[0])) {
        return words.length >= 4 && /^([-+.\d{]|dc$|ac$|pulse|sin|pwl)/i.test(words[3]);
    }
    return /^[mqdjxegfhsb]/i.test(words[0]) && words.length >= 4 && /\d|_/.test(words[0]);
}

function readSpiceElement(tokens: string[], spell: (net: string, spectre: boolean) => string): Raw | null {
    const { words, params } = splitParams(tokens.filter((t) => t !== '/'));
    const name = words[0];
    const letter = name[0].toLowerCase();
    const nets = (n: number) => words.slice(1, 1 + n).map((w) => spell(w, false));
    const make = (kind: Kind | null, n: number, model: string, value: string = ''): Raw | null =>
        words.length > n ? { name, nets: nets(n), model: model || '', kind, params, value, isSpectre: false } : null;
    switch (letter) {
        case 'r': case 'c': case 'l': {
            const kind = { r: 'res', c: 'cap', l: 'ind' }[letter] as Kind;
            const rest = words.slice(3);
            const isValue = (word: string) => !isNaN(parseNumber(word, false)) || /^[{'"]/.test(word);
            const value = rest.find(isValue) || '';
            // CDL writes "C0 a b sub cap_model" and "R0 a b $[model]"
            const model = rest.find((word) => !isValue(word) && !/^\$/.test(word)) || '';
            return make(kind, 2, model, value);
        }
        case 'd':
            return make('diode', 2, words[3]);
        case 'm': {
            // the model follows the last net, HSPICE may leave out the bulk
            const n = words.length >= 6 ? 4 : Math.min(4, words.length - 2);
            return make(null, n, words[1 + n]);
        }
        case 'q': {
            const isFour = words.length >= 6 && isNaN(parseNumber(words[5], false));
            return make(null, isFour ? 4 : 3, words[isFour ? 5 : 4]);
        }
        case 'j':
            return make(null, 3, words[4]);
        case 'v': case 'i': {
            const source = words.slice(3).filter((w) => !/^dc$/i.test(w));
            const value = /^(ac|sin|pulse|pwl|exp|sffm|am)/i.test(source[0] || '')
                ? source[0].replace(/\(.*$/, '').toUpperCase() + (/^ac$/i.test(source[0]) && source[1] ? ' ' + source[1] : '')
                : source[0] || '';
            return make(letter === 'v' ? 'vsource' : 'isource', 2, '', value);
        }
        case 'b':
            return make('i' in params || 'I' in params ? 'icontrolled' : 'vcontrolled', 2, '', params.v || params.V || params.i || params.I);
        case 'e': case 'g': {
            const kind: Kind = letter === 'e' ? 'vcontrolled' : 'icontrolled';
            const isPlain = words.length >= 6 && !/^(poly|vol|cur|value)/i.test(words[3]);
            return make(kind, isPlain ? 4 : 2, '', isPlain ? words[5] : '');
        }
        case 'f': case 'h':
            return make(letter === 'h' ? 'vcontrolled' : 'icontrolled', 2, '', words[4]);
        case 's':
            return make('switch', 4, words[5]);
        case 'w':
            return make('switch', 2, words[4]);
        case 'x':
            return make(null, words.length - 2, words[words.length - 1]);
        case 'n':
            // OSDI and Verilog-A devices of ngspice
            return make(null, words.length - 2, words[words.length - 1]);
        default:
            return null;
    }
}

function readSpectreInstance(line: string, spell: (net: string, spectre: boolean) => string): Raw | null {
    const m = /^(\S+?)\s*\(([^)]*)\)\s*(\S+)\s*(.*)$/.exec(line);
    let name: string;
    let nets: string[];
    let master: string;
    let rest: string[];
    if (m) {
        name = m[1];
        nets = m[2].trim().split(/[\s,]+/).filter(Boolean);
        master = m[3];
        rest = tokenize(m[4]);
    } else {
        const all = tokenize(line);
        const at = all.findIndex((t) => t.includes('='));
        const words = at < 0 ? all : all.slice(0, at);
        if (words.length < 3 || analyses.test(words[1].toLowerCase()) || analyses.test(words[words.length - 1])) {
            return null;
        }
        name = words[0];
        nets = words.slice(1, -1);
        master = words[words.length - 1];
        rest = at < 0 ? [] : all.slice(at);
    }
    if (analyses.test(master) || master === 'mutual_inductor') {
        return null;
    }
    return {
        name: name.replace(/\\/g, ''), nets: nets.map((n) => spell(n, true)), model: master,
        kind: spectreMasters[master] || null, params: splitParams(rest).params, value: '', isSpectre: true,
    };
}

function toDevice(raw: Raw, models: Models, subckts: Map<string, Scope>): Device {
    const key = raw.model.toLowerCase();
    const inner = subckts.get(key);
    let kind: Kind = raw.kind;
    if (!kind) {
        kind = models.get(key) || (inner ? null : kindOfModel(raw.model, raw.nets.length));
    }
    if (!kind && !inner && /^m/i.test(raw.name) && raw.nets.length >= 3) {
        // no hint in the model name, the name or the bulk may have one
        kind = /p/i.test(raw.model) && !/n/i.test(raw.model) ? 'pmos' : 'nmos';
    } else if (!kind && !inner && /^q/i.test(raw.name) && raw.nets.length >= 3) {
        kind = 'npn';
    }
    const isBlock = !kind;
    // the X of a PDK subcircuit is not a part of the name
    const name = /^x[a-z]/i.test(raw.name) ? raw.name.slice(1) : raw.name;
    let pins: { [pin: string]: string };
    if (isBlock) {
        pins = {};
        raw.nets.forEach((net, i) => pins[inner && inner.circuit.ports[i] || `${i + 1}`] = net);
        kind = isOpamp(raw.model, pins) ? 'opamp' : 'block';
    } else {
        pins = namePins(kind, raw.nets);
    }
    return { name, kind, pins, model: raw.model, params: raw.params, value: describe(kind, raw.params, raw.value, raw.isSpectre) };
}

export const opampPins = {
    plus: /^(v?in?_?p|v?inp|vip|ip|inp|in\+|plus|p|vp|v\+|non_?inv.*|3)$/i,
    minus: /^(v?in?_?[nm]|v?inn|vin?m|in-|im|minus|m|n|vn|vm|v-|inv.*|2)$/i,
    out: /^(v?out?|vo|o|6|1)$/i,
};

function isOpamp(model: string, pins: { [pin: string]: string }): boolean {
    const names = Object.keys(pins);
    return /amp|ota|comp/i.test(model) && names.filter((n) => opampPins.plus.test(n)).length === 1
        && names.filter((n) => opampPins.minus.test(n)).length === 1 && names.filter((n) => opampPins.out.test(n)).length === 1;
}

/** the circuit to draw: the wanted one, the top level or the subcircuit that no other uses */
export function pickCircuit(library: Library, name?: string): Circuit {
    if (name !== undefined) {
        const found = library.subckts.get(name.toLowerCase());
        if (found) {
            return found;
        }
        if (library.top.name.toLowerCase() === name.toLowerCase()) {
            return library.top;
        }
        const names = Array.from(library.subckts.values()).map((c) => c.name).join(', ');
        throw new Error(`The netlist has no subcircuit "${name}"${names ? `, only ${names}` : ''}.`);
    }
    if (library.top.devices.length > 0) {
        return library.top;
    }
    const used = new Set<string>();
    library.subckts.forEach((c) => c.devices.forEach((d) => used.add(d.model.toLowerCase())));
    const tops = Array.from(library.subckts.values()).filter((c) => !used.has(c.name.toLowerCase()) && c.devices.length > 0);
    if (tops.length === 0) {
        throw new Error('The netlist has no devices.');
    }
    return tops[tops.length - 1];
}
