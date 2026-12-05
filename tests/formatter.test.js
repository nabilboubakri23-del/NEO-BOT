import { test } from 'node:test';
import assert from 'node:assert/strict';
import { box } from '../utils/formatter.js';

test('WhatsApp message boxes use a simple border-free layout for mixed Arabic and Latin text', () => {
    const rendered = box('معلومات الحساب', ['الرصيد: 120 coins', '', 'الأمر: .help']);

    assert.match(rendered, /✦ \*معلومات الحساب\*/);
    assert.match(rendered, /الرصيد: 120 coins/);
    assert.match(rendered, /الأمر: \.help/);
    assert.match(rendered, /━━━━━━━━━━━━━━━━━━━━/);
    assert.doesNotMatch(rendered, /[╭╮╰╯┃]/);
});

test('message boxes handle empty titles and empty content without rendering an empty frame', () => {
    assert.equal(box('', ['رسالة عربية']), 'رسالة عربية\n\n━━━━━━━━━━━━━━━━━━━━');
    assert.equal(box('', ['', null, false]), '');
});
