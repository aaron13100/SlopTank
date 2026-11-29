// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
/** React's single entry point to the legacy card and list builders. */
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client';
import { useQueryClient } from '@tanstack/react-query';
import classNames from 'classnames';
import escapeHtml from 'escape-html';
import React, { useEffect, useMemo, useRef } from 'react';

import cardBuilder from 'components/cardbuilder/cardBuilder';
import imageLoader from 'components/images/imageLoader';
import listView from 'components/listview/listview';
import type { ItemDto } from 'types/base/models/item-dto';
import type { CardOptions } from 'types/cardOptions';
import type { ParentId } from 'types/library';
import type { ListOptions } from 'types/listOptions';

import 'elements/emby-scroller/emby-scroller';
import './emby-itemscontainer';

export type ItemsHostRender =
    | { kind: 'cards'; cardOptions: CardOptions }
    | { kind: 'list'; listOptions: ListOptions };

interface ScrollerOptions {
    className?: string;
    isCenterFocusEnabled?: boolean;
    isMouseWheelEnabled?: boolean;
}

export interface ItemsHostProps {
    items: ItemDto[] | BaseItemDto[];
    render: ItemsHostRender;
    className?: string;
    scroller?: boolean | ScrollerOptions;
    parentId?: ParentId;
    isContextMenuEnabled?: boolean;
    isMultiSelectEnabled?: boolean;
    isDragReorderEnabled?: boolean;
    eventsToMonitor?: string[];
    queryKey?: string[];
    reloadItems?: () => void;
}

interface ItemsContainerElement extends HTMLDivElement {
    fetchData: (() => Promise<void>) | null;
    getItemsHtml: null;
}

function renderAttributes(attributes: Record<string, string | null | undefined>) {
    return Object.entries(attributes).map(([name, value]) => (
        value == null ? '' : ` ${name}="${escapeHtml(value)}"`
    )).join('');
}

type ItemsHostAttributes = Omit<ItemsHostProps, 'items' | 'render' | 'queryKey' | 'reloadItems'>;

function useItemsSkeleton({
    className,
    scroller,
    parentId,
    isContextMenuEnabled,
    isMultiSelectEnabled,
    isDragReorderEnabled,
    eventsToMonitor
}: ItemsHostAttributes) {
    const horizontal = Boolean(scroller);
    const scrollerOptions = typeof scroller === 'object' ? scroller : undefined;
    const scrollerClassName = scrollerOptions?.className ?? 'padded-top-focusscale padded-bottom-focusscale';
    const isCenterFocusEnabled = scrollerOptions?.isCenterFocusEnabled !== false;
    const isMouseWheelEnabled = scrollerOptions?.isMouseWheelEnabled !== false;
    const monitor = eventsToMonitor?.join(',');

    // Inject the v0 custom elements as HTML and keep the skeleton stable as data changes.
    return useMemo(() => {
        const containerAttributes = renderAttributes({
            is: 'emby-itemscontainer',
            class: classNames('itemsContainer', { 'focuscontainer-x scrollSlider': horizontal }, className),
            'data-parentid': parentId,
            'data-contextmenu': isContextMenuEnabled === false ? 'false' : undefined,
            'data-multiselect': isMultiSelectEnabled === false ? 'false' : undefined,
            'data-dragreorder': isDragReorderEnabled ? 'true' : undefined,
            'data-monitor': monitor
        });
        const container = `<div${containerAttributes}></div>`;
        if (!horizontal) return container;

        const scrollerAttributes = renderAttributes({
            is: 'emby-scroller',
            class: scrollerClassName,
            'data-horizontal': 'true',
            'data-centerfocus': isCenterFocusEnabled ? 'card' : undefined,
            'data-mousewheel': isMouseWheelEnabled ? undefined : 'false'
        });
        return `<div${scrollerAttributes}>${container}</div>`;
    }, [
        className, horizontal, isCenterFocusEnabled, isContextMenuEnabled, isDragReorderEnabled,
        isMouseWheelEnabled, isMultiSelectEnabled, monitor, parentId, scrollerClassName
    ]);
}

/** Mount the legacy elements and render their React-owned item data. */
export default function ItemsHost({ items, render, queryKey, reloadItems, ...attributes }: Readonly<ItemsHostProps>) {
    const hostRef = useRef<HTMLDivElement>(null);
    const queryClient = useQueryClient();
    const skeleton = useItemsSkeleton({
        ...attributes,
        scroller: render.kind === 'cards' ? attributes.scroller : false
    });

    useEffect(() => {
        const container = hostRef.current?.querySelector<ItemsContainerElement>('.itemsContainer');
        if (!container) return;

        if (render.kind === 'cards') {
            cardBuilder.buildCards(items, { ...render.cardOptions, itemsContainer: container });
        } else {
            container.innerHTML = listView.getListViewHtml({ ...render.listOptions, items });
            imageLoader.lazyChildren(container);
        }
    }, [items, render, skeleton]);

    useEffect(() => {
        const container = hostRef.current?.querySelector<ItemsContainerElement>('.itemsContainer');
        if (!container) return;

        container.getItemsHtml = null;
        container.fetchData = async () => {
            if (queryKey) {
                await queryClient.invalidateQueries({ queryKey });
            }
            return reloadItems?.();
        };
    }, [queryClient, queryKey, reloadItems, skeleton]);

    return <div ref={hostRef} dangerouslySetInnerHTML={{ __html: skeleton }} />;
}
