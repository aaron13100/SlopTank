// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client';
import React, { type FC, useMemo } from 'react';

import ItemsHost, { type ItemsHostRender } from 'elements/emby-itemscontainer/ItemsHost';
import type { CardOptions } from 'types/cardOptions';

interface SearchResultsRowProps {
    title?: string;
    items?: BaseItemDto[];
    cardOptions?: CardOptions;
}

const SearchResultsRow: FC<SearchResultsRowProps> = ({ title, items = [], cardOptions }) => {
    const render = useMemo<ItemsHostRender>(() => (
        { kind: 'cards', cardOptions: cardOptions ?? {} }
    ), [cardOptions]);

    return (
        <div className='verticalSection'>
            <h2 className='sectionTitle sectionTitle-cards focuscontainer-x padded-left padded-right'>
                {title}
            </h2>
            <ItemsHost items={items} render={render} scroller />
        </div>
    );
};

export default SearchResultsRow;
