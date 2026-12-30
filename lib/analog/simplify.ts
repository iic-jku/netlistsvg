// Leaves out what a schematic drawn by hand does not repeat
import { Circuit, Device, isGround, isSupply } from './circuit';
import { isMos } from './shapes';

/** the same MOSFET with the names of drain and source exchanged */
const swapDrainSource = (device: Device): Device =>
    ({ ...device, pins: { ...device.pins, D: device.pins.S, S: device.pins.D } });

const isSymmetric = (device: Device) => device.kind === 'nmos' || device.kind === 'pmos';

/** extracted netlists have drain and source of every second finger swapped, the source is the one closer to its rail */
export function orientMosfets(circuit: Circuit): Circuit {
    const level = (net: string) => isGround(net) ? 0 : isSupply(net) ? 2 : 1;
    const devices = circuit.devices.map((device) => {
        const { D, S } = device.pins;
        if (!isSymmetric(device) || D === undefined || S === undefined) {
            return device;
        }
        const isSwapped = device.kind === 'nmos' ? level(D) < level(S) : level(D) > level(S);
        return isSwapped ? swapDrainSource(device) : device;
    });
    return { ...circuit, devices };
}

/** areas, perimeters and distances of the diffusions, which differ between the outer and the inner fingers */
const fingerParams = /^([ap][ds]|nr[ds]|s[abd])$/i;

/** identical devices in parallel become one with a multiplier, drain and source of MOSFETs are interchangeable */
export function mergeParallel(circuit: Circuit): Circuit {
    const found = new Map<string, { device: Device, count: number }>();
    const keyOf = ({ kind, model, params, value, pins }: Device) => {
        const names = Object.keys(params).filter((name) => !isMos(kind) || !fingerParams.test(name));
        return JSON.stringify([kind, model, names.map((name) => [name, params[name]]), value, pins]);
    };
    circuit.devices.forEach((device) => {
        const { kind } = device;
        const canMerge = kind !== 'block' && kind !== 'opamp' && !/source$|controlled$/.test(kind);
        const swapped = canMerge && isSymmetric(device) ? keyOf(swapDrainSource(device)) : null;
        const key = !canMerge ? device.name : found.has(swapped) ? swapped : keyOf(device);
        if (found.has(key)) {
            found.get(key).count++;
        } else {
            found.set(key, { device, count: 1 });
        }
    });
    const devices = Array.from(found.values()).map(({ device, count }) =>
        count === 1 ? device : { ...device, count, value: `${device.value} \u00d7${count}`.trim() });
    return { ...circuit, devices };
}

/** transistors that never conduct: gate and source at the same rail, or all pins at one net */
export function isDummy(device: Device): boolean {
    if (!isMos(device.kind)) {
        return false;
    }
    const { D, G, S } = device.pins;
    const isOff = device.kind === 'nmos' ? isGround : isSupply;
    return (G === D && G === S) || (isOff(G) && (G === S || G === D));
}

export function removeDummies(circuit: Circuit): { circuit: Circuit, removed: string[] } {
    const removed = circuit.devices.filter(isDummy).map((device) => device.name);
    return { circuit: { ...circuit, devices: circuit.devices.filter((device) => !isDummy(device)) }, removed };
}
