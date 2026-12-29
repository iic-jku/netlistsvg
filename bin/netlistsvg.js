#!/usr/bin/env node
'use strict';

const cli = require('../built/cli.js');

if (require.main === module) {
    try {
        cli.run(process.argv.slice(2));
    } catch (error) {
        cli.fail(error);
    }
}

module.exports.main = cli.main;
