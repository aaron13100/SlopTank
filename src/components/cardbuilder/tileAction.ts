// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
/** Interaction policy for the shared card and list renderers. */
import { appRouter } from 'components/router/appRouter';
import { ItemAction } from 'constants/itemAction';
import type { ItemDto } from 'types/base/models/item-dto';

export type TileSurface = 'continueWatching' | 'nextUp' | 'grid' | 'episodeRow' | 'detailsChildren';

interface TileActionOptions {
    surface: TileSurface;
    isPlayable: boolean;
    routeOptions?: { context?: string; parentId?: string; serverId?: string };
}

type TileActionItem = Partial<ItemDto> & { url?: string };

type PlayAction = ItemAction.Resume | ItemAction.Play;

interface TileAction {
    primary: 'details' | PlayAction;
    playButton: PlayAction | null;
    infoButton: boolean;
    href: string | null;
}

/** Get the playback action implied by the item's saved position. */
export function getTilePlayAction(userData: ItemDto['UserData'] | null | undefined): PlayAction {
    return (userData?.PlaybackPositionTicks ?? 0) > 0 ? ItemAction.Resume : ItemAction.Play;
}

/** Choose the primary and secondary actions independently of device layout. */
export function resolveTileAction(item: TileActionItem, { surface, isPlayable, routeOptions }: TileActionOptions): TileAction {
    const playbackSurface = surface === 'continueWatching' || surface === 'nextUp' || surface === 'episodeRow';
    const playButton = isPlayable && !item.IsPlaceHolder ? getTilePlayAction(item.UserData) : null;

    return {
        primary: (playbackSurface && playButton) || 'details',
        playButton,
        infoButton: playbackSurface,
        href: item.Id || item.ItemId || item.url ? appRouter.getRouteUrl(item, routeOptions) : null
    };
}
