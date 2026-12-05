import test from 'node:test';
import assert from 'node:assert/strict';
import imageUrlCommand, { uploadToCatbox } from '../commands/media/imageurl.js';
import convertCommands from '../commands/media/convert.js';
import { CommandHandler } from '../core/commandHandler.js';

test('public media upload requires explicit consent before any upload or download', async () => {
    let fetchCalls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { fetchCalls += 1; throw new Error('must not upload'); };
    try {
        const message = {
            chat: 'imageurl-consent-test@g.us',
            senderNumber: '212600123456',
            raw: {
                key: { remoteJid: 'imageurl-consent-test@g.us', id: 'image-msg' },
                message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 8 } }
            }
        };
        await assert.rejects(
            imageUrlCommand.execute({}, message, [], { prefix: '.' }),
            (error) => error.expose && /public upload confirmation required/i.test(error.message)
        );
        assert.equal(fetchCalls, 0);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('Catbox upload sends the documented multipart fields and accepts only its HTTPS file host', async () => {
    let request;
    const expected = 'https://files.catbox.moe/abc123.png';
    const link = await uploadToCatbox(Buffer.from('test image bytes'), {
        filename: 'neo-bot.png',
        contentType: 'image/png'
    }, async (url, options) => {
        request = { url, options };
        return new Response(expected, { status: 200, headers: { 'content-type': 'text/plain' } });
    });

    assert.equal(link, expected);
    assert.equal(request.url, 'https://catbox.moe/user/api.php');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.redirect, 'error');
    assert.ok(request.options.signal instanceof AbortSignal);
    assert.equal(request.options.body.get('reqtype'), 'fileupload');
    const file = request.options.body.get('fileToUpload');
    assert.equal(file.name, 'neo-bot.png');
    assert.equal(file.type, 'image/png');
    assert.equal(await file.text(), 'test image bytes');

    await assert.rejects(
        uploadToCatbox(Buffer.from('bytes'), { filename: 'image.png', contentType: 'image/png' }, async () =>
            new Response('https://evil.example/file.png', { status: 200 })
        ),
        (error) => error.expose && /domain/i.test(error.message)
    );
    await assert.rejects(
        uploadToCatbox(Buffer.from('bytes'), { filename: 'image.png', contentType: 'image/png' }, async () =>
            new Response('https://files.catbox.moe:8443/file.png', { status: 200 })
        ),
        (error) => error.expose && /domain/i.test(error.message)
    );

    await assert.rejects(
        uploadToCatbox(Buffer.from('bytes'), { filename: 'image.png', contentType: 'image/png' }, async () =>
            new Response('x'.repeat(4096), { status: 200 })
        ),
        (error) => error.expose && /غير صالحة/.test(error.message)
    );
});

test('image URL and Arabic media-conversion aliases resolve through the command loader', async () => {
    const registry = new CommandHandler();
    const loaded = await registry.load();
    assert.deepEqual(loaded.failures, []);

    for (const alias of ['imageurl', 'image2url', 'image2url2', 'لرابط', 'لرابط2']) {
        assert.equal(registry.get(alias).name, 'imageurl');
    }
    for (const alias of ['لصوره', 'لصورة']) assert.equal(registry.get(alias).name, 'toimage');
    assert.equal(registry.get('لصوت').name, 'tomp3');
    assert.equal(registry.get('لجيف').name, 'togif');
    assert.equal(registry.get('لچيف').name, 'togif');
    assert.equal(convertCommands.some((command) => command.name === 'toimage'), true);
});
