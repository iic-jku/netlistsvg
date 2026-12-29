// Leaves out what a schematic drawn by hand does not repeat
import { Circuit, Device, isGround, isSupply } from './circuit';
import { isMos } from './shapes';

/** identical devices in parallel become one with a multiplier */
export function mergeParallel(circuit: Circuit): Circuit {
    const found = new Map<string, { device: Device, count: number }>();
    circuit.devices.forEach((device) => {
        const { kind, model, params, value, pins } = device;
        const canMerge = kind !== 'block' && kind !== 'opamp' && !/source$|controlled$/.test(kind);
        const key = canMerge ? JSON.stringify([kind, model, params, value, pins]) : device.name;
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
