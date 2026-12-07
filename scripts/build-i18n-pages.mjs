#!/usr/bin/env node
/**
 * Generates pre-rendered, SEO-crawlable localized HTML entrypoints
 * (/mr/index.html, /hi/index.html, /es/index.html, /fr/index.html,
 *  /de/index.html, /ar/index.html) from index.html + js/i18n.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGUAGES, TRANSLATIONS } from '../js/i18n.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SITE_ORIGIN = 'https://foliokit.top';

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function getText(dict, key) {
  const val = dict[key] ?? TRANSLATIONS.en[key];
  if (typeof val !== 'string') {
    throw new Error(`Missing translation key "${key}"`);
  }
  return val;
}

function replaceMeta(html, attrName, attrVal, newContent) {
  const re = new RegExp(
    `(<meta\\s+${attrName}="${attrVal}"\\s+content=")([^"]*)(")`,
    'i'
  );
  if (!re.test(html)) {
    throw new Error(`Could not find meta ${attrName}="${attrVal}"`);
  }
  return html.replace(re, `$1${escapeHtml(newContent)}$3`);
}

function buildLocalizedHtml(template, lang) {
  const dict = TRANSLATIONS[lang.code];
  if (!dict) throw new Error(`Missing TRANSLATIONS.${lang.code}`);
  const canonicalUrl = `${SITE_ORIGIN}${lang.path}`;
  let html = template;

  // 1. <html lang="..." dir="...">
  const dirAttr = lang.dir === 'rtl' ? ' dir="rtl"' : '';
  html = html.replace(/<html lang="en">/, `<html lang="${lang.code}"${dirAttr}>`);

  // 2. Meta description, canonical, OG, Twitter, title
  html = replaceMeta(html, 'name', 'description', getText(dict, 'pageDesc'));
  html = html.replace(
    /<link rel="canonical" href="[^"]+">/,
    `<link rel="canonical" href="${canonicalUrl}">`
  );
  html = replaceMeta(html, 'property', 'og:title', getText(dict, 'ogTitle'));
  html = replaceMeta(html, 'property', 'og:description', getText(dict, 'ogDesc'));
  html = replaceMeta(html, 'property', 'og:url', canonicalUrl);
  html = replaceMeta(html, 'property', 'og:image:alt', getText(dict, 'ogAlt'));
  html = replaceMeta(html, 'name', 'twitter:title', getText(dict, 'ogTitle'));
  html = replaceMeta(html, 'name', 'twitter:description', getText(dict, 'ogDesc'));
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(getText(dict, 'pageTitle'))}</title>`);

  // 3. og:locale + og:locale:alternate block
  const otherLocales = LANGUAGES.filter((l) => l.code !== lang.code)
    .map((l) => `  <meta property="og:locale:alternate" content="${l.ogLocale}">`)
    .join('\n');
  const localeBlock = `  <meta property="og:locale" content="${lang.ogLocale}">\n${otherLocales}`;
  const localeRe = /  <meta property="og:locale" content="[^"]+">(?:\n  <meta property="og:locale:alternate" content="[^"]+">)+/;
  if (!localeRe.test(html)) {
    throw new Error('Could not find og:locale block in index.html');
  }
  html = html.replace(localeRe, localeBlock);

  // 4. Localized JSON-LD SoftwareApplication
  const ldRe = /(<script type="application\/ld\+json">\s*)([\s\S]*?)(\s*<\/script>)/;
  const ldMatch = html.match(ldRe);
  if (!ldMatch) throw new Error('Could not find JSON-LD script in index.html');
  const ld = JSON.parse(ldMatch[2]);
  ld.url = canonicalUrl;
  ld.inLanguage = lang.code;
  ld.availableLanguage = LANGUAGES.map((l) => l.code);
  ld.description = getText(dict, 'schemaDesc');
  ld.featureList = dict.schemaFeatures || TRANSLATIONS.en.schemaFeatures;
  const prettyLd = JSON.stringify(ld, null, 2)
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
  html = html.replace(ldRe, `<script type="application/ld+json">\n${prettyLd}\n  </script>`);

  // 5. Translate every data-i18n="key" element text content
  const expectedTextCount = (html.match(/\bdata-i18n="/g) || []).length;
  let replacedTextCount = 0;
  html = html.replace(
    /(<[a-z0-9-]+[^>]*\bdata-i18n="([A-Za-z0-9_]+)"[^>]*>)([^<]*)(<\/[a-z0-9-]+>)/gi,
    (_, openTag, key, _oldText, closeTag) => {
      replacedTextCount += 1;
      return `${openTag}${escapeHtml(getText(dict, key))}${closeTag}`;
    }
  );
  if (replacedTextCount !== expectedTextCount) {
    throw new Error(
      `[${lang.code}] data-i18n mismatch: replaced ${replacedTextCount} of ${expectedTextCount}`
    );
  }

  // 6. Translate every data-i18n-placeholder="key"
  const expectedPhCount = (html.match(/\bdata-i18n-placeholder="/g) || []).length;
  let replacedPhCount = 0;
  html = html.replace(
    /<([^>]*\bdata-i18n-placeholder="([A-Za-z0-9_]+)"[^>]*)>/gi,
    (full, inner, key) => {
      replacedPhCount += 1;
      const localized = escapeHtml(getText(dict, key));
      if (/\bplaceholder="[^"]*"/i.test(inner)) {
        return `<${inner.replace(/\bplaceholder="[^"]*"/i, `placeholder="${localized}"`)}>`;
      }
      return `<${inner} placeholder="${localized}">`;
    }
  );
  if (replacedPhCount !== expectedPhCount) {
    throw new Error(
      `[${lang.code}] data-i18n-placeholder mismatch: replaced ${replacedPhCount} of ${expectedPhCount}`
    );
  }

  // 7. Translate every data-i18n-aria="key"
  const expectedAriaCount = (html.match(/\bdata-i18n-aria="/g) || []).length;
  let replacedAriaCount = 0;
  html = html.replace(
    /<([^>]*\bdata-i18n-aria="([A-Za-z0-9_]+)"[^>]*)>/gi,
    (full, inner, key) => {
      replacedAriaCount += 1;
      const localized = escapeHtml(getText(dict, key));
      if (/\baria-label="[^"]*"/i.test(inner)) {
        return `<${inner.replace(/\baria-label="[^"]*"/i, `aria-label="${localized}"`)}>`;
      }
      return `<${inner} aria-label="${localized}">`;
    }
  );
  if (replacedAriaCount !== expectedAriaCount) {
    throw new Error(
      `[${lang.code}] data-i18n-aria mismatch: replaced ${replacedAriaCount} of ${expectedAriaCount}`
    );
  }

  // 8. Pre-render default WhatsApp story copy in static HTML
  const waStory = dict.stories?.whatsapp || TRANSLATIONS.en.stories.whatsapp;
  html = html.replace(
    /(<h3 id="story-headline">)([^<]*)(<\/h3>)/,
    `$1${escapeHtml(waStory.headline)}$3`
  );
  html = html.replace(
    /(<p id="story-body">)([^<]*)(<\/p>)/,
    `$1${escapeHtml(waStory.body)}$3`
  );
  html = html.replace(
    /(<button type="button" class="btn btn-primary" id="story-open-btn">)([^<]*)(<\/button>)/,
    `$1${escapeHtml(waStory.ctaLabel)}$3`
  );

  // 9. Mark current language option selected in both <select> controls
  html = html.replace(/<option value="([a-z]{2})"(?:\s+selected)?>/g, (_, optCode) =>
    optCode === lang.code ? `<option value="${optCode}" selected>` : `<option value="${optCode}">`
  );

  // 10. Move aria-current="page" to current language in footer-langs
  html = html.replace(/\s+aria-current="page"/g, '');
  html = html.replace(
    new RegExp(`(data-lang-link="${lang.code}")`),
    `$1 aria-current="page"`
  );

  // 11. Sanity assertions
  if (html.includes('\u2014')) {
    throw new Error(`[${lang.code}] Generated HTML contains an em dash`);
  }
  const verifyLd = JSON.parse(html.match(ldRe)[2]);
  if (verifyLd.inLanguage !== lang.code || verifyLd.url !== canonicalUrl) {
    throw new Error(`[${lang.code}] JSON-LD verification failed`);
  }
  for (const l of [...LANGUAGES.map((x) => x.code), 'x-default']) {
    if (!html.includes(`hreflang="${l}"`)) {
      throw new Error(`[${lang.code}] Missing hreflang="${l}"`);
    }
  }

  return html;
}

const template = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
if (template.includes('\u2014')) {
  throw new Error('Root index.html contains an em dash');
}

for (const lang of LANGUAGES) {
  if (lang.code === 'en') continue;
  const outDir = path.join(ROOT, lang.code);
  fs.mkdirSync(outDir, { recursive: true });
  const outHtml = buildLocalizedHtml(template, lang);
  const outFile = path.join(outDir, 'index.html');
  fs.writeFileSync(outFile, outHtml, 'utf8');
  console.log(`Generated ${lang.code}/index.html (${Buffer.byteLength(outHtml, 'utf8')} bytes, dir=${lang.dir})`);
}

console.log('All localized SEO pages generated and validated successfully.');
