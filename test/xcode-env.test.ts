import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveDeveloperDir } from '../src/devices/wda/xcode-env.js';

test('Xcode directory uses an explicit override before the selected Xcode', () => {
    assert.equal(resolveDeveloperDir({ XCODE_DEVELOPER_DIR: '/Custom/Xcode.app/Contents/Developer' }, () => {
        throw new Error('must not run');
    }), '/Custom/Xcode.app/Contents/Developer');
    assert.equal(resolveDeveloperDir({ DEVELOPER_DIR: '/Other/Xcode.app/Contents/Developer' }, () => ''),
        '/Other/Xcode.app/Contents/Developer');
});

test('Xcode directory defaults to xcode-select and rejects command line tools', () => {
    assert.equal(resolveDeveloperDir({}, () => '/Applications/Xcode.app/Contents/Developer\n'),
        '/Applications/Xcode.app/Contents/Developer');
    assert.throws(() => resolveDeveloperDir({}, () => '/Library/Developer/CommandLineTools'), /Full Xcode is not selected/);
});
