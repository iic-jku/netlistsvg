# netlistsvg

Draws schematics as SVG, from three kinds of netlists:

- **Yosys JSON** (`write_json`): digital netlists, with [ELK](https://github.com/kieler/elkjs) for the layout.
- **SPICE** (ngspice, HSPICE, CDL, xschem) and **Spectre**: transistor-level circuits, drawn like in an analog textbook.

This is the fork of [nturley/netlistsvg](https://github.com/nturley/netlistsvg) that is used in [IIC-OSIC-TOOLS](https://github.com/iic-jku/IIC-OSIC-TOOLS). The branch `iic-jku` has the changes, `master` follows the original.

| Miller amplifier from SPICE | StrongARM comparator from SPICE |
|---|---|
| ![Miller amplifier](doc/spice/miller.svg) | ![StrongARM comparator](doc/spice/strongarm.svg) |

| Gilbert cell from Spectre | Folded cascode from SPICE |
|---|---|
| ![Gilbert cell](doc/spice/gilbert.svg) | ![Folded cascode](doc/spice/folded.svg) |

A counter from Yosys:

![Counter](doc/up3down5.svg)

# Installation

Node.js 18 or newer is needed.

```sh
git clone -b iic-jku https://github.com/iic-jku/netlistsvg
cd netlistsvg
npm ci
npm install -g .
```

# Usage

```sh
netlistsvg design.json -o design.svg
netlistsvg amplifier.sp --top ota -o ota.svg
```

A file with JSON content is a Yosys netlist, all others are SPICE or Spectre. `netlistsvg --help` lists all options.

| Option | |
|---|---|
| `-o <file>` | output file, `out.svg` without it |
| `--top <name>` | module or subcircuit to draw |
| `--theme light\|dark\|auto` | colors, `auto` follows the setting of the browser |
| `--label a,b` | draw these nets as names at the pins instead of wires |

## Yosys netlists

| Option | |
|---|---|
| `--skin <file>` | SVG file with the symbols |
| `--hide clk,rst_n` | leave out these nets |
| `--label-fanout <n>` | draw nets with more loads than this as names |
| `--net-names` | write the names of the nets at the wires |
| `--parameters` | write the parameters of the cells below their boxes |
| `--expand <n>\|all\|<names>` | draw submodules inside of their boxes |
| `--no-fuse` | draw constants as cells, and not inside of the operator (`+ 1`) |
| `--elk <option>=<value>` | [layout option](https://eclipse.dev/elk/reference/options.html), such as `aspectRatio=1.5` |
| `--dump-layout before\|after`, `--layout <file>` | write the graph with or without the layout, and draw an edited one |

## SPICE and Spectre netlists

Supplies are at the top and ground is at the bottom, matched devices are mirrored around a common axis, cross-coupled pairs have crossed wires, and inputs are at the left. The kind of a device follows from its letter, its `.model`, or the name of the PDK cell (such as `sg13_lv_nmos` or `sky130_fd_pr__pfet_01v8`). Subcircuits are boxes, amplifiers with the pins `inp`, `inn` and `out` are triangles.

| Option | |
|---|---|
| `--flatten <n>\|all` | replace this many levels of subcircuits by their devices |
| `--no-values` | leave out the sizes and values |
| `--no-merge` | draw identical devices in parallel one by one, not as one with `×n` |
| `--no-dummies` | leave out transistors that never conduct, their names are printed |
| `--effort <x>` | above 1 it looks longer for a good placement, below 1 it is faster |

Notes:

- The bulk is drawn only if it is not at the usual net: ground or source for NMOS, supply or source for PMOS.
- Drain and source of a MOSFET are interchangeable: the source is the terminal at ground for NMOS and at the supply for PMOS, and fingers that differ only in this order are drawn as one.
- A gate net with many devices is drawn as names, as well as nets with more than 12 pins and wires without a way.
- `.include` files are not read. Devices with an unknown model are boxes.
- It is made for circuits of up to about 50 devices. A larger one takes minutes, draw its subcircuits with `--top`.

# Use as a library

```js
const { render, renderAnalog } = require('netlistsvg');
const svg = renderAnalog(text, 'amplifier.sp', { top: 'ota' });
```

`npm run build` also writes `built/netlistsvg.bundle.js` for web pages. It has ELK and the skins inside and defines the global `netlistsvg`:

```js
await netlistsvg.render(netlistsvg.digitalSkin, netlistsvg.exampleDigital);
netlistsvg.renderAnalog(spiceText, 'amplifier.sp');
```

# Development

The TypeScript sources are in `lib/`, the drawing of SPICE and Spectre netlists is in `lib/analog/`. `npm run build` writes `built/`. `npm test` checks the types and runs the tests. `test/checkAnalog.js` reads the connections back from the lines of a drawing and compares them with the netlist.

# Digital drawings in detail

## Skin File
It pulls the node icons and configuration options from a SVG skin file. This our default digital skin file.

<img src="https://raw.githubusercontent.com/nturley/netlistsvg/master/lib/default.svg?sanitize=true">

This is our analog skin file.

<img src="https://raw.githubusercontent.com/nturley/netlistsvg/master/lib/analog.svg?sanitize=true">

A skin file can use style tags or inline CSS to style the elements. That will be copied onto the output file. A skin file also defines a library of components to use. Each component has an alias list. It will use that component as a template for any cell with that type that it encounters. Each component defines the position and id of each of its ports so we know where to attach the wires to.

For example, here is a mux definition. It has two aliases: "$pmux" and "$mux". It defines a type name, and a width and height, as well as the position and id of each of it's ports. In general you can rearrange them however you like, and add whatever SVG elements you like inside the template.

```XML
<g s:type="mux" transform="translate(50, 50)" s:width="20" s:height="40">
  <s:alias val="$pmux"/>
  <s:alias val="$mux"/>

  <path d="M0,0 L20,10 L20,30 L0,40 Z"/>

  <g s:x="0" s:y="10" s:pid="A"/>
  <g s:x="0" s:y="30" s:pid="B"/>
  <g s:x="10" s:y="35" s:pid="S"/>
  <g s:x="20" s:y="20" s:pid="Y"/>
</g>
```

In addition to the library of components that are matched to cells, a skin file defines some special nodes. Input/Output ports, constants, Splits/Joins, and the generic node. Splits/Joins and the generic nodes are resized and ports are added or removed to adjust to the cell.

The elkjs layout properties are also defined in the skin file.

```XML
<s:layoutEngine
      org.eclipse.elk.layered.spacing.nodeNodeBetweenLayers="5"
      org.eclipse.elk.spacing.nodeNode= "35"
      org.eclipse.elk.direction="DOWN"
    />
```
Any properties specified here will get passed along to the layout engine. Node and edge properties aren't configurable (yet).

Using the classes `.busLabel_*` and `.width_*` (where * indicates the bus width) in the `<style>` tag at the top of the skin file (or the resulting svg), styling based on bus width can be added to lines and labels.

For instance, to turn off bus width labels for buses of two wires, simply add:
```svg
.busLabel_2 {
    fill-opacity: 0;
}
```
To change the color of all lines of width 4 to red, simply add:
```svg
line.width_4 {
    stroke: red;
}
```
In this fork a pin of a symbol can have more names: `s:pid="A" s:aliases="IN,I"`.

## Input JSON
Yosys JSON includes more information than we need. We only render one module (either the first or the module with an attribute "top"). If the cell name matches one of the aliases of a template from the skin, then it will use it as a template for the SVG file. Port directions are optional for cells that are defined in the skin (not generic cells).

So it should look something like this.
```json
{
  "modules": {
    "<dont care>": {
      "ports": {
        "<port name>": {
          "direction": "<input|output>",
          "bits": [ 2, "1", ... ]
        },
        ...
      },
      "cells": {
        "<cell name>": {
          "type": "<type name>",
          "parameters": {
            "WIDTH": 3,
            ...
          },
          "port_directions": {
            "<port name>": "<input|output>",
            ...
          },
          "connections": {
            "<port name>": [ 3, "0", ... ],
            ...
          }
      },
      ...
    }
  }
}
```

If the cell has a WIDTH parameter greater than 1, `-bus` will be appended to the end of the cell type. This is useful for changing the skin of a cell for single and multibit variants, but is currently only used for `$mux` (and its variants). The appended `-bus` will show up in the generic name above the cell for any cells that have a `WIDTH` parameter that aren't in the skin file provided.

## ElkJS
ELK is using a layered approach (Sugiyama, Ganser), similar to dot in the Graphviz package. You can read about their algorithm here: https://rtsys.informatik.uni-kiel.de/%7Ebiblio/downloads/papers/jvlc13.pdf

## Generating `input_json_file` with Yosys

[Yosys from Claire Wolf](https://github.com/yosyshq/yosys) can be used to generate the `input_json_file` using [the `write_json` command](https://yosyshq.readthedocs.io/projects/yosys/en/latest/cmd/write_json.html).

Unless you are doing something special you will want to use [the `prep` command](https://yosyshq.readthedocs.io/projects/yosys/en/latest/cmd/prep.html). Some examples are provided below and you can find some runnable examples which go from Verilog to diagrams in the [examples directory](./examples) (with example Makefile).

#### Generate top level diagram

This command will generate a diagram of the top module with all the inner modules shown as boxes.

```
yosys -p "prep -top my_top_module; write_json output.json" input.v
```

#### Generate logic diagram

You can give it the `-flatten` argument to  [the `prep` command](https://yosyshq.readthedocs.io/projects/yosys/en/latest/cmd/prep.html) if you want Yosys to convert everything into low level logic. Only basic logic cells and black boxes will exist after flattening.

```
yosys -p "prep -top my_top_module -flatten; write_json output.json" input.v
```

### Generate AND (or not) and inverter (NOT) diagram

It is also frequently common that you want to create a diagram only using AND and NOT (or NAND and NOT) cells. ([This is called an AIG](https://en.wikipedia.org/wiki/And-inverter_graph).) This can be done with Yosys' [`aigmap` command](https://yosyshq.readthedocs.io/projects/yosys/en/latest/cmd/aigmap.html).

```
yosys -p "prep -top my_top_module; aigmap; write_json output.json" input.v
```
