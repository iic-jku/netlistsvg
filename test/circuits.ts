import fs = require('fs');
import path = require('path');
import { getDevices, renderNetlist } from '../lib/analog';
const { checkAnalog } = require('./checkAnalog');

const directory = path.join(__dirname, 'analog/spice');
const files = fs.readdirSync(directory).filter((file) => /\.(sp|scs)$/.test(file)).sort();

// the drawing must contain exactly the connections of the netlist
export function testCircuits(part: number, parts: number): void {
    test.each(files.filter((file, i) => i % parts === part))('draws the connections of %s', (file) => {
        const text = fs.readFileSync(path.join(directory, file), 'utf-8');
        const svg = renderNetlist(text, file, { effort: 0.3 });
        expect(checkAnalog(svg, getDevices(text, file))).toEqual([]);
        expect(svg).not.toMatch(/NaN|undefined/);
    });
}
