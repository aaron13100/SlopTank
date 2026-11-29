// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { ImageType } from '@jellyfin/sdk/lib/generated-client/models/image-type';
import type { ApiClient } from 'jellyfin-apiclient';
import { getItemImageUrl } from '../image/itemImageUrl';
import { randomInt } from '../number';

/**
 * Select an item's backdrop, with its parent's backdrop and its own poster as fallbacks.
 * @param apiClient Client that owns the item artwork.
 * @param item The item whose artwork is requested.
 * @param cssWidth The display width in CSS pixels.
 * @param random Whether to pick a random backdrop instead of the first.
 * @returns The selected image and its optional placeholder, or null.
 */
export function getItemBackdropImage(apiClient: ApiClient, item: BaseItemDto, cssWidth: number, random = false) {
    const hasOwnBackdrop = item.Id && item.BackdropImageTags?.length;
    const itemId = hasOwnBackdrop ? item.Id : item.ParentBackdropItemId;
    const tags = hasOwnBackdrop ? item.BackdropImageTags : item.ParentBackdropImageTags;
    const imageOptions = {
        cssWidth,
        devicePixelRatio: window.devicePixelRatio || 1,
        blurhashes: item.ImageBlurHashes
    };

    if (itemId && tags?.length) {
        const index = random ? randomInt(0, tags.length - 1) : 0;
        return getItemImageUrl(apiClient, {
            ...imageOptions,
            itemId,
            imageType: ImageType.Backdrop,
            tag: tags[index],
            index
        });
    }

    return getItemImageUrl(apiClient, {
        ...imageOptions,
        itemId: item.Id,
        imageType: ImageType.Primary,
        tag: item.ImageTags?.Primary
    });
}
