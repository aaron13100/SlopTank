// SlopTank modification notice: added or changed by SlopTank on 2026-07-22, 2026-07-24, 2026-07-25, 2026-07-26, 2026-07-31, 2026-08-09, 2026-08-29, 2026-09-09, 2026-10-01, 2026-11-01, 2026-11-15.
/**
 * Subtitle settings visual helper.
 * @module components/subtitleSettings/subtitleAppearanceHelper
 */

const SUBTITLE_HEIGHT_RATIO = 0.045;
const SUBTITLE_LINE_HEIGHT_RATIO = 1.35;
const PIP_SUBTITLE_HEIGHT_RATIO = 0.075;
const PIP_SUBTITLE_MIN_FONT_PX = 14;

export const TEXT_SIZE_MIN_MULTIPLIER = 0.25;
export const TEXT_SIZE_MAX_MULTIPLIER = 2;
export const VERTICAL_POSITION_TOP = -20;
export const VERTICAL_POSITION_BOTTOM = -5;
export const VERTICAL_POSITION_DEFAULT = VERTICAL_POSITION_BOTTOM;
export const VERTICAL_POSITION_STEP = 0.25;

// Preserve the established meaning of every saved position while limiting new
// selections to -5. Rescaling the range itself would move all existing values.
const VERTICAL_POSITION_REFERENCE_BOTTOM = -4;
const VERTICAL_POSITION_BOTTOM_PERCENT = 94;

/**
 * Map the persisted line-style setting onto a lower-edge anchor in the video.
 * The top endpoint leaves half of one normally-spaced subtitle line visible;
 * the historical -4 reference retains the established placement of saved
 * values. Keeping the persisted range negative remains compatible with cast
 * clients and older settings.
 * @param {string|number} position - Persisted vertical-position setting.
 * @param {string|number} [textSize] - Effective text-size setting.
 * @returns {{ value: number, fraction: number, percentage: number, centerPercentage: number }} Clamped setting and renderer anchors.
 */
export function getSubtitleVerticalPosition(position, textSize) {
    const numeric = typeof position === 'number' ? position : Number(position);
    const value = Number.isFinite(numeric) ?
        Math.min(VERTICAL_POSITION_BOTTOM, Math.max(VERTICAL_POSITION_TOP, numeric)) :
        VERTICAL_POSITION_DEFAULT;
    const fraction = (value - VERTICAL_POSITION_TOP)
        / (VERTICAL_POSITION_REFERENCE_BOTTOM - VERTICAL_POSITION_TOP);
    const halfLinePercentage = SUBTITLE_HEIGHT_RATIO
        * SUBTITLE_LINE_HEIGHT_RATIO
        * getTextSizeMultiplier(textSize)
        * 50;
    const centerPercentage = fraction * VERTICAL_POSITION_BOTTOM_PERCENT;
    // Position is a lower-edge contract, so text size never moves a cue once
    // the chosen edge has enough room. Only clamp the top of the range, where
    // half a line must remain visible instead of placing the entire cue above
    // the picture.
    const percentage = Math.max(halfLinePercentage, centerPercentage);

    return { value, fraction, percentage, centerPercentage };
}

/**
 * Map a selected position to the translation applied over authored ASS layout.
 * The authored baseline remains the historical 94% reference so narrowing the
 * selectable bottom endpoint cannot silently change every ASS position.
 * @param {string|number} position - Persisted vertical-position setting.
 * @param {string|number} [textSize] - Effective text-size setting.
 * @returns {number} Canvas translation as a percentage of rendered height.
 */
export function getAssSubtitleVerticalOffsetPercentage(position, textSize) {
    return getSubtitleVerticalPosition(position, textSize).percentage
        - VERTICAL_POSITION_BOTTOM_PERCENT;
}

function splitAssFields(value, fieldCount) {
    const fields = [];
    let remainder = value;
    for (let index = 1; index < fieldCount; index++) {
        const separator = remainder.indexOf(',');
        if (separator === -1) {
            return null;
        }
        fields.push(remainder.slice(0, separator));
        remainder = remainder.slice(separator + 1);
    }
    fields.push(remainder);
    return fields;
}

function getAssStyleBottomPercentage(style, playResY, eventMargin) {
    const alignment = Number(style.alignment);
    const margin = Number(eventMargin) > 0 ? Number(eventMargin) : Number(style.marginv);
    const outline = Math.max(0, Number(style.outline) || 0);
    const shadow = Math.max(0, Number(style.shadow) || 0);
    if (!Number.isFinite(playResY)
        || playResY <= 0
        || ![ 1, 2, 3 ].includes(alignment)
        || !Number.isFinite(margin)
        || margin < 0) {
        return null;
    }

    return Math.min(100, Math.max(
        0,
        100 - (margin + outline + shadow) * 100 / playResY
    ));
}

/**
 * Find the lower edge used by ordinary bottom-aligned dialogue in an ASS/SSA
 * document. The preview is a DOM element, so it needs this authored anchor to
 * match libass tracks whose margins differ from the generic subtitle default.
 * Explicitly positioned/title-card events are skipped.
 * @param {string} content - Authored ASS/SSA document.
 * @returns {number|null} Lower edge as a percentage of the video height.
 */
export function getAssSubtitleBottomPercentage(content) {
    if (typeof content !== 'string' || !content) {
        return null;
    }

    let section = '';
    let playResY = NaN;
    let format = [];
    let fallbackStyle = null;
    const styles = new Map();

    for (const line of content.split(/\r?\n/)) {
        const trimmedLine = line.trim();
        if (trimmedLine.startsWith('[') && trimmedLine.endsWith(']')) {
            section = trimmedLine.slice(1, -1).toLowerCase();
            format = [];
            continue;
        }

        const colonIndex = line.indexOf(':');
        if (colonIndex === -1) {
            continue;
        }
        const lineKey = line.slice(0, colonIndex).trim().toLowerCase();
        const lineValue = line.slice(colonIndex + 1).trimStart();
        if (lineKey === 'playresy') {
            playResY = Number(lineValue);
            continue;
        }
        if (lineKey === 'format') {
            format = lineValue.split(',').map(field => field.trim().toLowerCase());
            continue;
        }

        if ((section === 'v4+ styles' || section === 'v4 styles')
            && lineKey === 'style'
            && format.length) {
            const fields = splitAssFields(lineValue, format.length);
            if (!fields) {
                continue;
            }
            const style = Object.fromEntries(
                format.map((field, index) => [ field, fields[index]?.trim() ])
            );
            styles.set(style.name?.toLowerCase(), style);
            if (fallbackStyle === null
                && getAssStyleBottomPercentage(style, playResY, 0) !== null) {
                fallbackStyle = style;
            }
            continue;
        }

        if (section === 'events' && lineKey === 'dialogue' && format.length) {
            const fields = splitAssFields(lineValue, format.length);
            if (!fields) {
                continue;
            }
            const event = Object.fromEntries(
                format.map((field, index) => [ field, fields[index]?.trim() ])
            );
            // Signs and authored compositions are not representative of the
            // regular dialogue lane the sample text is meant to preview.
            if (/\\(?:pos|move)\s*\(|\\an[4-9]/i.test(event.text || '')) {
                continue;
            }
            const style = styles.get(event.style?.toLowerCase());
            if (!style) {
                continue;
            }
            const percentage = getAssStyleBottomPercentage(
                style,
                playResY,
                event.marginv
            );
            if (percentage !== null) {
                return percentage;
            }
        }
    }

    return fallbackStyle ?
        getAssStyleBottomPercentage(fallbackStyle, playResY, 0) :
        null;
}

/**
 * Resolve a persisted subtitle text-size choice to a multiplier around the
 * proportional video-height baseline. The persisted value is either a numeric
 * multiplier (the current write format, clamped to [0.25, 2]) or one of the
 * legacy named presets, which keep parsing forever. Unknown values fail safe
 * to 100%.
 * @param {string|number} textSize - Persisted subtitle text-size value.
 * @returns {number} Multiplier applied to the proportional baseline.
 */
export function getTextSizeMultiplier(textSize) {
    // Number() rejects trailing garbage that parseFloat would prefix-parse;
    // the empty string (legacy 100% default) must skip numeric parsing
    // because Number('') is 0.
    const isNonEmptyString = typeof textSize === 'string' && textSize.trim() !== '';
    let numeric = NaN;
    if (typeof textSize === 'number') {
        numeric = textSize;
    } else if (isNonEmptyString) {
        numeric = Number(textSize);
    }
    if (Number.isFinite(numeric)) {
        return Math.min(TEXT_SIZE_MAX_MULTIPLIER, Math.max(TEXT_SIZE_MIN_MULTIPLIER, numeric));
    }

    switch (textSize || '') {
        case 'smaller':
        case 'small':
            return 0.75;
        case 'large':
            return 1.25;
        case 'larger':
            return 1.5;
        case 'extralarge':
            return 2;
        case 'medium':
        default:
            return 1;
    }
}

/**
 * Calculate the comfortable subtitle baseline from rendered video height.
 * Invalid observations return null so callers retain the last valid size.
 * @param {number} videoHeight - Rendered video height in CSS pixels.
 * @returns {number|null} Subtitle font size in CSS pixels.
 */
export function getSubtitleFontSize(videoHeight) {
    if (typeof videoHeight !== 'number' || !Number.isFinite(videoHeight) || videoHeight <= 0) {
        return null;
    }

    return Math.round(videoHeight * SUBTITLE_HEIGHT_RATIO * 100) / 100;
}

/**
 * Readable subtitle size for a Picture-in-Picture viewport: the user's text
 * scale times max(14px, 7.5% of the PiP viewport height). A PiP window is far
 * smaller than the main player, where the ordinary 4.5% baseline would be
 * unreadable (about 8px in a 320x180 window).
 * @param {{ userScale: number, pipViewportHeight: number }} options - The
 * user's text-size multiplier and the PiP viewport height in CSS pixels.
 * @returns {number|null} Font size in CSS pixels, or null for an invalid
 * viewport height so callers retain the last valid size.
 */
export function pipSubtitleFontPx({ userScale, pipViewportHeight }) {
    if (typeof pipViewportHeight !== 'number' || !Number.isFinite(pipViewportHeight) || pipViewportHeight <= 0) {
        return null;
    }
    const scale = typeof userScale === 'number' && Number.isFinite(userScale) && userScale > 0 ? userScale : 1;
    const px = scale * Math.max(PIP_SUBTITLE_MIN_FONT_PX, PIP_SUBTITLE_HEIGHT_RATIO * pipViewportHeight);
    return Math.round(px * 100) / 100;
}

/**
 * Shared subtitle baseline while Document PiP is open. Every renderer
 * multiplies the baseline by the user's scale, so the PiP baseline is the
 * larger of the normal proportional baseline and pipSubtitleFontPx at scale 1:
 * the rendered size is max(normal, PiP target) for any user scale, which never
 * shrinks a user who already chose large text and never writes the user's
 * preference.
 * @param {number} videoHeight - Rendered video height in CSS pixels.
 * @param {number} pipViewportHeight - PiP viewport height in CSS pixels.
 * @returns {number|null} Baseline font size in CSS pixels, or null when the
 * video height is invalid.
 */
export function getPipSubtitleBaseline(videoHeight, pipViewportHeight) {
    const normal = getSubtitleFontSize(videoHeight);
    if (normal === null) {
        return null;
    }
    const pip = pipSubtitleFontPx({ userScale: 1, pipViewportHeight });
    return pip === null ? normal : Math.max(normal, pip);
}

/**
 * Find the smallest visible vertical move that places a secondary subtitle
 * lane clear of the primary one. Prefer moving upward (the conventional
 * secondary-subtitle lane), but use the space below when the authored cue is
 * already near the top of the picture.
 * @param {{ top: number, right: number, bottom: number, left: number }} primary - Visible primary cue bounds.
 * @param {{ top: number, right: number, bottom: number, left: number }} secondary - Visible secondary cue bounds.
 * @param {{ top: number, bottom: number }} viewport - Visible video bounds.
 * @param {number} gap - Desired gap between lanes in CSS pixels.
 * @returns {number} Additional secondary translateY in CSS pixels.
 */
export function getSecondarySubtitleOffset(primary, secondary, viewport, gap) {
    const horizontallySeparate = secondary.right <= primary.left
        || secondary.left >= primary.right;
    const verticallySeparate = secondary.bottom + gap <= primary.top
        || secondary.top - gap >= primary.bottom;
    if (horizontallySeparate || verticallySeparate) {
        return 0;
    }

    const moveAbove = primary.top - gap - secondary.bottom;
    const moveBelow = primary.bottom + gap - secondary.top;
    const availableAbove = viewport.top - secondary.top;
    const availableBelow = viewport.bottom - secondary.bottom;
    const canMoveAbove = moveAbove >= availableAbove;
    const canMoveBelow = moveBelow <= availableBelow;

    if (canMoveAbove && canMoveBelow) {
        return Math.abs(moveAbove) <= Math.abs(moveBelow) ? moveAbove : moveBelow;
    }
    if (canMoveAbove) {
        return moveAbove;
    }
    if (canMoveBelow) {
        return moveBelow;
    }

    // Extremely tall authored compositions can leave no completely clear
    // lane. Keep the secondary cue visible and maximize the separation.
    return Math.abs(availableAbove) >= Math.abs(availableBelow) ?
        availableAbove :
        availableBelow;
}

function getTextStyles(settings, preview, subtitleFontSize) {
    const list = [];
    const textSizeMultiplier = getTextSizeMultiplier(settings.textSize);
    const concreteFontSize = typeof subtitleFontSize === 'number'
        && Number.isFinite(subtitleFontSize)
        && subtitleFontSize > 0 ?
        `${Math.round(subtitleFontSize * textSizeMultiplier * 100) / 100}px` :
        null;
    list.push({
        name: 'font-size',
        // Native ::cue compositors do not consistently resolve CSS custom
        // properties. Callers with a measured video baseline can provide it
        // here; ordinary DOM subtitles retain the responsive CSS variable.
        value: concreteFontSize
            || `calc(var(--subtitle-font-size, 1em) * ${textSizeMultiplier})`
    });

    switch (settings.textWeight || '') {
        case 'bold':
            list.push({ name: 'font-weight', value: 'bold' });
            break;
        case 'normal':
        default:
            list.push({ name: 'font-weight', value: 'normal' });
            break;
    }

    switch (settings.dropShadow || '') {
        case 'raised':
            list.push({ name: 'text-shadow', value: '-0.04em -0.04em #fff, 0px -0.04em #fff, -0.04em 0px #fff, 0.04em 0.04em #000, 0px 0.04em #000, 0.04em 0px #000' });
            break;
        case 'depressed':
            list.push({ name: 'text-shadow', value: '0.04em 0.04em #fff, 0px 0.04em #fff, 0.04em 0px #fff, -0.04em -0.04em #000, 0px -0.04em #000, -0.04em 0px #000' });
            break;
        case 'uniform':
            list.push({ name: 'text-shadow', value: '#000 0px 0.03em, #000 0px -0.03em, #000 0px 0.05em, #000 0px -0.05em, #000 0.03em 0px, #000 -0.03em 0px, #000 0.03em 0.03em, #000 -0.03em 0.03em, #000 0.03em -0.03em, #000 -0.03em -0.03em, #000 0.03em 0.05em, #000 -0.03em 0.05em, #000 0.03em -0.05em, #000 -0.03em -0.05em, #000 0.05em 0px, #000 -0.05em 0px, #000 0.05em 0.03em, #000 -0.05em 0.03em, #000 0.05em -0.03em, #000 -0.05em -0.03em' });
            break;
        case 'none':
            list.push({ name: 'text-shadow', value: 'none' });
            break;
        case 'dropshadow':
        default:
            list.push({ name: 'text-shadow', value: '#000000 0px 0px 7px' });
            break;
    }

    const background = settings.textBackground || 'rgba(0, 0, 0, 0.5)';
    if (background) {
        list.push({ name: 'background-color', value: background });
    }

    const textColor = settings.textColor || '#ffffff';
    if (textColor) {
        list.push({ name: 'color', value: textColor });
    }

    switch (settings.font || '') {
        case 'typewriter':
            list.push({ name: 'font-family', value: '"Courier New",monospace' });
            list.push({ name: 'font-variant', value: 'none' });
            break;
        case 'print':
            list.push({ name: 'font-family', value: 'Georgia,Times New Roman,Arial,Helvetica,serif' });
            list.push({ name: 'font-variant', value: 'none' });
            break;
        case 'console':
            list.push({ name: 'font-family', value: 'Consolas,Lucida Console,Menlo,Monaco,monospace' });
            list.push({ name: 'font-variant', value: 'none' });
            break;
        case 'cursive':
            list.push({ name: 'font-family', value: 'Lucida Handwriting,Brush Script MT,Segoe Script,cursive,Quintessential,system-ui,-apple-system,BlinkMacSystemFont,sans-serif' });
            list.push({ name: 'font-variant', value: 'none' });
            break;
        case 'casual':
            list.push({ name: 'font-family', value: 'Gabriola,Segoe Print,Comic Sans MS,Chalkboard,Short Stack,system-ui,-apple-system,BlinkMacSystemFont,sans-serif' });
            list.push({ name: 'font-variant', value: 'none' });
            break;
        case 'smallcaps':
            list.push({ name: 'font-family', value: 'Copperplate Gothic,Copperplate Gothic Bold,Copperplate,system-ui,-apple-system,BlinkMacSystemFont,sans-serif' });
            list.push({ name: 'font-variant', value: 'small-caps' });
            break;
        default:
            list.push({ name: 'font-family', value: '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif,Apple Color Emoji,Segoe UI Emoji,Segoe UI Symbol' });
            list.push({ name: 'font-variant', value: 'none' });
            break;
    }

    if (!preview) {
        list.push({ name: 'margin-bottom', value: '' });
        list.push({ name: 'margin-top', value: '' });
    }

    return list;
}

function getWindowStyles(settings, preview) {
    const list = [];

    if (!preview) {
        const position = getSubtitleVerticalPosition(
            settings.verticalPosition,
            settings.textSize
        );
        // `percentage` is the cue's lower-edge anchor. Translating the whole
        // rendered block keeps that edge fixed as font size and line count
        // change; the helper clamps the top endpoint so half a line remains
        // visible there.
        list.push({
            name: 'top',
            value: `${position.percentage}%`
        });
        // Explicitly override the stylesheet's legacy `bottom: 0`. Clearing
        // the inline declaration would merely reveal that rule, stretching
        // the container from `top` to the bottom and making translateY()
        // resolve against a fixed strip instead of the rendered text height.
        list.push({ name: 'bottom', value: 'auto' });
        list.push({
            name: 'transform',
            value: 'translateY(-100%)'
        });
    }

    return list;
}

export function getStyles(settings, preview, subtitleFontSize) {
    return {
        text: getTextStyles(settings, preview, subtitleFontSize),
        window: getWindowStyles(settings, preview)
    };
}

function applyStyleList(styles, elem) {
    for (let i = 0, length = styles.length; i < length; i++) {
        const style = styles[i];

        elem.style[style.name] = style.value;
    }
}

export function applyStyles(elements, appearanceSettings) {
    const styles = getStyles(appearanceSettings, !!elements.preview);

    if (elements.text) {
        applyStyleList(styles.text, elements.text);
    }
    if (elements.window) {
        applyStyleList(styles.window, elements.window);
    }
}
// No default export on purpose. This module used to also ship a hand-written
// object re-listing its functions, and htmlVideoPlayer/plugin.js consumed that
// object rather than the named exports. Adding a function here without also
// adding it to that list left the player calling `undefined`, which is exactly
// what happened to getAssSubtitleVerticalOffsetPercentage: the unit tests
// imported it by name and passed, while production threw
// "Failed to initialize ASS renderer" on every ASS subtitle selection.
// Consumers use `import * as subtitleAppearanceHelper`, whose namespace object
// cannot drift from the named exports, so the mismatch is now unrepresentable.

/**
 * Resolve a saved CSS background for the color and opacity controls. The
 * original setting remains untouched until a control is adjusted.
 * @param {string|undefined} value - Saved CSS color.
 * @param {Document} ownerDocument - Document hosting the controls.
 * @returns {{color: string, opacity: number}} Control values.
 */
export function getBackgroundControls(value, ownerDocument) {
    const fallback = { color: '#000000', opacity: 50 };
    const canvas = ownerDocument.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) {
        return fallback;
    }

    // Canvas normalizes standard CSS colors without premultiplying their RGB
    // channels, so even fully transparent colors retain their chosen hue.
    context.fillStyle = 'rgba(0, 0, 0, 0.5)';
    context.fillStyle = value || 'rgba(0, 0, 0, 0.5)';
    const normalized = context.fillStyle;
    if (/^#[\da-f]{6}$/i.test(normalized)) {
        return { color: normalized, opacity: 100 };
    }
    if (/^#[\da-f]{8}$/i.test(normalized)) {
        return { color: normalized.slice(0, 7), opacity: Math.round(parseInt(normalized.slice(7), 16) / 255 * 100) };
    }
    const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(normalized);
    if (rgba) {
        const color = '#' + rgba.slice(1, 4).map(channel => Number(channel).toString(16).padStart(2, '0')).join('');
        return { color, opacity: Math.round(Number(rgba[4] ?? 1) * 100) };
    }

    // Some browsers serialize newer CSS color spaces without converting them
    // to RGB. Resolve those through the canvas as a last resort.
    context.fillRect(0, 0, 1, 1);
    const [ red, green, blue, alpha ] = context.getImageData(0, 0, 1, 1).data;
    const color = '#' + [ red, green, blue ].map(channel => channel.toString(16).padStart(2, '0')).join('');
    return { color, opacity: Math.round(alpha / 255 * 100) };
}

/**
 * Serialize adjusted controls as the existing CSS color setting.
 * @param {string} color - Six-digit hexadecimal color.
 * @param {number|string} opacity - Opacity percentage.
 * @returns {string} CSS rgba color.
 */
export function getBackgroundColor(color, opacity) {
    const validColor = typeof color === 'string' && /^#[a-f\d]{6}$/i.test(color) ? color : '#000000';
    const channels = validColor.slice(1).match(/[a-f\d]{2}/gi).map(channel => parseInt(channel, 16));
    const numericOpacity = opacity == null || opacity === '' ? NaN : Number(opacity);
    const safeOpacity = Number.isFinite(numericOpacity) ? Math.max(0, Math.min(100, numericOpacity)) : 50;
    return `rgba(${channels.join(', ')}, ${safeOpacity / 100})`;
}
