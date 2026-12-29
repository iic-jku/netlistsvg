import { ElkModel } from './elkGraph';
import { FlatModule, removeDups } from './FlatModule';
import Cell from './Cell';
import Skin from './Skin';
import { getNetName } from './transform';

import _ = require('lodash');
import onml = require('onml');

enum WireDirection {
    Up, Down, Left, Right,
}

export interface Drawing {
    width: number;
    height: number;
    elements: any[];
}

export default function drawModule(g: ElkModel.Graph, module: FlatModule): Drawing {
    const nodes: onml.Element[] = module.nodes.map((n: Cell) => {
        const kchild: ElkModel.Cell = _.find(g.children, (c) => c.id === n.Key);
        return n.render(kchild);
    });
    removeDummyEdges(g);
    let lines: onml.Element[] = _.flatMap(g.edges, (e: ElkModel.Edge) => {
        const netId = ElkModel.wireNameLookup[e.id];
        const numWires = netId.split(',').length - 2;
        const lineStyle = 'stroke-width: ' + (numWires > 1 ? 2 : 1);
        const netName = 'net_' + netId.slice(1, netId.length - 1) + ' width_' + numWires;
        // the name in the netlist, for scripts that work with the drawing
        const name = getNetName(module.netBits, netId.slice(1, -1).split(','));
        const data = name ? { 'data-net': name } : {};
        return _.flatMap(e.sections, (s: ElkModel.Section) => {
            let startPoint = s.startPoint;
            s.bendPoints = s.bendPoints || [];
            let bends: any[] = s.bendPoints.map((b) => {
                const l = ['line', {
                    x1: startPoint.x,
                    x2: b.x,
                    y1: startPoint.y,
                    y2: b.y,
                    class: netName,
                    style: lineStyle,
                    ...data,
                }];
                startPoint = b;
                return l;
            });
            if (e.junctionPoints) {
                const circles: any[] = e.junctionPoints.map((j: ElkModel.WirePoint) =>
                    ['circle', {
                        cx: j.x,
                        cy: j.y,
                        r: (numWires > 1 ? 3 : 2),
                        class: 'junction ' + netName,
                    }]);
                bends = bends.concat(circles);
            }
            const line = [['line', {
                x1: startPoint.x,
                x2: s.endPoint.x,
                y1: startPoint.y,
                y2: s.endPoint.y,
                class: netName,
                style: lineStyle,
                ...data,
            }]];
            return bends.concat(line);
        });
    });
    const labels: any[] = _.flatMap(g.edges, (e: ElkModel.Edge) => {
        const netId = ElkModel.wireNameLookup[e.id];
        const numWires = netId.split(',').length - 2;
        const netName = 'net_' + netId.slice(1, netId.length - 1) + ' width_' + numWires;
        return _.flatMap(e.labels || [], (label): any[] => {
            if (label.id === 'netName') {
                return [['text', { x: label.x + 2, y: label.y + 8, class: 'netName ' + netName }, label.text]];
            }
            return [
                ['rect', {
                    x: label.x, y: label.y - 1, width: (label.text.length + 2) * 6, height: 9,
                    class: 'labelBackground ' + netName + ' busLabel_' + numWires,
                }],
                ['text', {
                    x: label.x + (label.text.length + 2) * 3, y: label.y + 7,
                    class: netName + ' busLabel_' + numWires, style: 'text-anchor: middle',
                }, '/' + label.text + '/'],
            ];
        });
    });
    lines = lines.concat(labels);
    return { width: g.width, height: g.height, elements: [...nodes, ...lines] };
}

// A skin can override these styles
const baseStyle = `
.junction { fill: #000; }
.labelBackground { fill: #fff; stroke: none; }
.boxText { text-anchor: middle; }
.boxLine { text-anchor: middle; font-size: 9px; }
.netLabel { font-style: italic; }
.netName { font-size: 9px; }
`;

const darkStyle = `
svg { background: #1b1d21; stroke: #d8dade; }
text { fill: #d8dade; }
.splitjoinBody, .junction { fill: #d8dade; }
.labelBackground { fill: #1b1d21; }
.box { fill: #262a31; }
.boxName { fill: #a7abb3; }
.constant { fill: #85b7f5; }
`;

/** the drawing as an SVG file */
export function toSvg(drawing: Drawing, theme: string = 'light'): string {
    const svgAttrs: onml.Attributes = { ...(Skin.skin[1] as any) };
    svgAttrs.width = drawing.width.toString();
    svgAttrs.height = drawing.height.toString();
    let style = baseStyle;
    onml.t(Skin.skin, {
        enter: (node) => {
            if (node.name === 'style') {
                style += node.full[2];
            }
        },
    });
    if (theme === 'dark') {
        style += darkStyle;
    } else if (theme === 'auto') {
        style += `@media (prefers-color-scheme: dark) {${darkStyle}}\n`;
    }
    return onml.s(['svg', svgAttrs, ['style', {}, style], ...drawing.elements] as any);
}

function which_dir(start: ElkModel.WirePoint, end: ElkModel.WirePoint): WireDirection {
    if (end.x === start.x && end.y === start.y) {
        throw new Error('start and end are the same');
    }
    if (end.x !== start.x && end.y !== start.y) {
        throw new Error('start and end arent orthogonal');
    }
    if (end.x > start.x) {
        return WireDirection.Right;
    }
    if (end.x < start.x) {
        return WireDirection.Left;
    }
    if (end.y > start.y) {
        return WireDirection.Down;
    }
    if (end.y < start.y) {
        return WireDirection.Up;
    }
    throw new Error('unexpected direction');
}

// All paths start at the dummy. Their common part leads only to the dummy, so it is
// removed: afterwards they start where they separate.
function removeCommonStart(paths: ElkModel.WirePoint[][]): void {
    while (paths.every((path) => path.length > 1)) {
        const direction = which_dir(paths[0][0], paths[0][1]);
        if (!paths.every((path) => which_dir(path[0], path[1]) === direction)) {
            return;
        }
        const nearest = _.minBy(paths, (path) => {
            return Math.abs(path[1].x - path[0].x) + Math.abs(path[1].y - path[0].y);
        })[1];
        paths.forEach((path) => {
            if (_.isEqual(path[1], nearest)) {
                path.shift();
            } else {
                path[0] = nearest;
            }
        });
    }
}

export function removeDummyEdges(g: ElkModel.Graph) {
    // go through each edge group for each dummy
    let dummyNum: number = 0;
    // loop until we can't find an edge group or we hit 10,000
    while (dummyNum < 10000) {
        const dummyId: string = '$d_' + String(dummyNum);
        // find all edges connected to this dummy
        const edgeGroup = _.filter(g.edges, (e: ElkModel.Edge) => {
            return e.source === dummyId || e.target === dummyId;
        });
        if (edgeGroup.length === 0) {
            break;
        }
        const dummyIsSource: boolean = (edgeGroup[0] as ElkModel.Edge).source === dummyId;
        const paths = edgeGroup.map((edge) => {
            const section = (edge as ElkModel.Edge).sections[0];
            const path = [section.startPoint, ...(section.bendPoints || []), section.endPoint]
                .map((p) => ({ x: p.x, y: p.y }))
                .filter((p, i, all) => i === 0 || !_.isEqual(p, all[i - 1]));
            return dummyIsSource ? path : path.reverse();
        });
        removeCommonStart(paths);
        const newEnd: ElkModel.WirePoint = paths[0][0];
        edgeGroup.forEach((edge, i) => {
            const section = (edge as ElkModel.Edge).sections[0];
            const path = dummyIsSource ? paths[i] : paths[i].slice().reverse();
            section.startPoint = path[0];
            section.endPoint = _.last(path);
            section.bendPoints = path.slice(1, -1);
        });
        // delete junction point if necessary
        const directions = new Set(_.flatMap(edgeGroup, (edge: ElkModel.Edge) => {
            const section = edge.sections[0];
            if (dummyIsSource) {
                // get first bend or endPoint
                if (section.bendPoints && section.bendPoints.length > 0) {
                    return [section.bendPoints[0]];
                }
                return section.endPoint;
            } else {
                if (section.bendPoints && section.bendPoints.length > 0) {
                    return [_.last(section.bendPoints)];
                }
                return section.startPoint;
            }
        }).map( (pt) => {
            if (pt.x > newEnd.x) {
                return WireDirection.Right;
            }
            if (pt.x < newEnd.x) {
                return WireDirection.Left;
            }
            if (pt.y > newEnd.y) {
                return WireDirection.Down;
            }
            return WireDirection.Up;
        }));
        if (directions.size < 3) {
            // remove junctions at newEnd
            edgeGroup.forEach((edge: ElkModel.Edge) => {
                if (edge.junctionPoints) {
                    edge.junctionPoints = edge.junctionPoints.filter((junct) => {
                        return !_.isEqual(junct, newEnd);
                    });
                }
            });
        }
        dummyNum += 1;
    }
}
