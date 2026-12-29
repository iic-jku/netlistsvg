// Reads the netlist back from the lines, dots and names of an analog drawing
'use strict';

const unescape = (text) => text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function attributes(tag) {
    const found = {};
    tag.replace(/([\w-]+)="([^"]*)"/g, (all, key, value) => found[key] = unescape(value));
    return found;
}

/** differences between the drawing and the devices, an empty list if there are none */
function checkAnalog(svg, devices) {
    const errors = [];
    const lines = (svg.match(/<line class="wire"[^>]*>/g) || []).map(attributes)
        .map((a) => ({ net: a['data-net'], x1: +a.x1, y1: +a.y1, x2: +a.x2, y2: +a.y2 }));
    const dots = (svg.match(/<circle class="junction"[^>]*>/g) || []).map(attributes).map((a) => ({ x: +a.cx, y: +a.cy }));
    const names = (svg.match(/<g class="terminal"[^>]*>/g) || []).map(attributes)
        .map((a) => ({ net: a['data-net'], x: +a['data-at'].split(',')[0], y: +a['data-at'].split(',')[1] }));
    const drawn = new Map((svg.match(/<g class="device"[^>]*>/g) || []).map(attributes)
        .map((a) => [a['data-name'], JSON.parse(a['data-pins'])]));

    const isOn = (p, l) => {
        const cross = (l.x2 - l.x1) * (p.y - l.y1) - (l.y2 - l.y1) * (p.x - l.x1);
        return Math.abs(cross) < 0.01 && p.x >= Math.min(l.x1, l.x2) - 0.01 && p.x <= Math.max(l.x1, l.x2) + 0.01
            && p.y >= Math.min(l.y1, l.y2) - 0.01 && p.y <= Math.max(l.y1, l.y2) + 0.01;
    };
    const isEnd = (p, l) => (p.x === l.x1 && p.y === l.y1) || (p.x === l.x2 && p.y === l.y2);
    const parent = lines.map((l, i) => i);
    const root = (i) => parent[i] === i ? i : (parent[i] = root(parent[i]));

    // lines are connected where one of them ends
    lines.forEach((a, i) => lines.forEach((b, j) => {
        if (j <= i) {
            return;
        }
        for (const p of [{ x: a.x1, y: a.y1 }, { x: a.x2, y: a.y2 }, { x: b.x1, y: b.y1 }, { x: b.x2, y: b.y2 }]) {
            if (isOn(p, a) && isOn(p, b)) {
                parent[root(i)] = root(j);
            }
        }
        const isParallel = (a.x2 - a.x1) * (b.y2 - b.y1) - (a.y2 - a.y1) * (b.x2 - b.x1) === 0;
        if (isParallel && a.net !== b.net && (isOn({ x: a.x1, y: a.y1 }, b) || isOn({ x: b.x1, y: b.y1 }, a))) {
            errors.push(`${a.net} and ${b.net} are on top of each other at ${a.x1},${a.y1}`);
        }
    }));

    // three wires that meet need a dot
    const pins = [];
    drawn.forEach((map, name) => Object.keys(map).forEach((pin) => pins.push({ name, pin, x: map[pin][0], y: map[pin][1] })));
    const rails = new Set((svg.match(/<g class="rail"><line [^>]*>/g) || []).map((tag) => attributes(tag)['data-net']));
    const points = new Map();
    lines.forEach((l) => [[l.x1, l.y1], [l.x2, l.y2]].forEach(([x, y]) => points.set(`${x},${y}`, { x, y })));
    points.forEach((p) => {
        const ways = lines.reduce((sum, l) => sum + (isOn(p, l) ? (isEnd(p, l) ? 1 : 2) : 0), 0)
            + pins.filter((pin) => pin.x === p.x && pin.y === p.y).length;
        const hasDot = dots.some((d) => d.x === p.x && d.y === p.y);
        // the line of a supply has no dots
        const isRail = lines.some((l) => rails.has(l.net) && l.y1 === l.y2 && isOn(p, l));
        if (ways > 2 && !hasDot && !isRail) {
            errors.push(`no dot at ${p.x},${p.y}`);
        } else if (ways <= 2 && hasDot) {
            errors.push(`needless dot at ${p.x},${p.y}`);
        }
    });

    // every group of lines, and every name, belongs to a net
    const groupAt = (p) => {
        const i = lines.findIndex((l) => isOn(p, l));
        const name = names.find((n) => n.x === p.x && n.y === p.y);
        return i >= 0 ? { group: 'line ' + root(i) } : name ? { group: 'name ' + name.net } : null;
    };
    const parentGroup = new Map();
    const find = (g) => {
        while (parentGroup.has(g) && parentGroup.get(g) !== g) {
            g = parentGroup.get(g);
        }
        return g;
    };
    names.concat(lines.map((l) => ({ net: l.net, x: l.x1, y: l.y1, isLine: true }))).forEach((n) => {
        const at = groupAt(n);
        // the name connects separate wires; a wire itself does not
        if (at && !n.isLine) {
            parentGroup.set(find(at.group), find('name ' + n.net));
        }
    });
    // the supply lines have a name each
    lines.forEach((l, i) => {
        if (rails.has(l.net)) {
            parentGroup.set(find('line ' + root(i)), find('name ' + l.net));
        }
    });
    const netOfGroup = new Map();
    const groupOfNet = new Map();
    devices.forEach((device) => {
        const map = drawn.get(device.name);
        if (!map) {
            errors.push(`${device.name} is not drawn`);
            return;
        }
        Object.keys(map).forEach((pin) => {
            const net = device.pins[pin];
            const p = { x: map[pin][0], y: map[pin][1] };
            const at = groupAt(p);
            const same = devices.some((d) => drawn.get(d.name) && Object.keys(drawn.get(d.name)).some((q) =>
                d.pins[q] === net && !(d === device && q === pin)));
            if (!at) {
                // two pins at the same place are connected too
                const touching = pins.some((q) => !(q.name === device.name && q.pin === pin) && q.x === p.x && q.y === p.y);
                if (same && !touching) {
                    errors.push(`${device.name}.${pin} is not connected to ${net}`);
                }
                return;
            }
            const group = find(at.group);
            if (netOfGroup.has(group) && netOfGroup.get(group) !== net) {
                errors.push(`${net} is connected with ${netOfGroup.get(group)} at ${device.name}.${pin}`);
            }
            netOfGroup.set(group, net);
            if (groupOfNet.has(net) && groupOfNet.get(net) !== group) {
                errors.push(`${net} is not connected at ${device.name}.${pin}`);
            }
            groupOfNet.set(net, groupOfNet.get(net) || group);
        });
    });
    return errors;
}

module.exports = { checkAnalog };
