'use strict';

const { checkExternalOwnership, checkTsrsDependencies } = require('../../scripts/rust-boundaries/cargo-policy.cjs');

module.exports = function registerCargoTsrsTests(test, { assert, settings }) {
    test('TS compiler implementation dependencies stay isolated in arch-engine-tsrs', () => {
        const meta = { packages: [{ name: 'tsrs_ast', version: '7.1.0' }] };
        const owner = { name: 'arch-engine-tsrs', dependencies: [{ name: 'tsrs_ast', req: '=7.1.0' }] };
        const { prefix } = settings;
        const allowed = [];
        assert.equal(
            checkTsrsDependencies(meta, [owner], (error) => allowed.push(error), prefix),
            1,
        );
        checkExternalOwnership([owner], (error) => allowed.push(error), prefix);
        assert.deepEqual(allowed, []);

        const leaking = { name: 'arch-engine-engine', dependencies: [{ name: 'tsrs_ast', req: '=7.1.0' }] };
        const rejected = [];
        checkTsrsDependencies(meta, [owner, leaking], (error) => rejected.push(error), prefix);
        checkExternalOwnership([owner, leaking], (error) => rejected.push(error), prefix);
        assert.match(rejected.join('\n'), /only arch-engine-tsrs may depend on tsrs_\*/);
        assert.match(rejected.join('\n'), /tsrs_ast belongs to arch-engine-tsrs/);
    });
};
