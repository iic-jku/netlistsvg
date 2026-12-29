export interface Options {
    /** module to draw, the default is the one with the attribute top */
    top?: string;
    /** nets that are left out of the drawing, such as clock and reset */
    hide?: string[];
    /** nets that are drawn as a name at every pin instead of as a wire */
    label?: string[];
    /** draw every single-bit net with more loads than this as names */
    labelFanout?: number;
    /** write the names of the nets at the wires */
    netNames?: boolean;
    /** draw an operator with a constant operand as one symbol, such as "+ 1" */
    fuseConstants?: boolean;
    /** write the parameters of the cells into their boxes */
    parameters?: boolean;
    /** levels of hierarchy to draw inside of the boxes, or the modules to expand */
    expand?: number | string[];
    theme?: 'light' | 'dark' | 'auto';
    /** more layout options for ELK */
    elk?: { [option: string]: string };
}
