// SlopTank modification notice: added or changed by SlopTank on 2026-11-29, 2026-12-02.
import type { CollectionType } from '@jellyfin/sdk/lib/generated-client/models/collection-type';
import type { ItemSortBy } from '@jellyfin/sdk/lib/generated-client/models/item-sort-by';

import type { TileSurface } from 'components/cardbuilder/tileAction';
import type { TextLineOpts } from 'components/common/textLines/types';
import { ItemAction } from 'constants/itemAction';

import type { ItemDto } from './base/models/item-dto';

export interface ListOptions extends TextLineOpts {
    surface?: TileSurface;
    items?: ItemDto[] | null;
    index?: string;
    showIndex?: boolean;
    action?: ItemAction | null;
    imageSize?: string;
    enableOverview?: boolean;
    enableSideMediaInfo?: boolean;
    playlistId?: string | null;
    collectionId?: string | null;
    context?: CollectionType;
    parentId?: string | null;
    border?: boolean;
    highlight?: boolean;
    dragHandle?: boolean;
    showIndexNumberLeft?: boolean;
    showMediaInfo?: boolean;
    recordButton?: boolean;
    image?: boolean;
    imageSource?: string;
    defaultCardImageIcon?: string;
    disableIndicators?: boolean;
    imagePlayButton?: boolean;
    addToListButton?: boolean;
    infoButton?: boolean;
    enableUserDataButtons?: boolean;
    moreButton?: boolean;
    rightButtons?: {
        icon: string;
        title: string;
        id: string;
    }[];
    enablePlayedButton?: boolean;
    enableRatingButton?: boolean;
    smallIcon?: boolean;
    sortBy?: ItemSortBy;
}
