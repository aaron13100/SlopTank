// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
import React, { type FC, useMemo } from 'react';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import classNames from 'classnames';
import ItemsHost, { type ItemsHostProps, type ItemsHostRender } from 'elements/emby-itemscontainer/ItemsHost';
import type { CardOptions } from 'types/cardOptions';
import type { ItemDto } from 'types/base/models/item-dto';

interface SectionHeaderProps {
    className?: string;
    itemsLength?: number;
    url?: string;
    title: string;
}

const SectionHeader: FC<SectionHeaderProps> = ({
    title,
    className,
    itemsLength = 0,
    url
}) => {
    const sectionHeaderClass = classNames(
        'sectionTitleContainer sectionTitleContainer-cards',
        'padded-left',
        className
    );

    return (
        <Box className={sectionHeaderClass}>
            {url && itemsLength > 5 ? (
                <Link
                    className='clearLink button-flat sectionTitleTextButton'
                    underline='none'
                    href={url}
                >
                    <Typography
                        className='sectionTitle sectionTitle-cards'
                        variant='h2'
                    >
                        {title}
                    </Typography>
                    <ChevronRightIcon sx={{ pt: '5px' }} />
                </Link>
            ) : (
                <Typography
                    className='sectionTitle sectionTitle-cards'
                    variant='h2'
                >
                    {title}
                </Typography>
            )}
        </Box>
    );
};

interface SectionContainerProps {
    className?: string;
    items?: ItemDto[];
    sectionHeaderProps?: Omit<SectionHeaderProps, 'itemsLength'>;
    itemsContainerProps?: Omit<ItemsHostProps, 'items' | 'render' | 'scroller'>;
    isScrollerMode?: boolean;
    noPadding?: boolean;
    cardOptions?: CardOptions;
}

const SectionContainer: FC<SectionContainerProps> = ({
    className,
    sectionHeaderProps,
    itemsContainerProps,
    isScrollerMode = true,
    noPadding = false,
    items = [],
    cardOptions
}) => {
    const sectionClass = classNames('verticalSection', className);
    const render = useMemo<ItemsHostRender>(() => (
        { kind: 'cards', cardOptions: cardOptions ?? {} }
    ), [cardOptions]);

    return (
        <Box className={sectionClass}>
            {sectionHeaderProps?.title && (
                <SectionHeader
                    className={classNames(
                        { 'no-padding': noPadding },
                        sectionHeaderProps?.className
                    )}
                    itemsLength={items.length}
                    {...sectionHeaderProps}
                />
            )}
            <ItemsHost
                {...itemsContainerProps}
                items={items}
                render={render}
                scroller={isScrollerMode && {
                    className: classNames({ 'no-padding': noPadding }),
                    isCenterFocusEnabled: false,
                    isMouseWheelEnabled: false
                }}
            />
        </Box>
    );
};

export default SectionContainer;
