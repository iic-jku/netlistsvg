// Checks of the netlist with messages that name the place in the file
import _ = require('lodash');
import JSON5 = require('json5');
import Ajv = require('ajv');

/** line of the value at a path such as ["modules", "top", "cells"], or 0 */
export function findLine(text: string, path: string[]): number {
    let pos = 0;
    const skip = () => {
        for (;;) {
            const m = /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/.exec(text.slice(pos, pos + 4096));
            if (!m) {
                return;
            }
            pos += m[0].length;
        }
    };
    const readString = (): string => {
        const quote = text[pos];
        const start = pos;
        if (quote !== '"' && quote !== '\'') {
            while (pos < text.length && !/[\s:,\]}]/.test(text[pos])) {
                pos++;
            }
            return text.slice(start, pos);
        }
        pos++;
        while (pos < text.length && text[pos] !== quote) {
            pos += text[pos] === '\\' ? 2 : 1;
        }
        pos++;
        try {
            return JSON5.parse(text.slice(start, pos));
        } catch (e) {
            return '';
        }
    };
    // returns the position of the wanted value, or -1 after reading a value without it
    const readValue = (rest: string[] | null): number => {
        skip();
        if (rest && rest.length === 0) {
            return pos;
        }
        const open = text[pos];
        if (open !== '{' && open !== '[') {
            readString();
            return -1;
        }
        pos++;
        for (let i = 0; pos < text.length; i++) {
            skip();
            if (text[pos] === '}' || text[pos] === ']') {
                pos++;
                return -1;
            }
            let key = String(i);
            if (open === '{') {
                key = readString();
                skip();
                pos++;
            }
            const found = readValue(rest && rest[0] === key ? rest.slice(1) : null);
            if (found >= 0) {
                return found;
            }
            skip();
            if (text[pos] === ',') {
                pos++;
            }
        }
        return -1;
    };
    const at = readValue(path);
    return at < 0 ? 0 : text.slice(0, at).split('\n').length;
}

export function parseNetlist(text: string, schema: string, file: string): any {
    let netlist;
    try {
        netlist = JSON5.parse(text);
    } catch (e) {
        throw new Error(`${file} is not a JSON file: ${e.message.replace(/^JSON5: /, '')}`);
    }
    const ajv = new (Ajv as any).default({ allErrors: true });
    require('ajv-errors')(ajv);
    if (!ajv.validate(JSON5.parse(schema), netlist)) {
        // "oneOf" and "anyOf" repeat the errors of their branches
        const errors = ajv.errors.filter((e) => !/\/(oneOf|anyOf)\/\d/.test(e.schemaPath));
        const lines = _.uniq(errors.map((e) => {
            const path = e.instancePath.split('/').slice(1).map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
            const values = e.params && e.params.allowedValues ? ` (${e.params.allowedValues.join(', ')})` : '';
            const line = findLine(text, path);
            return `${file}${line ? ':' + line : ''}: ${path.join(' > ') || 'netlist'}: ${e.message}${values}`;
        }));
        throw new Error(lines.slice(0, 10).join('\n') + (lines.length > 10 ? `\n... ${lines.length - 10} more` : ''));
    }
    return netlist;
}
