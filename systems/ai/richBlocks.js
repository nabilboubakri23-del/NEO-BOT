// systems/ai/richBlocks.js
// Data layer for the extra AIRich blocks used by .meta (tip, formulas, sources, images,
// video, reels, posts, products). The model only proposes; nothing here trusts it:
//  - media/page URLs are kept only if the user sent them (or Wikipedia returned them)
//  - numbers the model could not know (likes, views, prices it was not given) are never made up
//  - every network call is bounded and fails soft: a failure just drops that block.

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;
const IMAGE_EXT = /\.(?:jpe?g|png|webp|gif)(?:\?|#|$)/i;
const VIDEO_EXT = /\.(?:mp4|mov|webm|m4v)(?:\?|#|$)/i;
const MAX = { tip: 300, title: 120, field: 160, latex: 200, formulas: 3, sources: 4, items: 6 };
const FETCH_TIMEOUT_MS = 8000;

const str = (v, max = MAX.field) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export const isHttpUrl = (v) => {
    if (typeof v !== 'string' || v.length > 2000) return false;
    try {
        const u = new URL(v);
        return u.protocol === 'https:' || u.protocol === 'http:';
    } catch {
        return false;
    }
};

/** Every http(s) URL the user actually sent (question and replied-to message). */
export const extractUserUrls = (...texts) => {
    const out = new Set();
    for (const text of texts) for (const m of String(text || '').matchAll(URL_RE)) out.add(m[0].replace(/[.,;!?]+$/, ''));
    return out;
};

const allowed = (url, userUrls, extra) => isHttpUrl(url) && (userUrls.has(url) || extra.has(url));
const pick = (url, userUrls, extra) => (allowed(url, userUrls, extra) ? url : '');

const clamp = (n, v) => (Array.isArray(v) ? v.slice(0, n) : []);

/**
 * Clean the model's optional rich-block proposals. `userUrls` and `trusted` (URLs from our own
 * lookups) are the only URLs that can reach a block.
 */
export const cleanBlocks = (raw, { userUrls = new Set(), trusted = new Set() } = {}) => {
    const out = { tip: '', formulas: [], images: [], videos: [], reels: [], posts: [], products: [], sources: [], wiki: null };
    if (!raw || typeof raw !== 'object') return out;
    out.tip = str(raw.tip, MAX.tip);
    out.formulas = clamp(MAX.formulas, raw.latex).map((f) => str(typeof f === 'string' ? f : '', MAX.latex)).filter(Boolean);

    for (const u of clamp(MAX.items, raw.images)) {
        const url = typeof u === 'string' ? u : u?.url;
        if (allowed(url, userUrls, trusted) && IMAGE_EXT.test(url)) out.images.push(url);
    }
    for (const u of clamp(MAX.items, raw.videos)) {
        const url = typeof u === 'string' ? u : u?.url;
        if (allowed(url, userUrls, trusted) && VIDEO_EXT.test(url)) out.videos.push(url);
    }
    for (const r of clamp(MAX.items, raw.reels)) {
        const videoUrl = pick(r?.url, userUrls, trusted);
        if (!videoUrl) continue;
        out.reels.push({
            videoUrl,
            username: str(r.username, 60),
            title: str(r.title, MAX.title),
            thumbnailUrl: pick(r.thumbnail, userUrls, trusted),
            profileIconUrl: pick(r.avatar, userUrls, trusted),
            source: /^(IG|FB)$/i.test(r.source) ? r.source.toUpperCase() : 'IG'
        });
    }
    for (const p of clamp(MAX.items, raw.posts)) {
        const url = pick(p?.url, userUrls, trusted);
        if (!url) continue;
        out.posts.push({
            url,
            title: str(p.title, MAX.title),
            username: str(p.username, 60),
            caption: str(p.caption, 300),
            thumbnail: pick(p.thumbnail, userUrls, trusted),
            profile_url: pick(p.avatar, userUrls, trusted),
            source: /^(FACEBOOK|INSTAGRAM|THREADS)$/i.test(p.source) ? p.source.toUpperCase() : 'INSTAGRAM',
            post_type: /^(IMAGE|VIDEO)$/i.test(p.post_type) ? p.post_type.toUpperCase() : 'IMAGE'
        });
    }
    for (const p of clamp(MAX.items, raw.products)) {
        const url = pick(p?.url, userUrls, trusted);
        const title = str(p?.title, MAX.title);
        if (!url || !title) continue;
        out.products.push({
            url,
            title,
            brand: str(p.brand, 60),
            price: str(p.price, 30),
            sale_price: str(p.sale_price, 30),
            image: pick(p.image, userUrls, trusted)
        });
    }
    for (const s of clamp(MAX.sources, raw.sources)) {
        const url = pick(s?.url, userUrls, trusted);
        if (url) out.sources.push({ url, title: str(s.title, MAX.title) || new URL(url).hostname, subtitle: str(s.subtitle, 100) });
    }
    const w = raw.wiki;
    if (w && typeof w === 'object' && str(w.query, 100)) {
        out.wiki = { query: str(w.query, 100), lang: /^[a-z]{2,3}$/.test(w.lang || '') ? w.lang : 'en' };
    }
    return out;
};

const timed = async (url, init = {}) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    try {
        return await fetch(url, { ...init, signal: ctl.signal });
    } finally {
        clearTimeout(timer);
    }
};

/** Real Wikipedia hits for a query: related articles (sources) and the top article's picture. */
export const lookupWikipedia = async ({ query, lang = 'en' }) => {
    try {
        const api = new URL(`https://${lang}.wikipedia.org/w/api.php`);
        for (const [k, v] of Object.entries({
            action: 'query', format: 'json', generator: 'search', gsrsearch: query, gsrlimit: '3',
            prop: 'pageimages|info', inprop: 'url', piprop: 'thumbnail', pithumbsize: '800', redirects: '1'
        })) api.searchParams.set(k, v);
        const res = await timed(api.toString(), { headers: { 'user-agent': 'NEO-BOT/1.0 (WhatsApp bot)' } });
        if (!res?.ok) return null;
        const data = await res.json();
        const pages = Object.values(data?.query?.pages || {}).sort((a, b) => (a.index ?? 9) - (b.index ?? 9));
        const sources = [];
        let image = '';
        for (const p of pages) {
            if (typeof p?.title !== 'string' || !isHttpUrl(p.fullurl) || !p.fullurl.startsWith(`https://${lang}.wikipedia.org/`)) continue;
            sources.push({ url: p.fullurl, title: p.title, subtitle: 'Wikipedia', favicon: 'https://en.wikipedia.org/static/favicon/wikipedia.ico' });
            const thumb = p.thumbnail?.source;
            if (!image && sources.length === 1 && typeof thumb === 'string' && thumb.startsWith('https://upload.wikimedia.org/') && IMAGE_EXT.test(thumb)) image = thumb;
        }
        return sources.length ? { sources, image } : null;
    } catch {
        return null;
    }
};

export const latexImageUrl = (expr) => `https://latex.codecogs.com/png.image?${encodeURIComponent(`\\dpi{200} ${expr}`)}`;

/** Width and height from a PNG's IHDR, or null. */
export const pngSize = (buf) => {
    if (!buf || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 && width < 5000 && height < 2000 ? { width, height } : null;
};

/** Inline-formula descriptor { expr, url, width, height } or null when it cannot be rendered. */
export const renderFormula = async (expr) => {
    try {
        const url = latexImageUrl(expr);
        const res = await timed(url);
        if (!res?.ok || !/image\/png/i.test(res.headers?.get?.('content-type') || '')) return null;
        const size = pngSize(Buffer.from(await res.arrayBuffer()));
        return size ? { expr, url, ...size } : null;
    } catch {
        return null;
    }
};

/** AIRich inline-latex text for one formula (the tag syntax addText understands). */
export const formulaText = ({ expr, url, width, height }) => `[${expr.replace(/[|\[\]<>]/g, '')}|${width}|${height}]<${url}>`;
