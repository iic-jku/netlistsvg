const lib = require('../lib/index.ts');
const { parseNetlist } = require('../lib/validate.ts');
const json5 = require('json5');

const digital = require('../lib/default.svg');
const analog = require('../lib/analog.svg');
const schema = require('../lib/yosys.schema.json5');
const exampleDigital = require('../test/digital/up3down5.json');
const exampleAnalog = require('../test/analog/and.json');

function render(skinData, netlistData, cb, elkData, options) {
    const netlist = parseNetlist(json5.stringify(netlistData), schema, 'netlist');
    return lib.render(skinData, netlist, cb, elkData, options);
}

module.exports = {
    render: render,
    renderAnalog: lib.renderAnalog,
    digitalSkin: digital,
    analogSkin: analog,
    exampleDigital: exampleDigital,
    exampleAnalog: exampleAnalog
};
