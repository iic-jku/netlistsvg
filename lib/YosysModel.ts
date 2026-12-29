
namespace Yosys {
    enum ConstantVal {
        Zero = '0',
        One = '1',
        X = 'x',
        Z = 'z',
    }

    export type Signals = (number | ConstantVal)[];

    export interface ModuleMap {
        [moduleName: string]: Module;
    }

    export interface Netlist {
        modules: ModuleMap;
    }

    interface ModuleAttributes {
        top?: number|string;
        [attrName: string]: any;
    }

    interface NetAttributes {
        [attrName: string]: any;
    }

    export interface CellAttributes {
        value?: string;
        [attrName: string]: any;
    }

    export enum Direction {
        Input = 'input',
        Output = 'output',
        Inout = 'inout',
    }

    export interface ExtPort {
        direction: Direction;
        bits: Signals;
    }

    interface ExtPortMap {
        [portName: string]: ExtPort;
    }

    export interface PortDirMap {
        [portName: string]: Direction;
    }

    export interface PortConnectionMap {
        [portName: string]: Signals;
    }

    export interface Cell {
        type: string;
        port_directions: PortDirMap;
        connections: PortConnectionMap;
        attributes?: CellAttributes;
        hide_name?: HideName;
        parameters?: { [key: string]: any };
        // text of an operator that includes its constant operand
        fused?: string;
    }

    // An inout pin with constant bits is drawn as an input, since only inputs get constants
    function isTiedInout(cell: Cell, pin: string): boolean {
        return cell.port_directions[pin] === Direction.Inout &&
            (cell.connections[pin] || []).some((bit) => typeof bit === 'string');
    }

    export function getInputPortPids(cell: Cell): string[] {
        // a pin without direction is an input, or its connection would be missing
        const directions = cell.port_directions || {};
        return Object.keys(cell.connections).filter((k) => {
            return directions[k] === undefined || directions[k] === Direction.Input ||
                isTiedInout(cell, k);
        });
    }

    export function getOutputPortPids(cell: Cell): string[] {
        if (cell.port_directions) {
            return Object.keys(cell.port_directions).filter((k) => {
                return cell.port_directions[k] === Direction.Output ||
                    cell.port_directions[k] === Direction.Inout && !isTiedInout(cell, k);
            });
        }
        return [];
    }

    interface CellMap {
        [cellName: string]: Cell;
    }

    enum HideName {
        Hide,
        NoHide,
    }

    interface Net {
        bits: Signals;
        hide_name: HideName;
        attributes: NetAttributes;
    }

    interface NetNameMap {
        [netName: string]: Net;
    }

    export interface Module {
        ports: ExtPortMap;
        cells: CellMap;
        netnames?: NetNameMap;
        attributes?: ModuleAttributes;
    }
}
export default Yosys;
