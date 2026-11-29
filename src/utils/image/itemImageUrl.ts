// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
/** Shared URL sizing and placeholder metadata for item artwork. */
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import type { ImageType } from '@jellyfin/sdk/lib/generated-client/models/image-type';
import type { ApiClient } from 'jellyfin-apiclient';

const MAX_IMAGE_WIDTH = 3840;
const IMAGE_WIDTH_BUCKETS = [160, 240, 320, 480, 640, 960, 1280, 1920, 2560, MAX_IMAGE_WIDTH];

// Keep in sync with ImageQuality in the server's WarmImageCacheTask.cs.
const IMAGE_QUALITY = 82;

interface ItemImageUrlOptions {
    itemId?: string | null;
    imageType: ImageType;
    tag?: string | null;
    cssWidth: number;
    devicePixelRatio: number;
    index?: number;
    blurhashes?: BaseItemDto['ImageBlurHashes'];
}

/**
 * Build a tagged image URL for the smallest bucket that covers the rendered width.
 * The image keeps its original aspect ratio so the caller can crop it with CSS.
 * @param apiClient Client that owns the item artwork.
 * @param options Selected artwork and its rendered width.
 * @returns The image and optional placeholder, or null for unavailable artwork.
 */
export function getItemImageUrl(apiClient: ApiClient, {
    itemId,
    imageType,
    tag,
    cssWidth,
    devicePixelRatio,
    index,
    blurhashes
}: ItemImageUrlOptions) {
    if (!itemId || !tag) return null;

    const pixelWidth = cssWidth * devicePixelRatio || 0;
    const maxWidth = IMAGE_WIDTH_BUCKETS.find(width => width >= pixelWidth) ?? MAX_IMAGE_WIDTH;
    // The bucket already uses device pixels.
    const url = apiClient.getImageUrl(itemId, {
        type: imageType,
        index,
        tag,
        maxWidth,
        quality: IMAGE_QUALITY
    });

    return { url, blurhash: blurhashes?.[imageType]?.[tag] };
}
