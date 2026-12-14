// Recipe → grocery cart (fork feature, jrutlen/NoteDiscovery)
//
// Recipe pages get a cart button. It lists the recipe's ingredients, leaves
// basic spices unticked (they are on hand), and sends the ticked ones to the
// grocery-cart service, which adds them to the Harris Teeter pickup cart. As a
// fallback it can still copy a request for Claude Duet and open Duet.
//
// Pure functions only; the button and dialog live in app.js / index.html.
// Works in the browser (window.RecipeCart) and in Node (module.exports) for tests.

(function (root) {
    'use strict';

    const SETTINGS = {
        STORE: 'Harris Teeter',
        DUET_URL: 'https://claude.ai/duet',
        // grocery-cart service (stack /opt/stacks/grocery-cart on VM 100), same origin via Caddy.
        CART_ENDPOINT: '/grocery-cart/add',
        CART_URL: 'https://www.harristeeter.com/cart',
        // A note is a recipe if it has an "Ingredients" heading and either lives
        // under one of these folders or carries one of these tags.
        RECIPE_FOLDERS: ['Cooking/'],
        EXCLUDED_FOLDERS: ['Cooking/Originals/'], // full web-clip backups, not recipes
        RECIPE_TAGS: ['recipe', 'recipes', 'cooking'],
    };

    // Basic spices (and water) count as on hand. A line is only treated as a
    // staple if nothing but these, amounts and filler words is left in it, so
    // "Kinder's Salt, Pepper & Garlic rub", "1 red bell pepper" and
    // "fresh oregano" still go to the cart. Herbs that are often bought fresh
    // only count in their dried/ground form.
    const STAPLES = [
        'kosher salt', 'sea salt', 'table salt', 'flaky salt', 'coarse salt', 'garlic salt',
        'onion salt', 'celery salt', 'seasoned salt', 'salt',
        'black pepper', 'white pepper', 'ground pepper', 'peppercorns', 'pepper',
        'red pepper flakes', 'crushed red pepper', 'chili flakes', 'chilli flakes',
        'cayenne pepper', 'cayenne', 'garlic powder', 'onion powder', 'granulated garlic',
        'smoked paprika', 'sweet paprika', 'paprika', 'chili powder', 'chilli powder',
        'cumin', 'oregano', 'italian seasoning', 'bay leaves', 'bay leaf', 'cinnamon',
        'nutmeg', 'allspice', 'turmeric', 'curry powder', 'garam masala', 'dry mustard',
        'mustard powder', 'ground mustard', 'ground ginger', 'ground cloves',
        'ground coriander', 'coriander', 'dried basil', 'dried thyme', 'dried rosemary',
        'dried parsley', 'parsley flakes', 'dried dill', 'dill weed', 'dried sage',
        'ground sage', 'rubbed sage', 'dried cilantro', 'dried marjoram', 'herbes de provence',
        'fresh cracked black pepper', 'fresh ground black pepper', 'fresh cracked pepper',
        'fresh ground pepper', 'fresh pepper', 'dried dill weed', 'italian herb seasoning',
        'hungarian paprika', 'cumin seeds', 'thyme',
        'water',
    ];
    const FILLER = [
        'freshly ground', 'freshly cracked', 'to taste', 'as needed', 'plus more', 'for serving',
        'for garnish', 'for seasoning', 'and', 'or', 'of', 'a', 'to', 'taste', 'pinch', 'pinches',
        'dash', 'dashes', 'plus', 'more', 'some', 'ground', 'dried', 'crushed', 'cracked',
        'coarse', 'coarsely', 'fine', 'finely', 'divided', 'about', 'optional', 'hot', 'cold',
        'warm', 'tsp', 'teaspoon', 'teaspoons', 'tbsp', 'tablespoon', 'tablespoons', 't',
        'cup', 'cups', 'g', 'grams', 'oz', 'ml', 'whole', 'each', 'additional', 'extra',
        'freshly', 'leaves', 'flakes', 'blend', 'sweet', 'roasted', 'seeds',
    ];

    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const byLength = (a, b) => b.length - a.length;
    const STAPLE_RE = new RegExp('\\b(' + STAPLES.slice().sort(byLength).map(escapeRe).join('|') + ')\\b', 'g');
    const FILLER_RE = new RegExp('\\b(' + FILLER.slice().sort(byLength).map(escapeRe).join('|') + ')\\b', 'g');

    /** Strip inline Markdown: images, links, emphasis, code, task boxes. */
    function plainText(md) {
        return md
            .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
            .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/\[\[([^\]|]*)(\|([^\]]*))?\]\]/g, (_, target, __, alias) => alias || target)
            .replace(/(\*\*|__)(.*?)\1/g, '$2')
            .replace(/(^|[^\w*])[*_](\S(?:.*?\S)?)[*_](?=[^\w*]|$)/g, '$1$2')
            .replace(/`([^`]*)`/g, '$1')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function stripFrontmatter(content) {
        if (!content.startsWith('---')) return content;
        const end = content.indexOf('\n---', 3);
        return end === -1 ? content : content.slice(end + 4);
    }

    /** The lines of the first "Ingredients" heading's section, or null if there is none. */
    function ingredientsSection(content) {
        const lines = stripFrontmatter(content || '').split(/\r?\n/);
        let start = -1;
        let level = 0;
        let inFence = false;
        for (let i = 0; i < lines.length; i++) {
            if (/^\s*(```|~~~)/.test(lines[i])) inFence = !inFence;
            if (inFence) continue;
            const m = lines[i].match(/^(#{1,6})\s+ingredients\b/i);
            if (m) { start = i + 1; level = m[1].length; break; }
        }
        if (start === -1) return null;
        const out = [];
        for (let i = start; i < lines.length; i++) {
            const h = lines[i].match(/^(#{1,6})\s/);
            if (h && h[1].length <= level) break;
            out.push(lines[i]);
        }
        return out;
    }

    /** True if the text is only basic spices, amounts and filler words. */
    function isStaple(text) {
        let s = ' ' + text.toLowerCase()
            .replace(/\([^)]*\)/g, ' ')
            .replace(/[’']/g, "'") + ' ';
        if (!STAPLE_RE.test(s)) return false;
        STAPLE_RE.lastIndex = 0;
        s = s.replace(STAPLE_RE, ' ').replace(FILLER_RE, ' ');
        // Amounts, fractions, punctuation.
        s = s.replace(/[\d½⅓⅔¼¾⅛⅜⅝⅞]+/g, ' ').replace(/[^a-zÀ-ɏ]+/g, ' ');
        return s.trim() === '';
    }

    /**
     * Ingredients of a recipe note.
     * @returns {Array<{text: string, group: string, staple: boolean}>}
     */
    function parseIngredients(content) {
        const section = ingredientsSection(content);
        if (!section) return [];
        const items = [];
        const seen = new Set();
        let group = '';
        for (const raw of section) {
            const line = raw.trim();
            if (!line) continue;
            const sub = line.match(/^#{1,6}\s+(.*)$/);
            const bold = line.match(/^(\*\*|__)(.+?)\1:?$/);
            if (sub || bold) {
                group = plainText((sub ? sub[1] : bold[2]).replace(/:\s*$/, ''));
                continue;
            }
            const bullet = line.match(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/);
            if (!bullet) continue;
            const text = plainText(bullet[1]);
            const key = text.toLowerCase();
            if (!text || seen.has(key)) continue;
            seen.add(key);
            items.push({ text, group, staple: isStaple(text) });
        }
        return items;
    }

    /** Should this note get the cart button? */
    function isRecipeNote(path, tags, content) {
        if (!path || !content) return false;
        if (SETTINGS.EXCLUDED_FOLDERS.some((f) => path.startsWith(f))) return false;
        const inFolder = SETTINGS.RECIPE_FOLDERS.some((f) => path.startsWith(f));
        const tagged = (tags || []).some((t) => SETTINGS.RECIPE_TAGS.includes(String(t).toLowerCase()));
        return (inFolder || tagged) && ingredientsSection(content) !== null;
    }

    /** Title of a note: its first "# " heading, else the file name. */
    function noteTitle(path, content) {
        const m = stripFrontmatter(content || '').match(/^#\s+(.+)$/m);
        if (m) return plainText(m[1]);
        return (path || '').split('/').pop().replace(/\.md$/i, '');
    }

    /**
     * The message for Claude Duet.
     * @param {{title: string, url: string, items: Array<{text: string, group: string}>, skipped: string[]}} r
     */
    function buildRequest({ title, url, items, skipped }) {
        const lines = [
            `Please add the ingredients for "${title}" to my ${SETTINGS.STORE} pickup cart, ` +
            `using my Chrome browser where I'm signed in. Pick sensible quantities for the amounts listed. ` +
            `Only add to the cart; don't check out.`,
            '',
            `Recipe: ${url}`,
            '',
        ];
        let group = null;
        for (const item of items) {
            if (item.group !== group) {
                group = item.group;
                if (group) lines.push(`${group}:`);
            }
            lines.push(`- ${item.text}`);
        }
        if (skipped && skipped.length) {
            lines.push('', `Already on hand, don't add: ${skipped.join('; ')}.`);
        }
        return lines.join('\n');
    }

    const api = { SETTINGS, parseIngredients, isStaple, isRecipeNote, noteTitle, buildRequest, ingredientsSection };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.RecipeCart = api;
})(typeof window !== 'undefined' ? window : globalThis);
