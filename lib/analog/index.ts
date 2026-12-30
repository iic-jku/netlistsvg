import { Circuit, Library, flatten } from './circuit';
import { pickCircuit, readNetlist } from './read';
import { Placement, analyze } from './place';
import { Routing, compact, route } from './route';
import { draw } from './draw';
import { mergeParallel, orientMosfets, removeDummies } from './simplify';

/** Yosys netlists are JSON, all others are SPICE or Spectre */
export function isAnalogNetlist(text: string, file: string = ''): boolean {
    return !/\.json5?$/i.test(file) && !/^\s*(\{|\/[/*][^]*?\n\s*\{)/.test(text.slice(0, 5000));
}


export interface AnalogOptions {
    top?: string;
    theme?: string;
    /** nets that are drawn as names */
    label?: string[];
    /** write the sizes and values of the devices */
    values?: boolean;
    /** levels of subcircuits that are replaced by their devices */
    flatten?: number;
    /** draw identical devices in parallel one by one */
    noMerge?: boolean;
    /** leave out transistors that never conduct */
    noDummies?: boolean;
    /** more tries give a better drawing and take longer */
    effort?: number;
    warn?: (text: string) => void;
}

export function renderCircuit(circuit: Circuit, options: AnalogOptions = {}): string {
    if (circuit.devices.length === 0) {
        throw new Error(`The circuit ${circuit.name} has no devices.`);
    }
    const problem = analyze(circuit, { label: options.label || [], values: options.values !== false });
    const n = circuit.devices.length;
    const effort = options.effort || 1;
    const tries = Math.max(2, Math.round((n < 12 ? 10 : n < 30 ? 8 : 4) * effort));
    const iterations = Math.round(Math.min(60000, 3000 + 2500 * n));
    const evaluate = (placement: Placement) => {
        const routing = route(problem, placement.result());
        return { placement, routing, cost: routing.cost + 0.5 * placement.getCost() };
    };
    const found: ReturnType<typeof evaluate>[] = [];
    for (let seed = 1; seed <= tries; seed++) {
        const placement = new Placement(problem, seed);
        placement.run(iterations);
        found.push(evaluate(placement));
    }
    found.sort((a, b) => a.cost - b.cost);
    // improve the best ones by the wires as they are drawn, not as they are estimated
    const steps = Math.round((n < 12 ? 150 : n < 30 ? 120 : 40) * effort);
    const improved = found.slice(0, 2).map((start) => {
        let current = start;
        for (let i = 0; i < steps; i++) {
            const undo = current.placement.tweak();
            // far worse estimates do not need the router
            const next = current.placement.getCost() < 2 * (current.cost - current.routing.cost) + 40 ? evaluate(current.placement) : null;
            if (next && next.cost < current.cost - 0.01) {
                current = next;
            } else {
                undo();
            }
        }
        return current;
    });
    const best: Routing = improved.sort((a, b) => a.cost - b.cost)[0].routing;
    if (best.failed.length > 0 && options.warn) {
        options.warn(`No way for the wires of ${best.failed.join(', ')}, they are drawn as names.`);
    }
    return draw(problem, compact(problem, best), options.theme || 'light');
}

export function renderNetlist(text: string, file: string, options: AnalogOptions = {}): string {
    const library = readNetlist(text, file);
    if (options.warn) {
        library.warnings.forEach(options.warn);
    }
    return renderCircuit(getCircuit(library, options), options);
}

function getCircuit(library: Library, options: AnalogOptions): Circuit {
    const picked = pickCircuit(library, options.top);
    let circuit = options.flatten ? flatten(library, picked, options.flatten) : picked;
    if (options.noDummies) {
        const result = removeDummies(circuit);
        circuit = result.circuit;
        if (result.removed.length > 0 && options.warn) {
            options.warn(`Dummy transistors that are not drawn: ${result.removed.join(', ')}.`);
        }
    }
    circuit = orientMosfets(circuit);
    return options.noMerge ? circuit : mergeParallel(circuit);
}

/** devices of the circuit that renderNetlist draws, for tests */
export function getDevices(text: string, file: string, options: AnalogOptions = {}) {
    return getCircuit(readNetlist(text, file), options).devices;
}
