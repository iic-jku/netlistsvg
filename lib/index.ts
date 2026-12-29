'use strict';

import ELK = require('elkjs');
import onml = require('onml');
import clone = require('clone');
import _ = require('lodash');

import { FlatModule } from './FlatModule';
import Yosys from './YosysModel';
import Skin from './Skin';
import { Inner } from './Cell';
import { ElkModel, buildElkGraph } from './elkGraph';
import drawModule, { Drawing, toSvg } from './drawModule';
import { Options } from './options';
import { fuseConstants, getLabelledBits, getTopName, hideNets } from './transform';

const elk = new (ELK as any)();

type ICallback = (error: Error, result?: string) => void;

// The skin and the names of the wires are global, so one drawing has to wait for the other
let queue: Promise<any> = Promise.resolve();

function enqueue<T>(job: () => Promise<T>): Promise<T> {
    const result = queue.then(job);
    queue = result.catch(() => undefined);
    return result;
}

function createFlatModule(netlist: Yosys.Netlist, name: string, options: Options, isTop: boolean): FlatModule {
    const layoutProps = Skin.getProperties();
    const mod = netlist.modules[name];
    if (isTop && options.hide && options.hide.length > 0) {
        hideNets(mod, options.hide);
    }
    if (options.fuseConstants && layoutProps.constants !== false) {
        fuseConstants(mod);
    }
    const labelled = getLabelledBits(mod, isTop ? options : { labelFanout: options.labelFanout });
    const flatModule = new FlatModule(netlist, name, options.parameters);
    flatModule.addNetLabels(labelled);
    // this can be skipped if there are no 0's or 1's
    if (layoutProps.constants !== false) {
        flatModule.addConstants();
    }
    // this can be skipped if there are no splits or joins
    if (layoutProps.splitsAndJoins !== false) {
        flatModule.addSplitsJoins();
    }
    flatModule.createWires();
    return flatModule;
}

function layout(graph: ElkModel.Graph, options: Options): Promise<ElkModel.Graph> {
    const layoutOptions = { ...(Skin.getProperties().layoutEngine as object), ...options.elk };
    return elk.layout(graph, { layoutOptions });
}

// The ids and classes of an inner drawing get the name of the instance
function addPrefix(elements: any[], prefix: string): void {
    elements.forEach((element) => {
        if (!Array.isArray(element)) {
            return;
        }
        const attributes = element[1];
        if (attributes && attributes.id) {
            attributes.id = String(attributes.id).replace(/^(cell_|port_)/, `$1${prefix}.`);
        }
        if (attributes && attributes.class) {
            attributes.class = String(attributes.class).replace(/\b(cell_|net_)/g, `$1${prefix}.`);
        }
        addPrefix(element.slice(1), prefix);
    });
}

async function drawInner(netlist: Yosys.Netlist, name: string, instance: string, options: Options,
                         depth: number, parents: string[]): Promise<Inner> {
    const flatModule = createFlatModule(netlist, name, options, false);
    flatModule.nodes.forEach((node) => {
        if (node.Type === '$_inputExt_') {
            node.layerConstraint = 'FIRST_SEPARATE';
        } else if (node.Type === '$_outputExt_') {
            node.layerConstraint = 'LAST_SEPARATE';
        }
    });
    await expand(netlist, name, flatModule, options, depth, parents);
    const graph = await layout(buildElkGraph(flatModule, options.netNames), options);
    const drawing = drawModule(graph, flatModule);
    const pins = {};
    flatModule.nodes.filter((n) => n.layerConstraint).forEach((node) => {
        const child = graph.children.find((c) => c.id === node.Key);
        const isInput = node.Type === '$_inputExt_';
        const y = child.y + child.ports[0].y;
        pins[node.Key] = y;
        drawing.elements.push(['line', {
            x1: isInput ? 0 : child.x + child.width, y1: y, x2: isInput ? child.x : drawing.width, y2: y,
        }]);
    });
    addPrefix(drawing.elements, instance);
    return { width: drawing.width, height: drawing.height, content: drawing.elements, pins };
}

// Draws the submodules that the options ask for into the boxes of their instances
async function expand(netlist: Yosys.Netlist, name: string, flatModule: FlatModule, options: Options,
                      depth: number, parents: string[]): Promise<void> {
    if (!options.expand) {
        return;
    }
    for (const node of flatModule.nodes) {
        const cell = (netlist.modules[name].cells || {})[node.Key];
        const type = cell && cell.type;
        const isWanted = Array.isArray(options.expand)
            ? options.expand.includes(type) || options.expand.includes(node.Key) : depth < options.expand;
        if (isWanted && netlist.modules[type] && !parents.includes(type)) {
            // every instance needs its own copy, as the drawing changes the netlist
            const copy = { modules: clone(pristine) as any };
            node.inner = await drawInner(copy, type, node.Key, options, depth + 1, parents.concat(type));
        }
    }
}

// the modules before any change
let pristine: Yosys.ModuleMap;

async function prepare(skinData: string, netlist: Yosys.Netlist, options: Options) {
    Skin.skin = onml.p(skinData);
    const name = getTopName(netlist, options.top);
    pristine = clone(netlist.modules);
    const copy: Yosys.Netlist = { modules: clone(netlist.modules) };
    const flatModule = createFlatModule(copy, name, options, true);
    await expand({ modules: pristine }, name, flatModule, options, 0, [name]);
    return { flatModule, graph: buildElkGraph(flatModule, options.netNames) };
}

export { renderNetlist as renderAnalog } from './analog';

export function dumpLayout(skinData: string, yosysNetlist: Yosys.Netlist, prelayout: boolean, done: ICallback,
                           options: Options = {}): void {
    enqueue(async () => {
        const { graph } = await prepare(skinData, yosysNetlist, options);
        return JSON.stringify(prelayout ? graph : await layout(graph, options), null, 2);
    }).then((text) => done(null, text), done);
}

export function render(skinData: string, yosysNetlist: Yosys.Netlist, done?: ICallback,
                       elkData?: ElkModel.Graph, options: Options = {}): Promise<string> {
    const promise = enqueue(async () => {
        const { flatModule, graph } = await prepare(skinData, yosysNetlist, options);
        // if we already have a layout then use it
        const drawing: Drawing = drawModule(elkData || await layout(graph, options), flatModule);
        return toSvg(drawing, options.theme);
    });
    // support legacy callback style
    if (typeof done === 'function') {
        promise.then((output) => done(null, output), (error) => done(error));
    }
    return promise;
}
