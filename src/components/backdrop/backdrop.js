// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
import isEqual from 'lodash-es/isEqual';
import { ServerConnections } from 'lib/jellyfin-apiclient';
import { getItemImageUrl } from 'utils/image/itemImageUrl';
import browser from '../../scripts/browser';
import { setBlurhashPlaceholder } from '../images/imageLoader';
import { playbackManager } from '../playback/playbackmanager';
import dom from '../../utils/dom';
import * as userSettings from '../../scripts/settings/userSettings';

import './backdrop.scss';

function enableAnimation() {
    return !browser.slow;
}

function enableRotation() {
    return !browser.tv;
}

class Backdrop {
    load({ url, blurhash }, parent, existingBackdropImage) {
        const backdropImage = document.createElement('div');
        backdropImage.classList.add('backdropImage');
        const imageLayer = document.createElement('div');
        imageLayer.classList.add('backdropImage');
        backdropImage.appendChild(imageLayer);

        if (setBlurhashPlaceholder(imageLayer, blurhash)) {
            this.pendingBackdrop = backdropImage;
            parent.appendChild(backdropImage);
            internalBackdrop(true);
        }

        const img = new Image();

        img.onload = () => {
            if (this.isDestroyed) {
                return;
            }

            this.pendingBackdrop = null;
            imageLayer.removeAttribute('data-blurhash');
            imageLayer.style.backgroundImage = `url('${url}')`;
            existingBackdropImage?.classList.remove('displayingBackdropImage');
            backdropImage.classList.add('displayingBackdropImage');
            backdropImage.setAttribute('data-url', url);
            parent.appendChild(backdropImage);

            const finishFade = () => {
                imageLayer.previousElementSibling?.remove();
                existingBackdropImage?.remove();
            };

            if (enableAnimation()) {
                imageLayer.classList.add('backdropImageFadeIn');
                dom.addEventListener(imageLayer, dom.whichAnimationEvent(), finishFade, { once: true });
            } else {
                finishFade();
            }
            internalBackdrop(true);
        };

        img.src = url;
    }

    destroy() {
        this.isDestroyed = true;
        this.pendingBackdrop?.remove();
        this.pendingBackdrop = null;
    }
}

let backdropContainer;
function getBackdropContainer() {
    if (!backdropContainer) {
        backdropContainer = document.querySelector('.backdropContainer');
    }

    if (!backdropContainer) {
        backdropContainer = document.createElement('div');
        backdropContainer.classList.add('backdropContainer');
        document.body.insertBefore(backdropContainer, document.body.firstChild);
    }

    return backdropContainer;
}

export function clearBackdrop(clearAll) {
    clearRotation();

    if (currentLoadingBackdrop) {
        currentLoadingBackdrop.destroy();
        currentLoadingBackdrop = null;
    }

    const elem = getBackdropContainer();
    elem.innerHTML = '';

    if (clearAll) {
        hasExternalBackdrop = false;
    }

    internalBackdrop(false);
}

let backgroundContainer;
function getBackgroundContainer() {
    if (!backgroundContainer) {
        backgroundContainer = document.querySelector('.backgroundContainer');
    }
    return backgroundContainer;
}

function setBackgroundContainerBackgroundEnabled() {
    if (hasInternalBackdrop || hasExternalBackdrop) {
        getBackgroundContainer().classList.add('withBackdrop');
    } else {
        getBackgroundContainer().classList.remove('withBackdrop');
    }
}

let hasInternalBackdrop;
function internalBackdrop(isEnabled) {
    hasInternalBackdrop = isEnabled;
    setBackgroundContainerBackgroundEnabled();
}

let hasExternalBackdrop;
export function externalBackdrop(isEnabled) {
    hasExternalBackdrop = isEnabled;
    setBackgroundContainerBackgroundEnabled();
}

let currentLoadingBackdrop;
function setBackdropImage(image) {
    if (currentLoadingBackdrop) {
        currentLoadingBackdrop.destroy();
        currentLoadingBackdrop = null;
    }

    const artwork = typeof image === 'string' ? { url: image } : image;
    const elem = getBackdropContainer();
    const existingBackdropImage = elem.querySelector('.displayingBackdropImage');

    if (existingBackdropImage?.getAttribute('data-url') === artwork.url) {
        return;
    }

    if (!existingBackdropImage) internalBackdrop(false);

    const instance = new Backdrop();
    instance.load(artwork, elem, existingBackdropImage);
    currentLoadingBackdrop = instance;
}

function getItemBackdropImages(item) {
    const apiClient = ServerConnections.getApiClient(item.ServerId);
    const hasOwnBackdrops = item.BackdropImageTags?.length;
    const itemId = hasOwnBackdrops ? item.BackdropItemId || item.Id : item.ParentBackdropItemId;
    const tags = hasOwnBackdrops ? item.BackdropImageTags : item.ParentBackdropImageTags;
    const cssWidth = dom.getWindowSize().innerWidth;

    return tags?.map((tag, index) => getItemImageUrl(apiClient, {
        itemId,
        imageType: 'Backdrop',
        tag,
        cssWidth,
        devicePixelRatio: window.devicePixelRatio || 1,
        index,
        blurhashes: item.ImageBlurHashes
    })).filter(Boolean) ?? [];
}

function enabled() {
    return userSettings.enableBackdrops();
}

let rotationInterval;
let currentRotatingImages = [];
let currentRotationIndex = -1;
export function setBackdrops(items, isEnabled = false) {
    if (isEnabled || enabled()) {
        const images = items.flatMap(getItemBackdropImages);

        if (images.length) {
            setBackdropImages(images);
        } else {
            clearBackdrop();
        }
    }
}

export function setBackdropImages(images) {
    if (isEqual(images, currentRotatingImages)) {
        return;
    }

    clearRotation();

    currentRotatingImages = images;
    currentRotationIndex = -1;

    if (images.length > 1 && enableRotation()) {
        rotationInterval = setInterval(onRotationInterval, 10000);
    }

    onRotationInterval();
}

function onRotationInterval() {
    if (!currentRotatingImages.length || playbackManager.isPlayingLocally(['Video'])) {
        return;
    }

    let newIndex = currentRotationIndex + 1;
    if (newIndex >= currentRotatingImages.length) {
        newIndex = 0;
    }

    currentRotationIndex = newIndex;
    setBackdropImage(currentRotatingImages[newIndex]);
}

function clearRotation() {
    const interval = rotationInterval;
    if (interval) {
        clearInterval(interval);
    }

    rotationInterval = null;
    currentRotatingImages = [];
    currentRotationIndex = -1;
}

export function setBackdrop(value) {
    const image = value && typeof value !== 'string' ? getItemBackdropImages(value)[0] : value;

    if (image) {
        clearRotation();
        setBackdropImage(image);
    } else {
        clearBackdrop();
    }
}

/**
 * @enum TransparencyLevel
 */
export const TRANSPARENCY_LEVEL = {
    Full: 'full',
    Backdrop: 'backdrop',
    None: 'none'
};

/**
 * Sets the backdrop, background, and document transparency
 * @param {TransparencyLevel} level The level of transparency
 */
export function setBackdropTransparency(level) {
    const backdropElem = getBackdropContainer();
    const backgroundElem = getBackgroundContainer();

    if (level === TRANSPARENCY_LEVEL.Full || level === 2) {
        clearBackdrop(true);
        document.documentElement.classList.add('transparentDocument');
        backgroundElem.classList.add('backgroundContainer-transparent');
        backdropElem.classList.add('hide');
    } else if (level === TRANSPARENCY_LEVEL.Backdrop || level === 1) {
        externalBackdrop(true);
        document.documentElement.classList.add('transparentDocument');
        backgroundElem.classList.add('backgroundContainer-transparent');
        backdropElem.classList.add('hide');
    } else {
        externalBackdrop(false);
        document.documentElement.classList.remove('transparentDocument');
        backgroundElem.classList.remove('backgroundContainer-transparent');
        backdropElem.classList.remove('hide');
    }
}
